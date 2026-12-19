/**
 * 集成测试：standalone / lifecycle 验收脚本在缺前置产物时的报告与退出码。
 *
 * 两条用例由子进程驱动 scripts/ 入口脚本，cwd 用临时目录，产物落在临时目录内；
 * 断言退出码为 1，且报告按 finally 路径写出（NOT_RUN / FAIL），不允许在缺前置
 * 产物时静默 PASS。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

test('standalone acceptance without explicit current artifacts writes NOT_RUN, never PASS', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-standalone-gate-'))
  try {
    const script = fileURLToPath(new URL('../../../scripts/standalone-package-acceptance.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [script], {
      cwd,
      env: { ...process.env, DSH_STANDALONE_ARTIFACT: '', DSH_STANDALONE_MANIFEST: '' },
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.equal(result.status, 1)
    const receipt = JSON.parse(await readFile(join(cwd, 'artifacts/standalone-package-acceptance/latest/receipt.json'), 'utf8'))
    assert.equal(receipt.status, 'NOT_RUN')
    assert.match(receipt.error, /DSH_STANDALONE_ARTIFACT/)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('lifecycle pre-stage failure still writes a FAIL report through finally', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-lifecycle-gate-'))
  try {
    const script = fileURLToPath(new URL('../../../scripts/lifecycle-acceptance.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [script], {
      cwd,
      env: { ...process.env, DSH_DESKTOP_APP: '' },
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.equal(result.status, 1)
    const report = JSON.parse(await readFile(join(cwd, 'artifacts/host/lifecycle-report.json'), 'utf8'))
    assert.equal(report.status, 'FAIL')
    assert.match(report.error, /latest\.json/)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
