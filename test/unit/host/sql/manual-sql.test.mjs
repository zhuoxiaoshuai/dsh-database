import test from 'node:test'
import assert from 'node:assert/strict'
import { createSqlTextExecution } from '../../../../src/host/data-sources/sql-execution.ts'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { oracleDialect } from '../../../../src/host/data-sources/oracle/driver.mjs'
import { oceanbaseOracleDialect } from '../../../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { oracleManualStatements } from '../../../../src/host/manual-sql.mjs'
import { executeSql, manualPageStatement } from '../../../../src/host/query.mjs'
import { hostDeadlineFor } from '../../../../src/host/request-timeouts.mjs'
import { sanitizeConnectionWorkbench, sanitizeSharedQuery } from '../../../../src/shared/workbench.ts'
import { sanitizeExecutionDocument } from '../../../../src/shared/execution-document.ts'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { connectionApi } from '../../../../src/host/connection-api.ts'
import { CONNECTION_REQUEST_MAX_BYTES, DEFAULT_QUERY_PAGE_SIZE } from '../../../../src/shared/limits.ts'
import { SQL_PAYLOAD_HEADER } from '../../../../src/shared/database-actions.ts'

test('manual SQL reaches a native MySQL session without policy, readonly setup or result caps', async () => {
  const collected = []
  globalThis.__manualSqlSeen = collected
  const source = `import { EventEmitter } from 'node:events';
    export default { createConnection(options) {
      if (!options.multipleStatements) throw new Error('native batch disabled');
      const db = new EventEmitter();
      db.stream = new EventEmitter();
      db.connect = done => done(); db.destroy = () => {};
      db.promise = () => ({ query: async request => {
        const text = typeof request === 'string' ? request : request.sql;
        globalThis.__manualSqlSeen.push(text);
        if (text.startsWith('USE ')) return [{}, undefined];
        if (request.timeout !== undefined || !text.startsWith('/* native script */') || !text.includes('CREATE TABLE v(x INT)')) throw new Error('unexpected SQL wrapping or session policy: ' + text);
        return [{ affectedRows: 0 }, undefined];
      } });
      db.query = (request, params) => {
        const text = typeof request === 'string' ? request : request.sql;
        globalThis.__manualSqlSeen.push(text);
        if (request.timeout !== 25000 || text !== 'SELECT * FROM v') throw new Error('unexpected SELECT or timeout: ' + text);
        const query = new EventEmitter();
        queueMicrotask(() => {
          query.emit('fields', [{ name: 'X', columnType: 253 }]);
          for (let i = 0; i < 800; i++) query.emit('result', ['native']);
          query.emit('end');
        });
        return query;
      };
      return db;
    } }`
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'mysql2' ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context)
  } })
  try {
    const result = await executeSql({ lane: 'manual', schema: 'outside_visible_list', limit: 1,
      sql: '/* native script */\n' + ' '.repeat(70000) + 'CREATE TABLE v(x INT); SELECT * FROM v;' },
      { dialect: 'mysql', environment: 'pvt', username: 'fixture' }, undefined)
    assert.equal(result.rows.length, 800)
    assert.equal(result.truncated, false)
    assert.equal(collected.length, 3)
    assert.equal(collected[0], 'USE `outside_visible_list`')
    assert.match(collected[1], /^\/\* native script \*\//)
    assert.match(collected[1], /CREATE TABLE v\(x INT\)$/)
    assert.ok(collected[1].length > 70000)
    assert.equal(collected[2], 'SELECT * FROM v')
    assert.deepEqual(result.steps.map(step => step.scope), ['statement', 'statement'])
    assert.deepEqual(result.steps.map(step => step.status), ['succeeded', 'succeeded'])
  } finally { delete globalThis.__manualSqlSeen; hooks.deregister() }
})

