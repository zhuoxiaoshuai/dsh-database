import test from 'node:test'
import assert from 'node:assert/strict'
import { abortable, anySignal } from '../../../src/shared/abort-signal.ts'
import { assertDataExpectShape, evaluateDataExpect, evaluateExecutionExpect } from '../../../src/shared/expect.ts'
import { groupTopicRef } from '../../../src/shared/kafka-refs.ts'
import { isSensitiveColumnName } from '../../../src/shared/sensitive-column.ts'
import { createHash, randomBytes } from 'node:crypto'
import { clipSql } from '../../../src/shared/execution.ts'
import { sha256Hex } from '../../../src/shared/sha256.ts'
import { parseJsonStructure } from '../../../src/client/workspace/parts/json-structure.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatFetchedValue, isBinaryPlaceholder as isHostBinaryPlaceholder } from '../../../src/host/cell-value.mjs'
import { formatGridCell, formatGridCellDetail, formatPreview, isBinaryPlaceholder, isLongCell, looksLikeJson } from '../../../src/shared/cell-value.ts'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'
import { durationText } from '../../../src/shared/duration-text.ts'
import { ATTEMPT_PREVIEW_LIMIT, EMPTY_PAYLOAD_PREVIEW, buildAttempt, canonicalPayload } from '../../../src/host/attempt.ts'
import { structureExecuteOutcome, structureStatusLabel } from '../../../src/shared/structure-outcome.ts'

// ---- abort-signal.test.mjs ----
{
/** 模拟「浏览器没有 AbortSignal.any」的旧环境：只在这一小段同步代码里摘掉原生实现。 */
function withoutNativeAny(run) {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any')
  Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true })
  try { return run() } finally { if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor) }
}

test('anySignal never calls a missing AbortSignal.any', () => {
  const first = new AbortController(), second = new AbortController()
  withoutNativeAny(() => {
    assert.equal(typeof AbortSignal.any, 'undefined')
    const bound = anySignal([first.signal, second.signal])
    assert.equal(bound.aborted, false)
    first.abort(new Error('目录读取已取消'))
    assert.equal(bound.aborted, true)
    assert.equal(bound.reason?.message, '目录读取已取消')
  })
})

test('anySignal fallback forwards the first abort and ignores later ones', () => {
  const first = new AbortController(), second = new AbortController(), third = new AbortController()
  withoutNativeAny(() => {
    const bound = anySignal([first.signal, second.signal, undefined, third.signal])
    assert.equal(bound.aborted, false)
    second.abort('first')
    assert.equal(bound.reason, 'first')
    first.abort('ignored')
    third.abort('ignored')
    assert.equal(bound.reason, 'first')
  })
})

test('anySignal fallback aborts immediately for an already aborted input', () => {
  const live = new AbortController(), dead = new AbortController()
  dead.abort('gone')
  withoutNativeAny(() => {
    const bound = anySignal([live.signal, dead.signal])
    assert.equal(bound.aborted, true)
    assert.equal(bound.reason, 'gone')
  })
})

test('anySignal keeps single and empty inputs usable', () => {
  const only = new AbortController()
  assert.equal(anySignal([only.signal]), only.signal)
  assert.equal(anySignal([]).aborted, false)
  assert.equal(anySignal([undefined, null]).aborted, false)
})

test('anySignal still honors the native implementation when present', () => {
  const first = new AbortController(), second = new AbortController()
  const bound = anySignal([first.signal, second.signal])
  second.abort('native')
  assert.equal(bound.aborted, true)
  assert.equal(bound.reason, 'native')
})

test('abortable stops waiting without cancelling the underlying operation', async () => {
  let finish
  const operation = new Promise(resolve => { finish = resolve })
  const controller = new AbortController(), reason = new Error('caller left')
  const waiting = abortable(operation, controller.signal)
  controller.abort(reason)
  await assert.rejects(waiting, error => error === reason)
  finish('completed')
  assert.equal(await operation, 'completed')
})

