import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_TABLE_LOCKS, requireTableLocks, sanitizeTableLocks, tableLockVerdict } from '../../../../src/shared/sql-locks.ts'
import { validateConnection } from '../../../../src/shared/connection-input.ts'
import { normalizeLegacyStoredSettings } from '../../../../src/host/data-sources/stored-config.ts'
import { connectionInput } from '../../../support/connection.mjs'
test('should treat missing locks as an empty list when value is undefined or null', () => {
  assert.deepEqual(sanitizeTableLocks(undefined), { ok: true, locks: [] })
  assert.deepEqual(sanitizeTableLocks(null), { ok: true, locks: [] })
})

test('should reject non-array input when locks are not an array', () => {
  for (const value of ['deny', { table: 'users', action: 'deny' }, 1, true]) {
    assert.deepEqual(sanitizeTableLocks(value), { ok: false, error: '数据锁规则必须是数组。' })
  }
})

test('should reject empty table names when table is blank', () => {
  for (const table of ['', '   ', undefined, 1]) {
    assert.deepEqual(sanitizeTableLocks([{ table, action: 'deny' }]), {
      ok: false,
      error: '第 1 条数据锁规则的表名不能为空。',
    })
  }
})

test('should reject long table names when table exceeds 128 characters', () => {
  assert.deepEqual(sanitizeTableLocks([{ table: 'a'.repeat(129), action: 'deny' }]), {
    ok: false,
    error: '第 1 条数据锁规则的表名不能超过 128 个字符。',
  })
  assert.equal(sanitizeTableLocks([{ table: 'a'.repeat(128), action: 'deny' }]).ok, true)
})

test('should reject more locks than the limit when entries exceed 200', () => {
  const locks = Array.from({ length: MAX_TABLE_LOCKS + 1 }, () => ({ table: 'users', action: 'deny' }))
  const result = sanitizeTableLocks(locks)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_TABLE_LOCKS)))
  assert.equal(sanitizeTableLocks(locks.slice(0, MAX_TABLE_LOCKS)).ok, true)
})

test('should reject invalid actions when action is not readonly or deny', () => {
  for (const action of ['read', 'DENY', 'Readonly', '', 1, undefined]) {
    assert.deepEqual(sanitizeTableLocks([{ table: 'users', action }]), {
      ok: false,
      error: '第 1 条数据锁规则的动作必须是 readonly 或 deny。',
    })
  }
})

test('should reject malformed table lock entries when element is not a plain object', () => {
  for (const entry of [null, 'users', 1, [], true]) {
    assert.deepEqual(sanitizeTableLocks([entry]), { ok: false, error: '第 1 条数据锁规则格式无效。' })
  }
})

test('should normalize valid locks and omit schema key when schema is absent', () => {
  const result = sanitizeTableLocks([{ table: ' users ', action: 'deny' }])
  assert.deepEqual(result, { ok: true, locks: [{ table: 'users', action: 'deny' }] })
  assert.equal('schema' in result.locks[0], false)
  assert.deepEqual(sanitizeTableLocks([{ schema: ' app ', table: ' orders ', action: 'readonly' }]), {
    ok: true,
    locks: [{ schema: 'app', table: 'orders', action: 'readonly' }],
  })
})

test('should reject blank schema when schema is explicitly provided', () => {
  for (const schema of ['', '   ']) {
    assert.deepEqual(sanitizeTableLocks([{ schema, table: 'users', action: 'deny' }]), {
      ok: false,
      error: '第 1 条数据锁规则的 Schema 不能为空。',
    })
  }
})

test('should deny both reads and writes when lock action is deny', () => {
  const locks = [{ table: 'users', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: true, lock: locks[0], table: 'users' })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write'), { denied: true, lock: locks[0], table: 'users' })
})

test('should allow reads and deny writes when lock action is readonly', () => {
  const locks = [{ table: 'users', action: 'readonly' }]
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: false })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write'), { denied: true, lock: locks[0], table: 'users' })
})

test('should match table names case-insensitively when rule and statement differ in case', () => {
  const locks = [{ table: 'USERS', action: 'deny' }]
  assert.equal(tableLockVerdict(locks, ['users'], 'read').denied, true)
  assert.equal(tableLockVerdict(locks, ['Users'], 'write').table, 'Users')
})