test('MySQL split script stops at the failing statement and returns the raw database error', async () => {
  const collected = []
  globalThis.__manualSqlSeen = collected
  const databaseError = "Unknown column 'missing' in 'field list'"
  const source = `import { EventEmitter } from 'node:events';
    export default { createConnection() {
      const db = new EventEmitter();
      db.connect = done => done(); db.destroy = () => {};
      db.promise = () => ({
        commit: async () => {}, rollback: async () => {},
        query: async request => {
          const text = typeof request === 'string' ? request : request.sql;
          globalThis.__manualSqlSeen.push(text);
          if (text === 'INSERT INTO t VALUES (1)') return [{ affectedRows: 1 }, undefined];
          if (text === 'UPDATE t SET a = missing') throw Object.assign(new Error(${JSON.stringify(databaseError)}), { code: 'ER_BAD_FIELD_ERROR' });
          throw new Error('unexpected SQL: ' + text);
        },
      });
      return db;
    } }`
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'mysql2' ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context)
  } })
  try {
    let failure
    await assert.rejects(executeSql({
      lane: 'manual', sql: 'INSERT INTO t VALUES (1); UPDATE t SET a = missing; INSERT INTO t VALUES (2)',
    }, { dialect: 'mysql', environment: 'pvt', username: 'fixture' }, undefined), error => { failure = error; return true })
    assert.equal(failure.message, databaseError)
    assert.equal(failure.databaseCode, 'ER_BAD_FIELD_ERROR')
    assert.deepEqual(failure.steps.map(step => step.status), ['succeeded', 'failed', 'not-run'])
    assert.deepEqual(failure.steps.map(step => step.scope), ['statement', 'statement', 'statement'])
    assert.equal(failure.steps[1].message, databaseError)
    assert.equal(failure.steps[2].message, undefined)
    assert.deepEqual(collected, ['INSERT INTO t VALUES (1)', 'UPDATE t SET a = missing'])
  } finally { delete globalThis.__manualSqlSeen; hooks.deregister() }
})

test('MySQL compound script falls back to one native batch and reports raw error with script scope', async () => {
  const collected = []
  globalThis.__manualSqlSeen = collected
  const script = 'CREATE PROCEDURE p() BEGIN SELECT 1; END; SELECT 2;'
  const source = `import { EventEmitter } from 'node:events';
    export default { createConnection() {
      const db = new EventEmitter();
      db.connect = done => done(); db.destroy = () => {};
      db.promise = () => ({
        commit: async () => {}, rollback: async () => {},
        query: async request => {
          globalThis.__manualSqlSeen.push(typeof request === 'string' ? request : request.sql);
          throw Object.assign(new Error('You have an error in your SQL syntax'), { code: 'ER_PARSE_ERROR' });
        },
      });
      return db;
    } }`
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'mysql2' ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context)
  } })
  try {
    let failure
    await assert.rejects(executeSql({ lane: 'manual', sql: script },
      { dialect: 'mysql', environment: 'pvt', username: 'fixture' }, undefined), error => { failure = error; return true })
    assert.deepEqual(collected, [script])
    assert.equal(failure.message, 'You have an error in your SQL syntax')
    assert.equal(failure.effect, 'none')
    assert.equal(failure.steps.length, 1)
    assert.equal(failure.steps[0].status, 'failed')
    assert.equal(failure.steps[0].scope, 'script')
    assert.equal(failure.steps[0].message, 'You have an error in your SQL syntax')
  } finally { delete globalThis.__manualSqlSeen; hooks.deregister() }
})