test('abortable forwards settlement and removes its abort listener', async t => {
  const controller = new AbortController()
  const signal = controller.signal
  const remove = t.mock.method(signal, 'removeEventListener')
  assert.equal(await abortable(Promise.resolve('ok'), signal), 'ok')
  assert.equal(remove.mock.callCount(), 1)
  await assert.rejects(abortable(Promise.reject(new Error('failed')), signal), /failed/)
  assert.equal(remove.mock.callCount(), 2)
  const dead = new AbortController(); dead.abort('already gone')
  await assert.rejects(abortable(Promise.resolve('ignored'), dead.signal), error => error === 'already gone')
})
}

// ---- expect.test.mjs ----
{
test('no criteria is unknown instead of a fake pass', () => {
  const result = evaluateDataExpect(undefined, { columns: ['id'], rows: [['1']], rowCount: 1 })
  assert.equal(result.verdict, 'unknown')
  assert.deepEqual(result.checks, [])
})

test('rowCount and firstRow decide pass or fail', () => {
  const passed = evaluateDataExpect(
    { rowCount: 1, firstRow: { id: 1, note: 'ok' } },
    { columns: ['id', 'note'], rows: [['1', 'ok']], rowCount: 1 },
  )
  assert.equal(passed.verdict, 'pass')
  assert.equal(passed.checks.length, 3)

  const failed = evaluateDataExpect(
    { rowCount: 2, firstRow: { id: 2 } },
    { columns: ['id'], rows: [['1']], rowCount: 1 },
  )
  assert.equal(failed.verdict, 'fail')
})

test('numeric text must be decimal, not hex or exponent', () => {
  const hex = evaluateDataExpect({ firstRow: { id: 16 } }, { columns: ['id'], rows: [['0x10']] })
  assert.equal(hex.verdict, 'fail')
  const exponent = evaluateDataExpect({ firstRow: { id: 1000 } }, { columns: ['id'], rows: [['1e3']] })
  assert.equal(exponent.verdict, 'fail')
  const decimal = evaluateDataExpect({ firstRow: { id: 16 } }, { columns: ['id'], rows: [['16']] })
  assert.equal(decimal.verdict, 'pass')
  const padded = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [['1.00']] })
  assert.equal(padded.verdict, 'pass')
  const fraction = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [['1.5']] })
  assert.equal(fraction.verdict, 'fail')
})

test('invalid criteria shapes stay unknown instead of throwing during evaluation', () => {
  const badCount = evaluateDataExpect({ rowCount: -1 }, { columns: ['id'], rows: [['1']] })
  assert.equal(badCount.verdict, 'unknown')
  assert.match(badCount.checks[0].reason, /非负整数/)
  const badCountType = evaluateDataExpect({ rowCount: 1.5 }, { columns: ['id'], rows: [['1']] })
  assert.equal(badCountType.verdict, 'unknown')
  const badFirstRow = evaluateDataExpect({ firstRow: 'id=1' }, { columns: ['id'], rows: [['1']] })
  assert.equal(badFirstRow.verdict, 'unknown')
  assert.match(badFirstRow.checks[0].reason, /firstRow/)
  const noRows = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: 'nope' })
  assert.equal(noRows.verdict, 'unknown')
  const badRow = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: ['not-an-array'] })
  assert.equal(badRow.verdict, 'unknown')
  assert.match(badRow.checks[0].reason, /首行不是单元格数组/)
})

test('empty rows and missing columns are decided, masked cells stay unknown', () => {
  const empty = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['id'], rows: [] })
  assert.equal(empty.verdict, 'fail')
  assert.match(empty.checks[0].reason, /没有返回行/)

  const missing = evaluateDataExpect({ firstRow: { id: 1 } }, { columns: ['note'], rows: [['x']] })
  assert.equal(missing.verdict, 'fail')
  assert.match(missing.checks[0].reason, /没有这一列/)

  const masked = evaluateDataExpect(
    { firstRow: { note: 'x' } },
    { columns: ['note'], rows: [[{ masked: true, type: 'string', length: 3 }]] },
  )
  assert.equal(masked.verdict, 'unknown')
  assert.match(masked.checks[0].reason, /脱敏/)

  const omitted = evaluateDataExpect({ firstRow: { note: 'x' } }, { columns: ['note'], rows: [[undefined]] })
  assert.equal(omitted.verdict, 'unknown')
  assert.match(omitted.checks[0].reason, /已省略/)
})

