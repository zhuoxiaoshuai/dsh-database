import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatFetchedValue, isBinaryPlaceholder as isHostBinaryPlaceholder } from '../../../src/host/cell-value.mjs'
import { formatGridCell, formatGridCellDetail, formatPreview, isBinaryPlaceholder, isLongCell, looksLikeJson } from '../../../src/shared/cell-value.ts'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'
import { durationText } from '../../../src/shared/duration-text.ts'
import { ATTEMPT_PREVIEW_LIMIT, EMPTY_PAYLOAD_PREVIEW, buildAttempt, canonicalPayload } from '../../../src/host/attempt.ts'
import { structureExecuteOutcome, structureStatusLabel } from '../../../src/shared/structure-outcome.ts'

// table-structure.tsx 是 .tsx，Node 不能直接剥离类型；经共享 tsx harness 转译后导入。
const quantityRuntime = createHookRuntime()
const quantityModuleUrl = fileURLToPath(new URL('../../../src/client/table-structure.tsx', import.meta.url))
const { formatBytes, formatBytesText, formatCount } = await loadTsxModule(quantityModuleUrl, quantityRuntime)

const attemptContract = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'contracts', 'attempt.contract.json'), 'utf8'),
)

const attemptSample = buildAttempt({
  method: 'SQL',
  target: 'nl_risk.apply_record',
  body: 'select 1',
  sent: true,
  layer: 'upstream',
})

test('host and typed shared entry points use one cell-value runtime', () => {
  assert.equal(isBinaryPlaceholder, isHostBinaryPlaceholder)
})

test('formatGridCellDetail marks truncation exactly at the 80-character boundary', () => {
  const cases = [
    { name: '80 chars', value: 'a'.repeat(80), text: 80, truncated: false },
    { name: '81 chars', value: 'a'.repeat(81), text: 81, truncated: true },
    { name: '82 chars', value: 'a'.repeat(82), text: 81, truncated: true },
    { name: '2000 chars', value: 'a'.repeat(2000), text: 81, truncated: true },
    { name: '2001 chars', value: 'a'.repeat(2001), text: 81, truncated: true },
    { name: '5000 chars', value: 'a'.repeat(5000), text: 81, truncated: true },
    { name: 'NULL', value: null, text: 4, truncated: false, exact: 'NULL' },
    { name: 'empty string', value: '', text: 2, truncated: false, exact: '""' },
    { name: 'whitespace only', value: '   ', text: 0, truncated: false, exact: '' },
  ]
  for (const item of cases) {
    const actual = formatGridCellDetail(item.value)
    assert.equal(actual.text.length, item.text, item.name)
    assert.equal(actual.truncated, item.truncated, item.name)
    if (item.exact !== undefined) assert.equal(actual.text, item.exact, item.name)
    assert.equal(actual.text.includes('\n'), false, item.name)
  }
})

test('fetched values preserve NULL, empty strings and readable bytes with legacy placeholder compatibility', () => {
  assert.equal(formatFetchedValue(null, 'mysql'), null)
  assert.equal(formatFetchedValue('', 'mysql'), '')
  assert.equal(formatFetchedValue(Buffer.from('abcd'), 'mysql'), 'abcd')
  assert.equal(formatFetchedValue(new Uint8Array(128), 'mysql'), '0x' + '00'.repeat(128))
  assert.equal(formatFetchedValue('plain', 'mysql'), 'plain')
  assert.equal(isBinaryPlaceholder('[BLOB 128 bytes]'), true)
  assert.equal(isBinaryPlaceholder(''), false)
  assert.equal(isBinaryPlaceholder(null), false)
  assert.equal(formatPreview(null), 'NULL')
  assert.equal(formatPreview(''), '""')
  assert.equal(formatPreview('[BLOB 128 bytes]'), '[BLOB 128 bytes]')
})

test('grid cells stay single-line compact summaries', () => {
  const json = '{"userId":10001,"orderId":"A20260918001","status":"SUCCESS","request":{"xxx":"very long payload"}}'
  assert.equal(looksLikeJson(json), true)
  assert.equal(isLongCell(json), true)
  const grid = formatGridCell(json)
  assert.equal(grid.includes('\n'), false)
  assert.ok(grid.endsWith('…'))
  assert.match(grid, /userId/)
  assert.equal(formatGridCell(null), 'NULL')
  assert.equal(formatGridCell(''), '""')
  assert.equal(formatGridCell('[BLOB 24 bytes]'), '[BLOB 24 bytes]')
  assert.equal(isLongCell('short'), false)
  assert.equal(isLongCell('line1\nline2'), true)
})

test('should format bytes by unit when value crosses each boundary', () => {
  // Arrange / Act / Assert：表驱动覆盖 0、未知与各级边界
  const cases = [
    [0, { value: '0', unit: 'B' }],
    [1023, { value: '1023', unit: 'B' }],
    [1024, { value: '1', unit: 'KB' }],
    [356352, { value: '348', unit: 'KB' }],
    [1048576, { value: '1.0', unit: 'MB' }],
    [2147483648, { value: '2.0', unit: 'GB' }],
    [13314398618, { value: '12.4', unit: 'GB' }],
    [null, null],
    [undefined, null],
    ['', null],
    [NaN, null],
    [Infinity, null],
    [-1, null],
  ]
  for (const [input, expected] of cases) assert.deepEqual(formatBytes(input), expected, `formatBytes(${String(input)})`)
})

