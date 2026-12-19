import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TABLE_LOCK_ACTION_OPTIONS,
  tableLocksForSave,
  tableLocksFromSettings,
  tableNotesForSave,
  tableNotesFromSettings,
} from '../../../../src/client/workspace/connection/table-rule-form.ts'

test('should return undefined when settings have no tableLocks', () => {
  // Arrange
  const settings = {}

  // Act
  const locks = tableLocksFromSettings(settings)

  // Assert
  assert.equal(locks, undefined)
})

test('should return a copy rather than the stored array when tableLocks exist', () => {
  // Arrange
  const stored = [{ table: 'orders', action: 'readonly' }]

  // Act
  const locks = tableLocksFromSettings({ tableLocks: stored })

  // Assert
  assert.deepEqual(locks, stored)
  assert.notEqual(locks, stored)
})

test('should return undefined when settings are missing entirely for tableNotes', () => {
  // Arrange
  const settings = undefined

  // Act
  const notes = tableNotesFromSettings(settings)

  // Assert
  assert.equal(notes, undefined)
})

test('should keep summary and schema when tableNotes are present', () => {
  // Arrange
  const stored = [{ schema: 'app', table: 'orders', summary: '订单主表' }]

  // Act
  const notes = tableNotesFromSettings({ tableNotes: stored })

  // Assert
  assert.deepEqual(notes, stored)
  assert.notEqual(notes, stored)
})

test('should treat undefined as empty list when saving tableLocks', () => {
  // Arrange
  const input = undefined

  // Act
  const result = tableLocksForSave(input)

  // Assert
  assert.deepEqual(result, { ok: true, locks: [] })
})

test('should reject an empty table name when saving tableLocks', () => {
  // Arrange
  const input = [{ table: '', action: 'readonly' }]

  // Act
  const result = tableLocksForSave(input)

  // Assert
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /第 1 条/)
  assert.match(result.error, /表名不能为空/)
})

test('should reject a blank summary when saving tableNotes', () => {
  // Arrange
  const input = [{ table: 'orders', summary: '   ' }]

  // Act
  const result = tableNotesForSave(input)

  // Assert
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /第 1 条/)
  assert.match(result.error, /释义不能为空/)
})

test('should expose both lock actions with readable labels', () => {
  // Arrange
  const values = TABLE_LOCK_ACTION_OPTIONS.map(option => option.value)

  // Act
  const labels = TABLE_LOCK_ACTION_OPTIONS.map(option => option.label)

  // Assert
  assert.deepEqual(values, ['readonly', 'deny'])
  assert.ok(labels.every(label => label.length > 0))
})