test('too many criteria become unknown instead of hiding a dropped failure', () => {
  const firstRow = {}
  for (let index = 0; index < 40; index++) firstRow[`c${index}`] = index
  const columns = Object.keys(firstRow)
  const rows = [columns.map((_column, index) => String(index))]
  const result = evaluateDataExpect({ firstRow, rowCount: 99 }, { columns, rows, rowCount: 1 })
  assert.equal(result.verdict, 'unknown')
  assert.equal(result.checks.at(-1).name, 'expect.truncated')
})

test('a cancelled execution cannot be judged pass', () => {
  const cancelled = evaluateExecutionExpect('cancelled', { rowCount: 0 }, { columns: [], rows: [], rowCount: 0 })
  assert.equal(cancelled.verdict, 'unknown')
  assert.deepEqual(cancelled.checks, [])
  const second = evaluateExecutionExpect('cancelled', { firstRow: { id: 1 } }, { columns: ['id'], rows: [['1']], rowCount: 1 })
  assert.equal(second.verdict, 'unknown')
  const succeeded = evaluateExecutionExpect('succeeded', { rowCount: 0 }, { columns: [], rows: [], rowCount: 0 })
  assert.equal(succeeded.verdict, 'pass')
})

test('secret column values never echo plaintext in checks', () => {
  for (const column of ['password', 'credential', 'private_key', 'session_key', 'userPassword', 'clientSecret', 'loginToken']) {
    const result = evaluateDataExpect(
      { firstRow: { [column]: 'hunter2' } },
      { columns: [column], rows: [['hunter2']] },
    )
    assert.equal(result.verdict, 'pass', column)
    assert.equal(result.checks[0].expected, '***', column)
    assert.equal(result.checks[0].actual, '***', column)
    assert.doesNotMatch(JSON.stringify(result.checks), /hunter2/, column)
  }
})

test('an invalid expect shape is rejected', () => {
  assert.throws(() => assertDataExpectShape('rowCount=1'), /expect 必须是对象/)
  assert.throws(() => assertDataExpectShape([]), /expect 必须是对象/)
  assert.doesNotThrow(() => assertDataExpectShape({ rowCount: 1 }))
})
}

// ---- kafka-refs.test.mjs ----
{
test('group-topic ref encodes both components into one unambiguous key', () => {
  assert.equal(groupTopicRef('g:1', 't/2'), 'gtopic:g%3A1:t%2F2')
  assert.equal(groupTopicRef('消费组', '订单'), `gtopic:${encodeURIComponent('消费组')}:${encodeURIComponent('订单')}`)
})

test('group-topic ref round-trips components split on the first separator', () => {
  const ref = groupTopicRef('group:a/b', 'topic:x:y')
  assert.ok(ref.startsWith('gtopic:'))
  const body = ref.slice('gtopic:'.length)
  const split = body.indexOf(':')
  assert.ok(split > 0)
  assert.equal(decodeURIComponent(body.slice(0, split)), 'group:a/b')
  assert.equal(decodeURIComponent(body.slice(split + 1)), 'topic:x:y')
})
}