test('ordinary manual SELECT statements are auto-paged while constrained forms stay verbatim', () => {
  // 普通单条 SELECT（含 WHERE / ORDER / JOIN）都追加方言分页，步长与单次上限统一为 500；
  // 显式 LIMIT/OFFSET/TOP、集合运算、锁、导出与多语句保持原样，避免改写语义。
  const pageSize = DEFAULT_QUERY_PAGE_SIZE
  assert.equal(manualPageStatement('select * from quota_credit_info', 0, 'mysql'), `select * from quota_credit_info\nLIMIT ${pageSize + 1} OFFSET 0`)
  assert.equal(manualPageStatement('SELECT * FROM `nl_risk`.`t`;', 2, 'mysql'), `SELECT * FROM \`nl_risk\`.\`t\`\nLIMIT ${pageSize + 1} OFFSET ${pageSize * 2}`)
  assert.equal(manualPageStatement('select id from t where x = 1 order by id', 0, 'mysql'), `select id from t where x = 1 order by id\nLIMIT ${pageSize + 1} OFFSET 0`)
  assert.equal(manualPageStatement('select * from a join b on a.id = b.id', 0, 'postgresql'), `select * from a join b on a.id = b.id\nLIMIT ${pageSize + 1} OFFSET 0`)
  // 字符串、注释、子查询里的关键字不参与顶层判断；末尾行注释不会吞掉追加的分页子句。
  assert.equal(manualPageStatement("select * from t where note = 'limit 10' -- trailing", 0, 'mysql'), `select * from t where note = 'limit 10' -- trailing\nLIMIT ${pageSize + 1} OFFSET 0`)
  assert.equal(manualPageStatement('select * from (select * from t limit 10) x', 0, 'mysql'), `select * from (select * from t limit 10) x\nLIMIT ${pageSize + 1} OFFSET 0`)
  // SQL Server 的 OFFSET/FETCH 必须带 ORDER BY：没有顶层 ORDER 时补占位排序，已有排序时不重复追加。
  assert.equal(manualPageStatement('select * from demo_types', 0, 'sqlserver'), `select * from demo_types ORDER BY (SELECT NULL)\nOFFSET 0 ROWS FETCH NEXT ${pageSize + 1} ROWS ONLY`)
  assert.equal(manualPageStatement('select * from demo_types', 1, 'sqlserver'), `select * from demo_types ORDER BY (SELECT NULL)\nOFFSET ${pageSize} ROWS FETCH NEXT ${pageSize + 1} ROWS ONLY`)
  assert.equal(manualPageStatement('select * from demo_types order by id desc', 1, 'sqlserver'), `select * from demo_types order by id desc\nOFFSET ${pageSize} ROWS FETCH NEXT ${pageSize + 1} ROWS ONLY`)
  for (const sql of [
    'select * from t limit 10',
    'select top 10 * from t',
    'select * from t offset 5 rows',
    'select * from t union select * from u',
    'select * from t; select * from u',
    'update t set x = 1',
    'select * from t for update',
    'select * from t lock in share mode',
    'select * into outfile \'/tmp/x\' from t',
  ]) assert.equal(manualPageStatement(sql, 0, 'mysql'), undefined, sql)
})

test('single-statement manual reads stream with a byte budget instead of buffering the whole result', async () => {
  const fields = [{ name: 'payload', columnType: 253, characterSet: 45 }]
  const query = new EventEmitter(), stream = new EventEmitter()
  const chunk = 'x'.repeat(1024 * 1024)
  const conn = {
    stream,
    query() {
      queueMicrotask(() => {
        query.emit('fields', fields)
        for (let index = 0; index < 20; index += 1) query.emit('result', [chunk])
        query.emit('end')
      })
      return query
    },
  }
  const result = await mysqlDialect.executeManual(conn, 'select * from t', [])
  // 20 × 1MB 远超 8MB 预算：必须截断并给出可读提示，而不是把整份结果留在堆里。
  assert.equal(result.truncated, true)
  assert.ok(result.rows.length > 0 && result.rows.length < 20, `实际保留 ${result.rows.length} 行`)
  assert.match(result.warning, /内存上限/)
  const total = result.rows.reduce((bytes, row) => bytes + Buffer.byteLength(String(row[0])), 0)
  assert.ok(total <= 8 * 1024 * 1024, `实际 ${total} 字节`)
})

test('manual editor drafts and SQL documents preserve long text on restoration', () => {
  const sql = 'SELECT 1 /*' + 'x'.repeat(70000) + '*/'
  assert.equal(sanitizeConnectionWorkbench({ queryTabs: [{ id: 'tab', sql }] }).queryTabs[0].sql, sql)
  assert.equal(sanitizeSharedQuery({ sql, controller: 'user' }).sql, sql)
  assert.equal(sanitizeExecutionDocument({ text: sql, controller: 'user' }, 'oracle').text, sql)
})

test('manual retry is dispatched when the user explicitly retries a previous write', async () => {
  const { runSqlBatch, createSqlBatch } = await import('../../../../src/shared/sql-batch.ts')
  let calls = 0
  const result = await runSqlBatch({ steps: [{ ...createSqlBatch(['DELETE FROM t'])[0], status: 'unknown', writeReceipt: 'unknown' }], retry: true, signal: new AbortController().signal,
    execute: async () => { calls++; return { columns: [], rows: [], truncated: false, elapsedMs: 1, affectedRows: 1 } } })
  assert.equal(calls, 1)
  assert.equal(result[0].status, 'ok')
})

