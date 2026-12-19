import test from 'node:test'
import assert from 'node:assert/strict'
import { redactQueryResult, selectListSources } from '../../../../src/host/ai-redaction.ts'
import { nativeErrorText } from '../../../../src/host/connect-error.mjs'

test('default allow returns cell values when columns are reliable', () => {
  const out = redactQueryResult({
    sql: 'SELECT note FROM records', tables: ['records'], schema: 'app', connectionId: 'c1',
    columns: ['note'], rows: [['secret']], truncated: false, elapsedMs: 4, executionId: 'e1',
  })
  assert.equal(out.ok, true)
  assert.equal(out.rowCount, 1)
  assert.deepEqual(out.rows[0], ['secret'])
  assert.deepEqual(out.redaction, ['allow'])
})

test('allow mask omit apply per column and join sources omit unreliable sql', () => {
  const allowed = redactQueryResult({
    sql: 'SELECT id, note, extra FROM records', tables: ['records'], schema: 'app', connectionId: 'c1',
    columns: ['id', 'note', 'extra'], rows: [['1', 'secret', 'x']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [
      { column: 'id', action: 'allow' },
      { column: 'note', action: 'mask' },
    ],
  })
  assert.deepEqual(allowed.rows[0][0], '1')
  assert.equal(allowed.rows[0][1].masked, true)
  assert.equal(allowed.rows[0][2], 'x')
  assert.deepEqual(selectListSources('SELECT a.id FROM records a JOIN other b ON a.id=b.id', 1), [['a', 'id']])
  const joined = redactQueryResult({
    sql: 'SELECT a.id FROM records a JOIN other b ON a.id=b.id', tables: ['records', 'other'],
    columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1, executionId: 'e2',
    rules: [{ column: 'id', action: 'allow' }],
  })
  assert.deepEqual(joined.redaction, ['allow'])
  assert.deepEqual(joined.rows, [['1']])
  const expr = redactQueryResult({
    sql: 'SELECT COUNT(id) FROM records', tables: ['records'],
    columns: ['COUNT(id)'], rows: [['2']], truncated: false, elapsedMs: 1, executionId: 'e3',
    rules: [{ column: 'COUNT(id)', action: 'allow' }],
  })
  assert.deepEqual(expr.redaction, ['allow'])
  assert.deepEqual(expr.rows, [['2']])
})

test('tool errors pass secrets through unchanged', () => {
  const text = 'failed password=hunter2 connectString=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)(PORT=1521)))'
  assert.equal(nativeErrorText(text), text)
})

test('credential text in an error stays unchanged', () => {
  assert.equal(nativeErrorText('pwd: one passwd=two password=hunter2'), 'pwd: one passwd=two password=hunter2')
  assert.equal(nativeErrorText('protectedPassword=sealed, after'), 'protectedPassword=sealed, after')
  const descriptor = 'connectString=(DESCRIPTION=(ADDRESS=(HOST=private-db)(PORT=1521)))'
  assert.equal(nativeErrorText(descriptor), descriptor)
})

test('native error text does not truncate or redact', () => {
  const text = `protectedPassword=${'s'.repeat(500)},after`
  assert.equal(nativeErrorText(text), text)
})

test('aliases cannot bypass source column redaction',()=>{
  for(const sql of ['SELECT note AS public FROM records','SELECT note public FROM records']) {
    const result=redactQueryResult({sql,tables:['records'],columns:['public'],rows:[['secret']],truncated:false,elapsedMs:1,executionId:'e',rules:[{column:'note',action:'mask'}]})
    assert.deepEqual(result.redaction,['mask'])
    assert.equal(JSON.stringify(result).includes('secret'),false)
  }
})

test('aggregates, aliases, joins and subqueries return rows with source-column rules applied', () => {
  const counted = redactQueryResult({
    sql: 'SELECT COUNT(*) AS total FROM records', tables: ['records'],
    columns: ['total'], rows: [['42']], truncated: false, elapsedMs: 1, executionId: 'e1',
  })
  assert.deepEqual(counted.redaction, ['allow'])
  assert.deepEqual(counted.rows, [['42']])

  const joined = redactQueryResult({
    sql: 'SELECT r.id, u.note AS public_note FROM records r JOIN users u ON r.id = u.record_id',
    tables: ['records', 'users'], schema: 'app', connectionId: 'c1',
    columns: ['id', 'public_note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e2',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(joined.redaction, ['allow', 'mask'])
  assert.equal(joined.rows[0][0], '1')
  assert.equal(joined.rows[0][1].masked, true)
  assert.equal(JSON.stringify(joined).includes('secret'), false)

  const sub = redactQueryResult({
    sql: 'SELECT r.id, r.note FROM records r WHERE r.id IN (SELECT l.record_id FROM links l)',
    tables: ['records', 'links'], columns: ['id', 'note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e3',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(sub.redaction, ['allow', 'mask'])
  assert.equal(JSON.stringify(sub).includes('secret'), false)

  // 派生表用别名藏源列：整句标识符参与判定，仍命中 note。
  const derived = redactQueryResult({
    sql: 'SELECT x FROM (SELECT note AS x FROM records) t',
    tables: ['records'], columns: ['x'], rows: [['secret']], truncated: false, elapsedMs: 1, executionId: 'e4',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(derived.redaction, ['mask'])
  assert.equal(JSON.stringify(derived).includes('secret'), false)
})

test('SELECT * keeps name-based rules and credential floor', () => {
  const star = redactQueryResult({
    sql: 'SELECT * FROM records', tables: ['records'],
    columns: ['id', 'note', 'password'], rows: [['1', 'secret', 'hunter2']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(star.redaction, ['allow', 'mask', 'mask'])
  assert.equal(JSON.stringify(star).includes('secret'), false)
  assert.equal(JSON.stringify(star).includes('hunter2'), false)
})

test('unmappable shapes stay fail-closed with omit', () => {
  const union = redactQueryResult({
    sql: 'SELECT note AS v FROM records UNION SELECT note FROM archive', tables: ['records', 'archive'],
    columns: ['v'], rows: [['secret']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ column: 'note', action: 'mask' }],
  })
  assert.deepEqual(union.redaction, ['omit'])
  assert.equal(union.rows, undefined)

  const mixed = redactQueryResult({
    sql: 'SELECT id, * FROM records', tables: ['records'],
    columns: ['id', 'note'], rows: [['1', 'secret']], truncated: false, elapsedMs: 1, executionId: 'e2',
  })
  assert.deepEqual(mixed.redaction, ['omit', 'omit'])
  assert.equal(mixed.rows, undefined)
})

test('credential floor catches sensitive source columns behind aliases or expressions', () => {
  for (const [sql, columns] of [
    ['SELECT password AS x FROM users', ['x']],
    ['SELECT COUNT(password) AS n FROM users', ['n']],
  ]) {
    const out = redactQueryResult({
      sql, tables: ['users'], columns, rows: [['hunter2']], truncated: false, elapsedMs: 1, executionId: 'e',
      rules: [{ column: columns[0], action: 'allow' }],
    })
    assert.deepEqual(out.redaction, ['mask'], sql)
    assert.equal(JSON.stringify(out).includes('hunter2'), false)
  }
})

test('cell-value floor masks Bearer and credential-bearing values in generic columns', () => {
  const base = {
    sql: 'SELECT password, note FROM users', tables: ['users'],
    columns: ['password', 'note'], rows: [['hunter2', 'Bearer abc.def.ghi']],
    truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const redacted = redactQueryResult(base)
  assert.deepEqual(redacted.redaction, ['mask', 'mask'])
  assert.equal(JSON.stringify(redacted).includes('hunter2'), false)
  assert.equal(JSON.stringify(redacted).includes('abc.def.ghi'), false)

  // 普通列里的非凭据原值原样保留。
  const ordinary = redactQueryResult({ ...base, sql: 'SELECT note FROM users', columns: ['note'], rows: [['secret']] })
  assert.deepEqual(ordinary.rows, [['secret']])

  // 显式 allow 不能绕过凭据 floor。
  const allowed = redactQueryResult({ ...base, rules: [{ column: 'password', action: 'allow' }] })
  assert.equal(allowed.redaction[0], 'mask')

  // 通用列内的 Bearer 值同样触发单元格 floor（与列名无关）。
  const bearer = redactQueryResult({
    sql: 'SELECT note FROM users', tables: ['users'], columns: ['note'], rows: [['Bearer abc.def.ghi']],
    rules: [{ column: 'note', action: 'allow' }],
  })
  assert.deepEqual(bearer.redaction, ['mask'])
  assert.equal(JSON.stringify(bearer).includes('abc.def.ghi'), false)
})

test('schema+table+column rules outrank table and column-only rules regardless of order', () => {
  const base = {
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'shop', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const columnFirst = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'omit' },
    { schema: 'shop', table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(columnFirst.redaction, ['mask'])
  assert.deepEqual(columnFirst.rows[0][0], { masked: true, type: 'string', length: 3, empty: false })

  const specificFirst = redactQueryResult({ ...base, rules: [
    { schema: 'shop', table: 'orders', column: 'amount', action: 'mask' },
    { table: 'orders', column: 'amount', action: 'omit' },
    { column: 'amount', action: 'allow' },
  ] })
  assert.deepEqual(specificFirst.redaction, ['mask'])

  // table+column 高于 column-only。
  const tableOverColumn = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'omit' },
  ] })
  assert.deepEqual(tableOverColumn.redaction, ['omit'])
  assert.equal(tableOverColumn.rows, undefined)
})

test('equal priority keeps the first declared rule', () => {
  const base = {
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'shop', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const maskFirst = redactQueryResult({ ...base, rules: [
    { table: 'orders', column: 'amount', action: 'mask' },
    { table: 'orders', column: 'amount', action: 'allow' },
  ] })
  assert.deepEqual(maskFirst.redaction, ['mask'])
  const allowFirst = redactQueryResult({ ...base, rules: [
    { table: 'orders', column: 'amount', action: 'allow' },
    { table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(allowFirst.redaction, ['allow'])
  assert.deepEqual(allowFirst.rows, [['100']])
})

test('explicit allow cannot bypass the built-in credential floor', () => {
  const out = redactQueryResult({
    sql: 'SELECT password FROM users', tables: ['users'], schema: 'app', connectionId: 'c1',
    columns: ['password'], rows: [['hunter2']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ schema: 'app', table: 'users', column: 'password', action: 'allow' }],
  })
  assert.deepEqual(out.redaction, ['mask'])
  assert.equal(JSON.stringify(out).includes('hunter2'), false)
})

test('should match schema and table ignoring case when rule identifiers differ from the query', () => {
  const base = {
    sql: 'SELECT amount FROM ORDERS', tables: ['ORDERS'], schema: 'SALES', connectionId: 'Conn-1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  // 规则小写（含空白）匹配大写输入。
  const ruleLower = redactQueryResult({ ...base, rules: [
    { connectionId: 'Conn-1', schema: ' sales ', table: ' orders ', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(ruleLower.redaction, ['mask'])
  // 规则大写匹配小写输入（反向）。
  const ruleUpper = redactQueryResult({
    ...base, sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'sales',
    rules: [{ connectionId: 'Conn-1', schema: 'SALES', table: 'ORDERS', column: 'amount', action: 'mask' }],
  })
  assert.deepEqual(ruleUpper.redaction, ['mask'])
})

test('should keep connectionId matching case-sensitive when schema and table ignore case', () => {
  const out = redactQueryResult({
    sql: 'SELECT amount FROM orders', tables: ['orders'], schema: 'sales', connectionId: 'Conn-1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
    rules: [{ connectionId: 'conn-1', schema: 'SALES', table: 'ORDERS', column: 'amount', action: 'mask' }],
  })
  assert.deepEqual(out.redaction, ['allow'])
  assert.deepEqual(out.rows, [['100']])
})

test('should keep deterministic priority when rule identifiers use different case', () => {
  const base = {
    sql: 'SELECT amount FROM ORDERS', tables: ['ORDERS'], schema: 'SALES', connectionId: 'c1',
    columns: ['amount'], rows: [['100']], truncated: false, elapsedMs: 1, executionId: 'e1',
  }
  const maskWins = redactQueryResult({ ...base, rules: [
    { column: 'amount', action: 'allow' },
    { schema: 'sales', table: 'orders', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(maskWins.redaction, ['mask'])
  const allowWins = redactQueryResult({ ...base, rules: [
    { schema: 'sales', table: 'orders', column: 'amount', action: 'allow' },
    { table: 'ORDERS', column: 'amount', action: 'mask' },
  ] })
  assert.deepEqual(allowWins.redaction, ['allow'])
})

test('SQL text runner returns authorized table provenance to non-SIT model projection', async()=>{
  const {TextOperationRunner}=await import('../../../../src/host/text-operation-runner.ts')
  const {redactQueryResult}=await import('../../../../src/host/ai-redaction.ts')
  const runner=new TextOperationRunner({valid:()=>true,connection:()=>({id:'c',generation:'g',name:'fixture',dialect:'mysql',environment:'uat',database:'app'}),document:()=>{throw Error('not requested')},acquireRun:()=> 'lease',releaseRun:()=>{},send:async()=>({columns:['note'],rows:[['allowed']],truncated:false,elapsedMs:1})})
  const outcome=await runner.run({ owner: 'owner', connectionId: 'c', generation: 'g', text: 'SELECT note FROM records', initiator: 'ai', context: {schema:'app'}, options: {sql:{sourceKind:'sql',entry:'shared-query'}} })
  assert.deepEqual(outcome.tables,['records'])
  assert.deepEqual(redactQueryResult({sql:outcome.sql,tables:outcome.tables,...outcome.result,executionId:'e'}).rows,[['allowed']])
})
