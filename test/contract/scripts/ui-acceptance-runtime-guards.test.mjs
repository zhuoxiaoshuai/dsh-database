import test from 'node:test'
import assert from 'node:assert/strict'
import { createRecorder, regionExitCode } from '../../../scripts/region-ga01-03/report.mjs'
import {
  BENIGN_CONSOLE_ERROR_PATTERNS,
  isApprovedConsoleNoise,
  resultTabsVerdict,
  runtimeFailureItems,
} from '../../../scripts/lib/acceptance-shared.mjs'
import { summarizeVisibleOverflow } from '../../../scripts/lib/visible-overflow.mjs'

function recorder() {
  return createRecorder({ region: 'GA-TEST', title: '回归', entry: 'test', viewports: [1440], themes: ['light'] })
}

function add(record, dimension, verdict) {
  record.add(dimension, { id: `${dimension}-1`, item: '检查', designValue: 1, designSource: 'test', measured: { value: 1 }, verdict })
}

test('region verdict: empty or all-N/A records resolve to N/A and exit non-zero', () => {
  const empty = recorder().result()
  assert.equal(empty.regionVerdict, 'N/A')
  assert.equal(regionExitCode([empty.regionVerdict]), 1)

  const notApplicable = recorder()
  notApplicable.notApplicable('layout', '宿主域，未执行')
  const allNa = notApplicable.result()
  assert.equal(allNa.regionVerdict, 'N/A')
  assert.equal(regionExitCode([allNa.regionVerdict]), 1)
})

test('region verdict: partial N/A does not mask PASS, and FAIL keeps a distinct outcome', () => {
  const partial = recorder()
  partial.notApplicable('layout', '宿主域，未执行')
  add(partial, 'function', 'PASS')
  assert.equal(partial.result().regionVerdict, 'PASS')
  assert.equal(regionExitCode(['PASS']), 0)

  add(partial, 'interaction', 'N/A')
  assert.equal(partial.result().regionVerdict, 'PASS')

  const failed = recorder()
  add(failed, 'function', 'PASS')
  add(failed, 'interaction', 'FAIL')
  assert.equal(failed.result().regionVerdict, 'FAIL')
  assert.equal(regionExitCode(['PASS', 'N/A']), 1)
  assert.equal(regionExitCode(['FAIL', 'N/A']), 1)
})

const OVERFLOW_PARTS = {
  primary: '.db-primary',
  input: '.db-workbench input:not([type=checkbox])',
  badgeOk: '.db-resource-badge.is-ok',
  empty: '.db-empty-state',
}

function overflowSamples(overrides = {}) {
  return Object.fromEntries(Object.keys(OVERFLOW_PARTS).map(key => [key, { selector: OVERFLOW_PARTS[key], dx: 0, dy: 0, ...overrides[key] }]))
}

test('visible overflow: each missing or invisible required part fails with its selector', () => {
  for (const key of Object.keys(OVERFLOW_PARTS)) {
    const samples = overflowSamples()
    samples[key] = null
    const result = summarizeVisibleOverflow(samples, OVERFLOW_PARTS)
    assert.equal(result.pass, false, key)
    assert.match(result.actual, new RegExp(OVERFLOW_PARTS[key].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(result.actual, /缺失|不可见/)
  }
  const empty = summarizeVisibleOverflow({}, OVERFLOW_PARTS)
  assert.equal(empty.pass, false)
  for (const selector of Object.values(OVERFLOW_PARTS)) assert.ok(empty.actual.includes(selector))
})

test('visible overflow: visible non-overflowing parts pass, real overflow or invalid geometry fails', () => {
  assert.deepEqual(summarizeVisibleOverflow(overflowSamples(), OVERFLOW_PARTS), { pass: true, actual: '无溢出' })
  const result = summarizeVisibleOverflow(overflowSamples({ empty: { dx: 41, dy: 0 } }), OVERFLOW_PARTS)
  assert.equal(result.pass, false)
  assert.match(result.actual, /\.db-empty-state dx=41 dy=0/)
  const invalid = summarizeVisibleOverflow(overflowSamples({ input: { dx: Number.NaN, dy: 0 } }), OVERFLOW_PARTS)
  assert.equal(invalid.pass, false)
  assert.match(invalid.actual, /\.db-workbench input/)
})

const MESSAGE_CONTRACT = {
  selected: 'true',
  visible: true,
  body: '1 · 成功\nSELECT order_id, customer, amount, status, created_at, channel, note, payload FROM business.records LIMIT 20\n返回 20 行',
  hasReceipts: true,
  hasSuccessReceipt: true,
  hasContractSql: true,
  errorView: false,
}

test('result tabs: a visible rendered receipt with contract content is required to pass', () => {
  assert.equal(resultTabsVerdict(MESSAGE_CONTRACT).pass, true)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, selected: 'false' }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, visible: false }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, body: '   ' }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, hasReceipts: false }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, hasSuccessReceipt: false }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, hasContractSql: false }).pass, false)
  assert.equal(resultTabsVerdict({ ...MESSAGE_CONTRACT, body: '1 · 失败\n查询出错', errorView: true }).pass, false)
})

test('runtime diagnostics: page errors and unapproved console errors become failing items', () => {
  const diagnostics = [
    { kind: 'pageerror', text: 'injected page failure' },
    { kind: 'console.error', text: 'injected console failure' },
  ]
  const items = runtimeFailureItems(diagnostics)
  assert.equal(items.length, 2)
  assert.ok(items.every(item => item.status === 'fail'))
  assert.match(items[0].reason, /injected page failure/)
  assert.match(items[1].reason, /injected console failure/)
  assert.equal(runtimeFailureItems(diagnostics).filter(item => item.status === 'fail').length ? 1 : 0, 1)
})

test('console noise: only exact approved patterns are ignored, page errors never are', () => {
  assert.deepEqual(BENIGN_CONSOLE_ERROR_PATTERNS, [])
  assert.equal(isApprovedConsoleNoise('anything', []), false)
  assert.equal(isApprovedConsoleNoise('Failed to load resource: 404', []), false)
  assert.equal(isApprovedConsoleNoise('approved fixture noise', [/^approved fixture noise$/]), true)
  assert.equal(isApprovedConsoleNoise('approved fixture noise: unexpected suffix', [/^approved fixture noise$/]), false)
  const approved = [{ kind: 'console.error', text: 'approved fixture noise', approved: true }]
  assert.deepEqual(runtimeFailureItems(approved), [])
  const pageError = [{ kind: 'pageerror', text: 'approved fixture noise', approved: true }]
  assert.equal(runtimeFailureItems(pageError).length, 1)
})