test('human SQL bypasses parsing, size, schema and environment policy in every SQL entry', async () => {
  for (const dialect of ['mysql', 'oracle', 'oceanbase-oracle']) {
    const execution = createSqlTextExecution(dialect)
    for (const entry of ['default', 'query', 'manual-query', 'shared-query', 'knowledge', 'explain']) {
      const options = { sourceKind: 'sql', entry }
      const text = '/*' + 'x'.repeat(70000) + '*/\nCREATE USER example; SELECT * FROM cross_schema.v;'
      const prepared = await execution.authorize(execution.prepareText(text, { schema: '' }, options), 'user', { dialect, environment: 'pvt' }, options)
      assert.equal(prepared.action, 'manual-query')
      assert.equal(prepared.authorized, undefined)
      assert.equal(prepared.input.sql, text)
    }
  }
  assert.equal(hostDeadlineFor('manual-query'), Infinity)
  assert.equal(hostDeadlineFor('query'), 32000)
})

test('Oracle client delimiters preserve complete PL/SQL and quoted semicolons', async () => {
  assert.deepEqual(await oracleManualStatements("SELECT ';' FROM dual; SELECT 2 FROM dual; -- done"), ["SELECT ';' FROM dual", 'SELECT 2 FROM dual'])
  assert.deepEqual(await oracleManualStatements("SELECT '\\' FROM dual; SELECT 2 FROM dual;"), ["SELECT '\\' FROM dual", 'SELECT 2 FROM dual'])
  assert.deepEqual(await oracleManualStatements('SELECT 8\n/\n2 FROM DUAL;\n/\nSELECT 3 FROM DUAL;'), ['SELECT 8\n/\n2 FROM DUAL', 'SELECT 3 FROM DUAL'])
  const block = "-- header\nBEGIN\n NULL;\n EXECUTE IMMEDIATE q'[select ';' from dual]';\nEND;"
  assert.deepEqual(await oracleManualStatements(block), [block])
  assert.deepEqual(await oracleManualStatements(block + '\n/\nSELECT 1 FROM dual;'), [block, 'SELECT 1 FROM dual'])
  const procedure = 'CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;'
  assert.deepEqual(await oracleManualStatements(procedure + '\n/\n'), [procedure])
  const inline = "WITH FUNCTION f RETURN VARCHAR2 IS BEGIN RETURN '😀'; END; SELECT f() FROM dual"
  assert.deepEqual(await oracleManualStatements(inline + '; SELECT 2 FROM dual;'), [inline, 'SELECT 2 FROM dual'])
})

test('MySQL native results retain all rows, fields, statements and database errors', async () => {
  const text = 'SET @x=1; SELECT @x', rows = Array.from({ length: 800 }, () => ['value'])
  const query = async options => {
    assert.equal(options.sql, text)
    assert.equal(options.timeout, undefined)
    return [[{ affectedRows: 0 }, rows], [undefined, [{ name: 'x', columnType: 253 }]]]
  }
  const result = await mysqlDialect.executeManual({ promise: () => ({ query }) }, text, [])
  assert.equal(result.rows.length, 800)
  assert.equal(result.batch.length, 2)
  assert.equal(result.truncated, false)
  await assert.rejects(mysqlDialect.executeManual({ promise: () => ({ query: async () => { throw Object.assign(new Error('native syntax error'), { code: 'ER_PARSE_ERROR' }) } }) }, text, []), error => error.category === 'database-rejection' && error.effect === 'none' && error.message === 'native syntax error')
})

test('Oracle manual execution fetches all rows and accepts non-query native results', async () => {
  let count = 0, closed = false
  const connection = { execute: async (_text, _binds, options) => {
    assert.equal(options.autoCommit, false)
    return { metaData: [{ name: 'X', dbTypeName: 'VARCHAR2' }], resultSet: {
      getRows: async () => count++ < 12 ? Array.from({ length: 50 }, () => ['x']) : [], close: async () => { closed = true },
    } }
  } }
  const result = await oracleDialect.executeManual(connection, 'SELECT X FROM v', [], {})
  assert.equal(result.rows.length, 600)
  assert.equal(closed, true)
  const ddl = await oracleDialect.executeManual({ execute: async () => ({}) }, 'CREATE TABLE t(x INT)', [], {})
  assert.deepEqual(ddl.rows, [])
})

