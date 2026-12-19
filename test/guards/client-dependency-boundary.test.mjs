import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { builtinModules, isBuiltin } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { bundleWithMetafile } from '../support/tsx-harness.mjs'
import { inputPaths, isNativeDriver, nativeDriverPackages, packageImports } from '../support/dependency-boundaries.mjs'

const browser = {
  bundle: true,
  write: false,
  metafile: true,
  platform: 'browser',
  // Keep these edges visible even when the package cannot itself be bundled for a browser.
  external: ['react', 'react-dom', ...nativeDriverPackages, 'node:sqlite'],
  logLevel: 'silent',
}
const sharedBrowser = { ...browser, external: [...browser.external, ...builtinModules, 'node:*', '@deepseek-ai/cordis'] }

function assertClientBoundary(metafile) {
  const host = inputPaths(metafile).filter(path => /^src\/(?:host\/|(?:index|host-contract|serve|launch|password-protector)\.ts$)/.test(path))
  assert.equal(host.length, 0, `Host module leaked into Client: ${host.join(', ')}`)
  const drivers = packageImports(metafile).filter(isNativeDriver)
  assert.equal(drivers.length, 0, `Native driver leaked into Client: ${drivers.join(', ')}`)
}

function assertSharedBoundary(metafile) {
  const local = inputPaths(metafile).filter(path => !path.startsWith('src/shared/') && !path.startsWith('node_modules/'))
  assert.equal(local.length, 0, `Local module outside Shared: ${local.join(', ')}`)
  const platformPackage = /^(?:react(?:-[^/]+)?(?:\/|$)|@deepseek-ai\/(?:cordis(?:\/|$)|dsh-(?:host|client)-))/
  const runtime = packageImports(metafile).filter(path =>
    path.startsWith('node:') || isBuiltin(path) || isNativeDriver(path) || platformPackage.test(path))
  assert.equal(runtime.length, 0, `Platform dependency leaked into Shared: ${runtime.join(', ')}`)
}

test('browser dependency closure contains pure shared rules without Host modules or session initialization', async () => {
  const result = await bundleWithMetafile({ ...browser, entryPoints: ['src/client/index.tsx'], format: 'cjs' })
  assertClientBoundary(result.metafile)
  assert.ok(inputPaths(result.metafile).includes('src/shared/oracle-temporal.mjs'))
  assert.ok(!result.outputFiles[0].text.includes('ALTER SESSION SET NLS_NUMERIC_CHARACTERS'))
})

test('all Shared runtime sources depend only on Shared modules and browser-compatible packages', async () => {
  const entries = await readdir('src/shared', { recursive: true, withFileTypes: true })
  const entryPoints = entries.filter(entry => entry.isFile() && !entry.name.endsWith('.d.ts') && /\.(?:m?js|tsx?)$/.test(entry.name))
    .map(entry => {
      const path = join(entry.parentPath, entry.name)
      // Include the source extension in the output key so TS/MJS pairs cannot collide.
      return { in: path, out: relative('src/shared', path).replaceAll('\\', '/') }
    })
  assert.ok(entryPoints.length > 0, 'Shared entry points were not discovered')
  const result = await bundleWithMetafile({ ...sharedBrowser, entryPoints, outdir: 'lib', splitting: true, format: 'esm' })
  assertSharedBoundary(result.metafile)
})

test('Client and Shared dependency gates reject real imports injected in memory', async t => {
  const faults = [
    ['shared', "import '../host/request-timeouts.mjs'", /Local module outside Shared: src\/host\/request-timeouts\.mjs/, assertSharedBoundary],
    ['shared', "import '../client/runtime-compat.ts'", /Local module outside Shared: src\/client\/runtime-compat\.ts/, assertSharedBoundary],
    ['shared', "import 'react/jsx-runtime'", /Platform dependency leaked into Shared: react\/jsx-runtime/, assertSharedBoundary],
    ['shared', "import '@deepseek-ai/cordis'", /Platform dependency leaked into Shared: @deepseek-ai\/cordis/, assertSharedBoundary],
    ['shared', "import 'fs/promises'", /Platform dependency leaked into Shared: fs\/promises/, assertSharedBoundary],
    ['shared', "void import('pg/lib/client.js')", /Platform dependency leaked into Shared: pg\/lib\/client\.js/, assertSharedBoundary],
    ['client', "import '../host/request-timeouts.mjs'", /Host module leaked into Client: src\/host\/request-timeouts\.mjs/, assertClientBoundary],
    ['client', "void import('pg/lib/client.js')", /Native driver leaked into Client: pg\/lib\/client\.js/, assertClientBoundary],
  ]
  for (const [layer, contents, expected, verify] of faults) {
    await t.test(`${layer} ${contents}`, async () => {
      const options = layer === 'shared' ? sharedBrowser : browser
      const { metafile } = await bundleWithMetafile({ ...options, format: 'esm', stdin: {
        contents, sourcefile: `src/${layer}/boundary-probe.ts`, resolveDir: resolve(`src/${layer}`), loader: 'ts',
      } })
      assert.throws(() => verify(metafile), expected)
    })
  }
})

import './client-css-token-invariants.guard.mjs'
