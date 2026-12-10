import test from 'node:test'
import assert from 'node:assert/strict'
import { queryColumnsReliable, redactQueryResult } from '../src/host/ai-redaction.ts'
import { nativeErrorText } from '../src/host/connect-error.mjs'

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
  assert.equal(queryColumnsReliable('SELECT a.id FROM records a JOIN other b ON a.id=b.id', 2), false)
  const joined = redactQueryResult({
    sql: 'SELECT a.id FROM records a JOIN other b ON a.id=b.id', tables: ['records', 'other'],
    columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1, executionId: 'e2',
    rules: [{ column: 'id', action: 'allow' }],
  })
  assert.equal(joined.rows, undefined)
  const expr = redactQueryResult({
    sql: 'SELECT COUNT(id) FROM records', tables: ['records'],
    columns: ['COUNT(id)'], rows: [['2']], truncated: false, elapsedMs: 1, executionId: 'e3',
    rules: [{ column: 'COUNT(id)', action: 'allow' }],
  })
  assert.equal(expr.rows, undefined)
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
    assert.equal(result.rows,undefined)
  }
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
  const {TextOperationRunner}=await import('../src/host/text-operation-runner.ts')
  const {redactQueryResult}=await import('../src/host/ai-redaction.ts')
  const runner=new TextOperationRunner({valid:()=>true,connection:()=>({id:'c',generation:'g',name:'fixture',dialect:'mysql',environment:'uat',database:'app'}),document:()=>{throw Error('not requested')},acquireRun:()=> 'lease',releaseRun:()=>{},send:async()=>({columns:['note'],rows:[['allowed']],truncated:false,elapsedMs:1})})
  const outcome=await runner.run({ owner: 'owner', connectionId: 'c', generation: 'g', text: 'SELECT note FROM records', initiator: 'ai', context: {schema:'app'}, options: {sql:{sourceKind:'sql',entry:'shared-query'}} })
  assert.deepEqual(outcome.tables,['records'])
  assert.deepEqual(redactQueryResult({sql:outcome.sql,tables:outcome.tables,...outcome.result,executionId:'e'}).rows,[['allowed']])
})
