import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_TABLE_NOTES,
  TABLE_NOTE_MAX_CHARS,
  collectTableNotes,
  findTableNote,
  requireTableNotes,
  sanitizeTableNotes,
} from '../../../../src/shared/table-notes.ts'
import { validateConnection } from '../../../../src/shared/connection-input.ts'
import { normalizeLegacyStoredSettings } from '../../../../src/host/data-sources/stored-config.ts'
import { connectionInput } from '../../../support/connection.mjs'
test('should treat missing notes as an empty list when value is undefined or null', () => {
  assert.deepEqual(sanitizeTableNotes(undefined), { ok: true, notes: [] })
  assert.deepEqual(sanitizeTableNotes(null), { ok: true, notes: [] })
})

test('should reject non-array input when notes are not an array', () => {
  for (const value of ['释义', { table: 'users', summary: '用户表' }, 1, true]) {
    assert.deepEqual(sanitizeTableNotes(value), { ok: false, error: '表释义必须是数组。' })
  }
})

test('should reject malformed table note entries when element is not a plain object', () => {
  for (const entry of [null, 'users', 1, [], true]) {
    assert.deepEqual(sanitizeTableNotes([entry]), { ok: false, error: '第 1 条表释义格式无效。' })
  }
})

test('should reject empty summaries when summary is missing or whitespace only', () => {
  for (const summary of ['', '   ', undefined, 1]) {
    assert.deepEqual(sanitizeTableNotes([{ table: 'users', summary }]), {
      ok: false,
      error: '第 1 条表释义的释义不能为空。',
    })
  }
})

test('should reject long summaries when summary exceeds 200 characters', () => {
  assert.deepEqual(sanitizeTableNotes([{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }]), {
    ok: false,
    error: '第 1 条表释义的释义不能超过 200 个字符。',
  })
  assert.equal(sanitizeTableNotes([{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS) }]).ok, true)
})

test('should reject more notes than the limit when entries exceed 100', () => {
  const notes = Array.from({ length: MAX_TABLE_NOTES + 1 }, (_, index) => ({
    table: `table_${index}`,
    summary: '释义',
  }))
  const result = sanitizeTableNotes(notes)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_TABLE_NOTES)))
  assert.equal(sanitizeTableNotes(notes.slice(0, MAX_TABLE_NOTES)).ok, true)
})

