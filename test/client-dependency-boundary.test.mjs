import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

test('browser dependency closure contains pure shared rules without Host modules or session initialization', async () => {
  const result = await build({ entryPoints: ['src/client/index.tsx'], bundle: true, write: false, metafile: true,
    platform: 'browser', format: 'cjs', external: ['react', 'react-dom', 'react/jsx-runtime'], logLevel: 'silent' })
  assert.deepEqual(Object.keys(result.metafile.inputs).filter(path => path.replaceAll('\\','/').startsWith('src/host/')), [])
  assert.ok(Object.keys(result.metafile.inputs).includes('src/shared/oracle-temporal.mjs'))
  assert.ok(!result.outputFiles[0].text.includes('ALTER SESSION SET NLS_NUMERIC_CHARACTERS'))
})