test('should prefer schema rule over table-only rule when both match', () => {
  const locks = [
    { table: 'users', action: 'deny' },
    { schema: 'app', table: 'users', action: 'readonly' },
  ]
  // 传 schema 参数时命中 schema 规则，readonly 不挡读。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read', 'app'), { denied: false })
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'write', 'app'), {
    denied: true,
    lock: locks[1],
    table: 'users',
  })
  // schema 匹配同样大小写不敏感。
  assert.equal(tableLockVerdict(locks, ['users'], 'write', 'APP').lock, locks[1])
})

test('should prefer deny over readonly when several rules match at the same level', () => {
  const locks = [
    { table: 'users', action: 'readonly' },
    { table: 'users', action: 'deny' },
  ]
  const verdict = tableLockVerdict(locks, ['users'], 'read')
  assert.equal(verdict.denied, true)
  assert.equal(verdict.lock.action, 'deny')
})

test('should allow everything when tables or locks are empty', () => {
  const locks = [{ table: 'users', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, [], 'read'), { denied: false })
  assert.deepEqual(tableLockVerdict(undefined, ['users'], 'write'), { denied: false })
  assert.deepEqual(tableLockVerdict([], ['users'], 'write'), { denied: false })
})

test('should deny when any involved table is locked', () => {
  const locks = [{ table: 'orders', action: 'deny' }]
  assert.deepEqual(tableLockVerdict(locks, ['users', 'orders'], 'read'), {
    denied: true,
    lock: locks[0],
    table: 'orders',
  })
})

test('should distinguish missing locks from an explicit empty array when requiring', () => {
  assert.equal(requireTableLocks(undefined), undefined)
  assert.deepEqual(requireTableLocks([]), [])
  assert.deepEqual(requireTableLocks([{ table: ' users ', action: 'deny' }]), [{ table: 'users', action: 'deny' }])
})

test('should throw a field-level error when requiring invalid locks', () => {
  assert.throws(
    () => requireTableLocks([{ table: 'users', action: 'drop' }]),
    error => error instanceof Error && /动作必须是 readonly 或 deny/.test(error.message),
  )
  assert.throws(
    () => requireTableLocks([{ table: '  ', action: 'deny' }]),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should reject invalid locks through the connection save validation', () => {
  const input = connectionInput()
  assert.throws(
    () => validateConnection({ ...input, tableLocks: [{ table: 'users', action: 'drop' }] }),
    error => error instanceof Error && /动作必须是 readonly 或 deny/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, tableLocks: [{ table: '', action: 'deny' }] }),
    error => error instanceof Error && /表名不能为空/.test(error.message),
  )
})

test('should keep valid locks through save validation and stored normalization', () => {
  const input = connectionInput()
  const valid = { schema: ' app ', table: ' users ', action: 'readonly' }
  const saved = validateConnection({ ...input, tableLocks: [valid] })
  assert.deepEqual(saved.tableLocks, [{ schema: 'app', table: 'users', action: 'readonly' }])
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    tableLocks: [{ schema: 'app', table: 'users', action: 'readonly' }],
  })
  assert.deepEqual(stored.tableLocks, [{ schema: 'app', table: 'users', action: 'readonly' }])
  assert.equal(stored.password, undefined)
})

test('should omit tableLocks from the saved object when not provided', () => {
  const input = connectionInput()
  assert.equal('tableLocks' in validateConnection(input), false)
  assert.equal('tableLocks' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})

test('should degrade damaged stored locks without dropping the connection', () => {
  const input = connectionInput()
  for (const tableLocks of [[{ table: '', action: 'deny' }], [{ table: 'users', action: 'drop' }], 'deny']) {
    const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableLocks })
    assert.equal(stored.tableLocks, undefined)
    assert.equal(stored.host, input.host)
    assert.equal(stored.database, input.database)
  }
})

test('should drop an explicitly empty stored lock list to keep legacy shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', tableLocks: [] })
  assert.equal('tableLocks' in stored, false)
})

test('should match schema rules only when the caller supplies a schema', () => {
  const locks = [{ schema: 'app', table: 'users', action: 'deny' }]
  // authorize 输出的表名通常不带 schema，因此仅表名匹配不到 schema 规则。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read'), { denied: false })
  // 显式传入 schema 参数后可以命中。
  assert.deepEqual(tableLockVerdict(locks, ['users'], 'read', 'app'), {
    denied: true,
    lock: locks[0],
    table: 'users',
  })
  // 表名本身写成 schema.table 时也能命中。
  assert.deepEqual(tableLockVerdict(locks, ['APP.USERS'], 'read'), {
    denied: true,
    lock: locks[0],
    table: 'APP.USERS',
  })
})