test('should reject invalid table and schema names when they are blank or too long', () => {
  assert.deepEqual(sanitizeTableNotes([{ table: '', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的表名不能为空。',
  })
  assert.deepEqual(sanitizeTableNotes([{ table: 'a'.repeat(129), summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的表名不能超过 128 个字符。',
  })
  assert.deepEqual(sanitizeTableNotes([{ schema: '  ', table: 'users', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的 Schema 不能为空。',
  })
  assert.deepEqual(sanitizeTableNotes([{ schema: 'a'.repeat(129), table: 'users', summary: '释义' }]), {
    ok: false,
    error: '第 1 条表释义的 Schema 不能超过 128 个字符。',
  })
})

test('should normalize valid notes and omit schema key when schema is absent', () => {
  const result = sanitizeTableNotes([{ table: ' users ', summary: ' 用户表 ' }])
  assert.deepEqual(result, { ok: true, notes: [{ table: 'users', summary: '用户表' }] })
  assert.equal('schema' in result.notes[0], false)
  assert.deepEqual(sanitizeTableNotes([{ schema: ' app ', table: ' orders ', summary: '订单表' }]), {
    ok: true,
    notes: [{ schema: 'app', table: 'orders', summary: '订单表' }],
  })
})

test('should find a note case-insensitively when table names differ in case', () => {
  const notes = [{ schema: 'APP', table: 'Users', summary: ' 用户表 ' }]
  assert.equal(findTableNote(notes, 'app', 'users'), '用户表')
  assert.equal(findTableNote(notes, undefined, 'USERS'), undefined)
})

test('should prefer schema note over table-only note when both match', () => {
  const notes = [
    { table: 'users', summary: '通用说明' },
    { schema: 'app', table: 'users', summary: '应用库说明' },
  ]
  assert.equal(findTableNote(notes, 'app', 'users'), '应用库说明')
  assert.equal(findTableNote(notes, 'other', 'users'), '通用说明')
  assert.equal(findTableNote(notes, undefined, 'users'), '通用说明')
})

test('should return undefined when no note matches', () => {
  const notes = [{ table: 'users', summary: '用户表' }]
  assert.equal(findTableNote(notes, undefined, 'orders'), undefined)
  assert.equal(findTableNote(undefined, 'app', 'users'), undefined)
  assert.equal(findTableNote([], 'app', 'users'), undefined)
})

test('should return only matched notes keyed by the caller table names when collecting', () => {
  const notes = [
    { table: 'users', summary: '用户表' },
    { table: 'orders', summary: '订单表' },
  ]
  assert.deepEqual(collectTableNotes(notes, undefined, ['USERS', 'missing']), { USERS: '用户表' })
})

test('should prefer schema notes when collecting with a schema', () => {
  const notes = [
    { table: 'users', summary: '通用说明' },
    { schema: 'app', table: 'users', summary: '应用库说明' },
  ]
  assert.deepEqual(collectTableNotes(notes, 'app', ['users']), { users: '应用库说明' })
  assert.deepEqual(collectTableNotes(notes, 'other', ['users']), { users: '通用说明' })
})

test('should collect at most 50 notes when more tables match', () => {
  const notes = Array.from({ length: 60 }, (_, index) => ({ table: `table_${index}`, summary: `释义 ${index}` }))
  const tables = Array.from({ length: 60 }, (_, index) => `TABLE_${index}`)
  const collected = collectTableNotes(notes, undefined, tables)
  assert.equal(Object.keys(collected).length, 50)
  assert.equal(collected.TABLE_0, '释义 0')
  assert.equal(collected.TABLE_49, '释义 49')
  assert.equal('TABLE_50' in collected, false)
})

test('should distinguish missing notes from an explicit empty array when requiring', () => {
  assert.equal(requireTableNotes(undefined), undefined)
  assert.deepEqual(requireTableNotes([]), [])
  assert.deepEqual(requireTableNotes([{ table: ' users ', summary: ' 用户表 ' }]), [{ table: 'users', summary: '用户表' }])
})

test('should throw a field-level error when requiring invalid notes', () => {
  assert.throws(
    () => requireTableNotes([{ table: '', summary: '用户表' }]),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should reject invalid notes through the connection save validation', () => {
  const input = connectionInput()
  assert.throws(
    () => validateConnection({ ...input, tableNotes: [{ table: '', summary: '用户表' }] }),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, tableNotes: [{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }] }),
    error => error instanceof Error && /释义不能超过 200 个字符/.test(error.message),
  )
})

test('should keep valid notes through save validation and stored normalization', () => {
  const input = connectionInput()
  const valid = { schema: ' app ', table: ' orders ', summary: ' 订单表 ' }
  const saved = validateConnection({ ...input, tableNotes: [valid] })
  assert.deepEqual(saved.tableNotes, [{ schema: 'app', table: 'orders', summary: '订单表' }])
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    tableNotes: [{ schema: 'app', table: 'orders', summary: '订单表' }],
  })
  assert.deepEqual(stored.tableNotes, [{ schema: 'app', table: 'orders', summary: '订单表' }])
  assert.equal(stored.password, undefined)
})

test('should omit tableNotes from the saved object when not provided', () => {
  const input = connectionInput()
  assert.equal('tableNotes' in validateConnection(input), false)
  assert.equal('tableNotes' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})

test('should degrade damaged stored notes without dropping the connection', () => {
  const input = connectionInput()
  const damaged = [
    [{ table: '', summary: '用户表' }],
    [{ table: 'users', summary: '', action: 'x' }],
    [{ table: 'users', summary: 'a'.repeat(TABLE_NOTE_MAX_CHARS + 1) }],
    '用户表',
  ]
  for (const tableNotes of damaged) {
    const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableNotes })
    assert.equal(stored.tableNotes, undefined)
    assert.equal(stored.host, input.host)
    assert.equal(stored.database, input.database)
  }
})

test('should drop an explicitly empty stored note list to keep legacy shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableNotes: [] })
  assert.equal('tableNotes' in stored, false)
})

test('should return an empty object when nothing matches', () => {
  assert.deepEqual(collectTableNotes([{ table: 'users', summary: '用户表' }], undefined, ['orders']), {})
  assert.deepEqual(collectTableNotes(undefined, 'app', ['users']), {})
  assert.deepEqual(collectTableNotes([], 'app', []), {})
})