// ---- sensitive-column.test.mjs ----
{
const CASES = [
  { name: 'password', sensitive: true },
  { name: 'user_password', sensitive: true },
  { name: 'userPassword', sensitive: true },
  { name: 'api-key', sensitive: true },
  { name: 'sessionKey', sensitive: true },
  { name: 'Authorization', sensitive: true },
  { name: 'username', sensitive: false },
  { name: 'createdAt', sensitive: false },
  { name: 'author', sensitive: false },
  { name: 'passwordless', sensitive: false },
]

for (const { name, sensitive } of CASES) {
  test(`sensitive column rule treats ${name} as ${sensitive ? 'sensitive' : 'ordinary'}`, () => {
    assert.equal(isSensitiveColumnName(name), sensitive)
  })
}

test('sensitive column rule keeps caller-side trim semantics unchanged', () => {
  assert.equal(isSensitiveColumnName('  userPassword  '), true)
  assert.equal(isSensitiveColumnName('  username  '), false)
})
}

// ---- shared-text.test.mjs ----
{
const reference = bytes => createHash('sha256').update(bytes).digest('hex')

/** 临时隐藏 crypto.subtle，模拟 http://内网IP 这类非安全上下文。 */
function withoutSubtle(run) {
  const cryptoApi = globalThis.crypto
  Object.defineProperty(cryptoApi, 'subtle', { value: undefined, configurable: true })
  try { return run() } finally { delete cryptoApi.subtle }
}

test('clipSql truncates by UTF-8 bytes without splitting characters', () => {
  const sql = '数'.repeat(6000) // 18000 bytes > 16 KiB
  const clipped = clipSql(sql)
  assert.ok(clipped, '截断结果不得为空')
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 16 * 1024)
  assert.ok(!clipped.includes('\uFFFD'), 'must not produce replacement characters')
})

test('clipSql preserves short SQL unchanged and rejects non-string input', () => {
  assert.equal(clipSql('SELECT 1'), 'SELECT 1')
  assert.equal(clipSql(''), undefined)
  assert.equal(clipSql(undefined), undefined)
  assert.equal(clipSql(null), undefined)
  assert.equal(clipSql(42), undefined)
})

test('clipSql keeps mixed ASCII and multibyte content inside the byte budget', () => {
  const mixed = 'SELECT 1 -- 中文注释'.repeat(2000)
  const clipped = clipSql(mixed)
  assert.ok(clipped)
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 16 * 1024)
  assert.ok(!clipped.includes('\uFFFD'))
})

test('sha256Hex matches the published test vectors through WebCrypto', async () => {
  assert.equal(await sha256Hex(new Uint8Array()), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(await sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
})

test('sha256Hex falls back to the pure JS implementation without crypto.subtle', async () => {
  const empty = await withoutSubtle(() => sha256Hex(new Uint8Array()))
  assert.equal(empty, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  const abc = await withoutSubtle(() => sha256Hex(new TextEncoder().encode('abc')))
  assert.equal(abc, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('sha256Hex handles block boundaries and long inputs exactly like Node', async () => {
  for (const length of [55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
    const bytes = new Uint8Array(randomBytes(length))
    const native = await sha256Hex(bytes)
    assert.equal(native, reference(bytes), `native length ${length}`)
    const fallback = await withoutSubtle(() => sha256Hex(bytes))
    assert.equal(fallback, native, `fallback length ${length}`)
  }
  const million = new TextEncoder().encode('a'.repeat(1_000_000))
  assert.equal(await withoutSubtle(() => sha256Hex(million)), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0')
})

test('objects and arrays open the structured view', () => {
  assert.deepEqual(parseJsonStructure('{"a":1,"b":[2,3]}'), { a: 1, b: [2, 3] })
  assert.deepEqual(parseJsonStructure('[1,"x",null]'), [1, 'x', null])
})

test('scalars and invalid text stay in the raw view', () => {
  assert.equal(parseJsonStructure('42'), undefined)
  assert.equal(parseJsonStructure('"text"'), undefined)
  assert.equal(parseJsonStructure('null'), undefined)
  assert.equal(parseJsonStructure('not json'), undefined)
  assert.equal(parseJsonStructure(''), undefined)
})

test('values above the parse budget are not attempted', () => {
  const huge = `{"a":"${'x'.repeat(262144)}"}`
  assert.equal(parseJsonStructure(huge), undefined)
})
}

// ---- shared-values.test.mjs ----
{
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
}
