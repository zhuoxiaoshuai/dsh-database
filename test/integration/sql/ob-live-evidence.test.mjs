// 证据语义回归：没跑实连验收时必须 NOT_RUN + 非 0 退出，不能被当成通过。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const SCRIPT = fileURLToPath(new URL('../../../scripts/oceanbase-acceptance.mjs', import.meta.url))

/** 只保留与 OB 验收无关的环境，避免本机已有配置把「未执行」变成实连。 */
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  for (const key of ['DSH_OB_LIVE', 'DSH_OB_HOST', 'DSH_OB_PORT', 'DSH_OB_TENANT', 'DSH_OB_USER', 'DSH_OB_PASSWORD', 'DSH_OB_SCHEMA', 'DSH_OB_CLUSTER', 'DSH_OB_TEST_WRITES']) {
    if (!Object.hasOwn(extra, key)) delete env[key]
  }
  return env
}

function runAcceptance(extraEnv) {
  const cwd = mkdtempSync(join(tmpdir(), 'ob-live-evidence-'))
  try {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT], {
      cwd, env: cleanEnv(extraEnv), encoding: 'utf8', timeout: 120_000,
    })
    const reportPath = join(cwd, 'artifacts', 'oceanbase', 'live-acceptance.json')
    return { ...result, report: existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : undefined }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('未设置 DSH_OB_LIVE：NOT_RUN 且非 0 退出', () => {
  const result = runAcceptance({})
  assert.notEqual(result.status, 0, '未执行实连验收时脚本必须失败退出')
  assert.match(result.stdout ?? '', /"status":\s*"NOT_RUN"/)
  assert.match(result.stderr ?? '', /NOT_RUN/)
  assert.match(result.stderr ?? '', /DSH_OB_LIVE/)
  assert.equal(result.report?.status, 'NOT_RUN')
  assert.deepEqual(result.report?.checks, [], 'NOT_RUN 的报告不能包含任何 PASS 项')
})

test('设置了 DSH_OB_LIVE 但缺实例参数：仍是 NOT_RUN，不放行', () => {
  const result = runAcceptance({ DSH_OB_LIVE: '1' })
  assert.notEqual(result.status, 0)
  assert.equal(result.report?.status, 'NOT_RUN')
  assert.match(result.stderr ?? '', /DSH_OB_(HOST|PORT|TENANT|USER|PASSWORD)/)
})