test('Oracle manual session setup rejects a Service Name sent as schema', async () => {
  const make = errorNum => ({ callTimeout: 1, executed: [], async execute(sql) {
    this.executed.push(sql)
    if (errorNum && sql.startsWith('ALTER SESSION')) throw Object.assign(new Error(`ORA-${String(errorNum).padStart(5, '0')}: test error`), { errorNum })
  } })
  const missing = make(1435)
  await assert.rejects(oracleDialect.prepareManual(missing, 'ORCLPDB1'), /ORA-01435/)
  assert.deepEqual(missing.executed, ['ALTER SESSION SET CURRENT_SCHEMA = "ORCLPDB1"'])
  await assert.rejects(oracleDialect.prepareManual(make(942), 'NOPE'), /ORA-00942/)
  const empty = make(0)
  await oracleDialect.prepareManual(empty, '')
  assert.deepEqual(empty.executed, [])
})

test('OceanBase manual session setup rejects a non-schema target', async () => {
  const db = { executed: [], async execute(sql) {
    this.executed.push(sql)
    if (sql.startsWith('ALTER SESSION')) throw Object.assign(new Error('ORA-01435: user does not exist'), { vendorCode: 1435 })
  }, async autoCommit() {} }
  await assert.rejects(oceanbaseOracleDialect.prepareManual(db, 'TENANT_ORCL'), /ORA-01435/)
  assert.deepEqual(db.executed, ['ALTER SESSION SET CURRENT_SCHEMA = "TENANT_ORCL"'])
  const other = { async execute() { throw Object.assign(new Error('ORA-00942: table or view does not exist'), { vendorCode: 942 }) }, async autoCommit() {} }
  await assert.rejects(oceanbaseOracleDialect.prepareManual(other, 'NOPE'), /ORA-00942/)
})

test('Oracle manual scripts honor rollback and return the collected execution plan', async () => {
  const source = `export default { getConnection: async () => {
    let pending = 0, committed = 0;
    return {
      close: async () => {},
      commit: async () => { committed += pending; pending = 0 },
      execute: async (sql, _params, options) => {
        if (sql.startsWith('INSERT')) { if (options.autoCommit) committed++; else pending++; return {rowsAffected:1} }
        if (sql === 'ROLLBACK') { pending = 0; return {} }
        if (sql === 'COMMIT') { committed += pending; pending = 0; return {} }
        if (sql === 'BAD QUERY') throw Object.assign(new Error('ORA-00900: invalid SQL'), { code: 'ORA-00900' })
        if (sql === 'SELECT count(*) FROM t') return {metaData:[{name:'N', dbTypeName:'VARCHAR2'}], resultSet:{
          async getRows() { if(this.read) return []; this.read=true; return [[String(pending + committed)]] }, close:async()=>{}
        }};
        if (sql.includes('DBMS_XPLAN.DISPLAY')) return {metaData:[{name:'PLAN'}],rows:[['PLAN ROW']]};
        return {};
      },
    };
  } }`
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'oracledb' ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context)
  } })
  try {
    const run = sql => executeSql({ lane: 'manual', sql }, { dialect: 'oracle' })
    assert.deepEqual((await run('INSERT INTO t VALUES (1); ROLLBACK; SELECT count(*) FROM t')).rows, [['0']])
    await assert.rejects(run('INSERT INTO t VALUES (1); COMMIT; BAD QUERY;'), error => error.effect === 'unknown' && error.batch?.at(-1)?.sql === 'COMMIT')
    assert.deepEqual((await run('-- plan\nEXPLAIN PLAN FOR SELECT * FROM t')).rows, [['PLAN ROW']])
  } finally { hooks.deregister() }
})