test('should keep 0 as a valid value and render unknown as dash when formatting text', () => {
  assert.equal(formatBytesText(0), '0 B')
  assert.equal(formatBytesText(null), '—')
  assert.equal(formatBytesText(''), '—')
  assert.equal(formatBytesText(2048), '2 KB')
  assert.equal(formatBytesText(2147483648), '2.0 GB')
})

test('should add thousands separators and reject non-finite counts', () => {
  assert.deepEqual(formatCount(0), { value: '0' })
  assert.deepEqual(formatCount(1204533), { value: '1,204,533' })
  assert.deepEqual(formatCount(12.6), { value: '13' })
  assert.equal(formatCount(null), null)
  assert.equal(formatCount(NaN), null)
  assert.equal(formatCount(-5), null)
})

/**
 * 刻画用例：这里钉的是 Host 卡片与客户端卡片共用的现状文案，
 * 不是「更合理」的格式。改格式必须先确认两侧同时变，否则会出现
 * 同一次执行在两边显示不同耗时。
 */
test('durationText keeps the shared rounding rules', () => {
  assert.equal(durationText(0), '0ms')
  assert.equal(durationText(1), '1ms')
  assert.equal(durationText(999.4), '999ms')
  assert.equal(durationText(999.6), '1000ms')
  assert.equal(durationText(1_000), '1.0s')
  assert.equal(durationText(1_500), '1.5s')
  assert.equal(durationText(59_949), '59.9s')
  // 60000 以下仍走秒：59999 会显示 60.0s，这是现状，不是四舍五入错误。
  assert.equal(durationText(59_999), '60.0s')
  assert.equal(durationText(60_000), '1m0s')
  assert.equal(durationText(366_1000), '61m1s')
})

test('durationText stays total for extreme inputs', () => {
  assert.equal(durationText(0.4), '0ms')
  assert.equal(durationText(24 * 60 * 60 * 1000), '1440m0s')
  assert.equal(durationText(Number.MAX_SAFE_INTEGER), `${Math.floor(Number.MAX_SAFE_INTEGER / 60_000)}m${Math.round((Number.MAX_SAFE_INTEGER % 60_000) / 1_000)}s`)
})

test('attempt 形状与根契约一致', () => {
  assert.deepEqual(Object.keys(attemptSample).sort(), [...attemptContract.keys].sort())
  assert.ok(attemptContract.layers.includes(attemptSample.layer))
  assert.match(attemptSample.digest, new RegExp(attemptContract.digestPattern))
  assert.ok(attemptContract.legal.some(item => item.sent === attemptSample.sent && item.layer === attemptSample.layer))
  assert.ok(attemptSample.preview.length <= attemptContract.previewMax)
  assert.equal(attemptContract.previewMax, ATTEMPT_PREVIEW_LIMIT)
  assert.equal(attemptContract.emptyPreview, EMPTY_PAYLOAD_PREVIEW)
})

test('空载荷使用固定占位且字节数为 0', () => {
  const empty = buildAttempt({ method: 'SQL', target: 'nl_risk', body: null, sent: false, layer: 'validate' })
  assert.equal(empty.preview, attemptContract.emptyPreview)
  assert.equal(empty.bytes, 0)
})

test('digest 稳定且与 header 顺序无关', () => {
  const first = canonicalPayload({ method: 'SQL', target: 'a.b', headers: { b: '2', a: '1' }, body: 'z' })
  const second = canonicalPayload({ method: 'SQL', target: 'a.b', headers: { a: '1', b: '2' }, body: 'z' })
  assert.equal(first, second)
})

test('bytes 按 UTF-8 计算，不受 preview 截断影响', () => {
  const chinese = buildAttempt({ method: 'SQL', target: 'a.b', body: '中文', sent: true, layer: 'upstream' })
  assert.equal(chinese.bytes, 6)
  const long = buildAttempt({ method: 'SQL', target: 'a.b', body: 'x'.repeat(4096), sent: true, layer: 'upstream' })
  assert.equal(long.bytes, 4096)
  assert.equal(long.preview.length, ATTEMPT_PREVIEW_LIMIT)
})

test('preview 不回显字面量口令', () => {
  const attempt = buildAttempt({
    method: 'SQL',
    target: 'a.b',
    body: "insert into t values ('password=secret123')",
    sent: true,
    layer: 'upstream',
  })
  assert.ok(!attempt.preview.includes('secret123'))
})

test('structure overall status keeps backend partial, failed and unknown', () => {
  assert.equal(structureExecuteOutcome({ status: 'success', message: 'ok' }).status, 'success')
  assert.equal(structureExecuteOutcome({ status: 'partial', message: 'step 2 failed', steps: [{ sql: 'a', kind: 'addColumn', state: 'failed' }] }).status, 'partial')
  assert.equal(structureExecuteOutcome({ status: 'failed', message: 'denied' }).status, 'failed')
  assert.equal(structureExecuteOutcome({ status: 'unknown', message: 'timeout', steps: [{ sql: 'a', kind: 'addColumn', state: 'unknown' }] }).status, 'unknown')
  assert.equal(structureStatusLabel('partial'), '部分失败')
  assert.equal(structureStatusLabel('failed'), '失败')
  assert.equal(structureStatusLabel('unknown'), '结果未知')
})

test('structure maps request interruption without a backend status to unknown', () => {
  const outcome = structureExecuteOutcome(undefined, [{ sql: 'ALTER', kind: 'addColumn', state: 'not-run' }])
  assert.equal(outcome.status, 'unknown')
  assert.match(outcome.message || '', /结果未知/)
  assert.equal(outcome.steps?.[0].state, 'not-run')
})
