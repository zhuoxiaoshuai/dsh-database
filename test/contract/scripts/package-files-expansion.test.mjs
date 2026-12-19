import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expandPackageFiles } from '../../../scripts/lib/acceptance-gates.mjs'

test('package files expand built-in globs and directories with relative paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-packlist-'))
  try {
    await mkdir(join(root, 'lib/deep/nested'), { recursive: true })
    await mkdir(join(root, 'lib/preview'), { recursive: true })
    await writeFile(join(root, 'lib/a.js.map'), 'map')
    await writeFile(join(root, 'lib/deep/nested/b.js.map'), 'deep')
    await writeFile(join(root, 'lib/preview/index.html'), 'preview')
    await writeFile(join(root, 'package.json'), '{}')
    assert.deepEqual(await expandPackageFiles(root, ['lib/**/*.js.map', 'lib/preview', 'missing/**/*.map']), [
      'lib/a.js.map', 'lib/deep/nested/b.js.map', 'lib/preview/index.html',
    ])
    assert.deepEqual(await expandPackageFiles(root, ['lib/**/*.mjs.map']), [])
    await assert.rejects(expandPackageFiles(root, ['../outside']), /relative|escape/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})