test('Oracle manual scripts publish the committed prefix before cancellation or a later failure', async () => {
  const source = `export default { getConnection: async () => ({
    close: async () => {}, commit: async () => {},
    execute: async sql => {
      if (sql.startsWith('ALTER SESSION')) return {}
      if (sql === 'INSERT INTO t VALUES (1)') return { rowsAffected: 1 }
      if (sql === 'CONNECTION LOST') throw Object.assign(new Error('fixture connection lost'), { code: 'ECONNRESET' })
      throw Object.assign(new Error('ORA-00900: invalid SQL'), { code: 'ORA-00900' })
    },
  }) }`
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'oracledb' ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context)
  } })
  try {
    for (const second of ['BAD QUERY', 'CONNECTION LOST']) {
      const controller = new AbortController(), progress = []
      let failure
      try {
        await executeSql({ lane: 'manual', sql: `INSERT INTO t VALUES (1); ${second}` }, { dialect: 'oracle' }, controller.signal, undefined, undefined,
          snapshot => {
            progress.push(structuredClone(snapshot))
            if (second === 'BAD QUERY' && snapshot.batch.length === 1 && snapshot.steps[1]?.status === 'unknown') controller.abort()
          })
      } catch (error) { failure = error }
      assert.ok(failure)
      assert.ok(progress.length >= 2, `the Worker must receive progress before the terminal cancellation/failure: ${failure?.message}`)
      assert.equal(progress[0].steps[0].status, 'unknown')
      assert.equal(progress[1].steps[0].status, 'succeeded')
      assert.equal(progress[1].batch[0].sql, 'INSERT INTO t VALUES (1)')
      assert.equal(failure.batch[0].sql, 'INSERT INTO t VALUES (1)')
      assert.equal(failure.steps[0].status, 'succeeded')
      if (second === 'BAD QUERY') assert.equal(failure.cancelled, true)
      else assert.equal(failure.steps[1].status, 'unknown')
    }
  } finally { hooks.deregister() }
})

test('connection API stops oversized ordinary bodies and accepts the long SQL transport', async () => {
  let status, dispatched = false
  const response = { writeHead(value) { status = value }, end() {}, once() {}, off() {}, setHeader() {} }
  const large = 'x'.repeat(CONNECTION_REQUEST_MAX_BYTES)
  const send = async (chunks, headers = {}) => {
    const req = Object.assign(Readable.from(chunks, { highWaterMark: 1 }), {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    })
    await connectionApi({ async request() { dispatched = true; return {} } }, {}, 'owner', req, response)
  }
  let finished = false
  await send((async function* () {
    yield Buffer.from(large + 'x')
    yield Buffer.from(large)
    finished = true
  })())
  assert.equal(status, 413)
  assert.equal(finished, false)
  assert.equal(dispatched, false)
  await send([Buffer.from(JSON.stringify({ action: 'manual-query', id: 'a', input: { sql: large } }))], { [SQL_PAYLOAD_HEADER]: '1' })
  assert.equal(status, 200)
  assert.equal(dispatched, true)
})

test('OceanBase manual execution consumes the native cursor beyond 500 rows', async () => {
  let count = 0
  const result = await oceanbaseOracleDialect.executeManual({ execute: async () => ({ metaData: [{ name: 'X' }], resultSet: {
    getRows: async () => count++ < 12 ? Array.from({ length: 50 }, () => ['x']) : [], close: async () => {},
  } }) }, 'SELECT * FROM v', [])
  assert.equal(result.rows.length, 600)
  assert.equal(result.truncated, false)
})

test('manual dispatch checks cancellation before opening a database', async () => {
  const controller = new AbortController(); controller.abort()
  await assert.rejects(executeSql({ sql: 'anything', lane: 'manual' }, { dialect: 'mysql' }, controller.signal), /取消/)
})

test('program prefixes permit comments between every keyword without splitting their body', async () => {
  for (const prefix of ['CREATE /* deployment */ OR REPLACE PROCEDURE', 'CREATE OR -- deployment\n REPLACE FUNCTION', 'CREATE OR REPLACE /* deployment */ NONEDITIONABLE PACKAGE']) {
    const unit = prefix + " p AS BEGIN NULL; EXECUTE IMMEDIATE q'[select ';' from dual]'; END;"
    assert.deepEqual(await oracleManualStatements(unit + '\n/\nSELECT 1 FROM dual;'), [unit, 'SELECT 1 FROM dual'])
  }
})

test('native MySQL rejection preserves the database error without upgrading to unknown', async () => {
  let committed = 0
  const db = {promise:()=>({query:async()=>{committed++;throw Object.assign(new Error('Unknown column'),{code:'ER_BAD_FIELD_ERROR'})}})}
  await assert.rejects(mysqlDialect.executeManual(db,'INSERT INTO t VALUES (1); SELECT missing FROM t',[]), e=>e.effect==='none' && e.category==='database-rejection' && e.databaseCode==='ER_BAD_FIELD_ERROR' && e.message==='Unknown column')
  assert.equal(committed,1)
})
