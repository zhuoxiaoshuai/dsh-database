import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolvePluginTarball } from '../src/launch.ts'
import { clipSql } from '../src/shared/execution.ts'
import { aiToolResult } from '../src/host/ai-tool-contract.ts'
import { DEFAULT_QUERY_ROW_LIMIT } from '../src/shared/limits.ts'

test('resolvePluginTarball picks the newest version, not directory order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tgz-'))
  try {
    // 故意按旧→新创建；NTFS 目录序会让 find() 恒选最旧。
    for (const v of [351, 352, 353, 354, 355]) writeFileSync(join(dir, `dsh-db-suite-0.1.0-alpha.12.${v}.tgz`), 'x')
    writeFileSync(join(dir, 'unrelated.tgz'), 'x')
    const picked = resolvePluginTarball({}, [dir])
    assert.equal(picked, join(dir, 'dsh-db-suite-0.1.0-alpha.12.355.tgz'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('resolvePluginTarball honors explicit env override', () => {
  assert.equal(resolvePluginTarball({ DSH_DATABASE_TGZ: '/x/custom.tgz' }, []), '/x/custom.tgz')
})

test('clipSql truncates by UTF-8 bytes without splitting characters', () => {
  const sql = '数'.repeat(6000) // 18000 bytes > 16 KiB
  const clipped = clipSql(sql)
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 16 * 1024)
  assert.ok(!clipped.includes('\uFFFD'), 'must not produce replacement characters')
  assert.ok(clipped.length > 0)
  assert.equal(clipSql('SELECT 1'), 'SELECT 1')
  assert.equal(clipSql(''), undefined)
})

test('AI truncation guidance never suggests a limit beyond the server cap', () => {
  const atCap = JSON.parse(aiToolResult('database_execute_sql', { limit: DEFAULT_QUERY_ROW_LIMIT }, JSON.stringify({ truncated: true, rows: [] })))
  // 已达上限时不再给可执行 next：同一参数只会拿回同样多的行，改为 guidance 要求收窄。
  assert.deepEqual(atCap.next, [])
  assert.match(String(atCap.guidance), /收窄/)

  const belowCap = JSON.parse(aiToolResult('database_execute_sql', { limit: 100 }, JSON.stringify({ truncated: true, rows: [] })))
  const nextLimit = belowCap.next[0].args.limit
  assert.ok(nextLimit > 100 && nextLimit <= DEFAULT_QUERY_ROW_LIMIT)
})