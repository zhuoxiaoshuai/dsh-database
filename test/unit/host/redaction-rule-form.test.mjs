import test from 'node:test'
import assert from 'node:assert/strict'
import { REDACTION_ACTION_OPTIONS, redactionRulesForSave, redactionRulesFromSettings } from '../../../src/client/workspace/connection/redaction-rule-form.ts'

test('should return an empty list when the connection has no saved rules', () => {
  assert.deepEqual(redactionRulesFromSettings(undefined), [])
  assert.deepEqual(redactionRulesFromSettings({}), [])
  assert.deepEqual(redactionRulesFromSettings({ redactionRules: undefined }), [])
})

test('should keep saved rule fields and copy them when editing', () => {
  const saved = [{ schema: 'app', table: 'orders', column: 'amount', action: 'mask' }, { column: 'note', action: 'omit' }]
  const draft = redactionRulesFromSettings({ redactionRules: saved })
  assert.deepEqual(draft, saved)
  assert.notEqual(draft[0], saved[0])
  draft[0].column = 'changed'
  assert.equal(saved[0].column, 'amount')
})

test('should allow an explicitly empty rule list when saving', () => {
  assert.deepEqual(redactionRulesForSave([]), { ok: true, rules: [] })
  assert.deepEqual(redactionRulesForSave(undefined), { ok: true, rules: [] })
})

test('should trim rule fields and drop blank optional names before saving', () => {
  assert.deepEqual(
    redactionRulesForSave([{ schema: ' app ', table: ' orders ', column: ' amount ', action: 'mask' }]),
    { ok: true, rules: [{ schema: 'app', table: 'orders', column: 'amount', action: 'mask' }] },
  )
  assert.deepEqual(
    redactionRulesForSave([{ column: ' note ', action: 'allow' }]),
    { ok: true, rules: [{ column: 'note', action: 'allow' }] },
  )
})

test('should reject a blank column when saving the form', () => {
  for (const column of ['', '   ']) {
    const result = redactionRulesForSave([{ column, action: 'mask' }])
    assert.equal(result.ok, false)
    assert.match(result.error, /第 1 条.*列名/)
  }
})

test('should reject an unknown action when saving the form', () => {
  const result = redactionRulesForSave([{ column: 'amount', action: 'deny' }])
  assert.equal(result.ok, false)
  assert.match(result.error, /第 1 条.*动作/)
})

test('should expose Chinese labels for every action when rendering the selector', () => {
  assert.deepEqual(REDACTION_ACTION_OPTIONS.map(option => option.value), ['mask', 'omit', 'allow'])
  assert.deepEqual(REDACTION_ACTION_OPTIONS.map(option => option.label), ['掩码', '省略', '允许'])
})
