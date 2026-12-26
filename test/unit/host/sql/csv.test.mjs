import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCatalogTool } from '../../../../src/host/sql-catalog-operation.ts'
import { catalog, normalizeConstraints, normalizeIndexes, tableStats } from '../../../../src/host/catalog.mjs'
import { DRIVER_TIMEOUTS } from '../../../../src/host/request-timeouts.mjs'
import { CSV_MAX_BYTES, CSV_MAX_ROWS, detectDelimiter, parseCsv } from '../../../../src/shared/csv.ts'
import { runDdlSteps } from '../../../../src/host/maintenance.mjs'
import { createDdlPlan } from '../../../../src/host/ddl-plan.mjs'
import { createHash } from 'node:crypto'
import { createDmlPlan } from '../../../../src/host/dml-plan.mjs'

// ---- catalog-notes.test.mjs ----
{
const NOW = '2026-12-10T00:00:00.000Z'

/** 最小连接夹具：prepareCatalogTool 只读 name 与 dialect。 */
const connection = { name: 'fixture', dialect: 'mysql' }

const COLUMNS = [
  { name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI', comment: '主键', precision: 20, scale: 0, extra: 'auto_increment' },
]

/** 按 input.kind 返回固定结构的假 catalog；mysql 的表详情会额外取一次 indexes。 */
function fakeCatalog(extra = {}) {
  return async input => {
    if (input.kind === 'indexes') {
      return { indexes: { status: 'actual', values: [{ name: 'IX_USERS' }] }, collectedAt: NOW, source: 'cache' }
    }
    if (input.kind === 'table') {
      return {
        columns: COLUMNS,
        indexes: { status: 'actual', values: [{ name: 'PRIMARY' }] },
        constraints: { status: 'actual', values: [{ name: 'PRIMARY' }] },
        collectedAt: NOW,
        source: 'cache',
        ...extra,
      }
    }
    if (input.kind === 'tables') {
      return {
        items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE' }, { name: 'audit', kind: 'BASE TABLE' }],
        collectedAt: NOW,
        source: 'cache',
        ...extra,
      }
    }
    throw new Error(`未预期的 catalog 请求：${input.kind}`)
  }
}

/** 跑一次工具 read，返回回执 value。 */
async function run(toolInput, notes, extra) {
  const tool = prepareCatalogTool(connection, toolInput, notes)
  const outcome = await tool.read(fakeCatalog(extra), () => {})
  assert.equal(outcome.status, 'succeeded')
  return outcome.value
}

test('should add note on brief table receipt when a table note matches', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users' }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
  assert.equal(value.columns.length, 1)
  assert.deepEqual(value.columns[0], {
    name: 'id', type: 'bigint', nullable: false, columnKey: 'PRI', comment: '主键', defaultValue: undefined,
    // 精度/标度是类型细节：精简回执也要保留（本批 B2 修复），不能再只放进 omitted。
    precision: 20, scale: 0,
  })
  assert.deepEqual(value.indexes, { status: 'actual', count: 1, names: ['IX_USERS'] })
  assert.deepEqual(value.constraints, { status: 'actual', count: 1, names: ['PRIMARY'] })
  assert.equal(value.omitted.includes('precision'), false)
  assert.equal(value.omitted.includes('extra'), true, 'extra 仍只在完整结构里给')
  assert.equal(typeof value.sql, 'string')
})

test('should add note on full table receipt when brief is false', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users', brief: false }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
  assert.deepEqual(value.columns, COLUMNS)
  assert.deepEqual(value.indexes, { status: 'actual', values: [{ name: 'IX_USERS' }] })
  assert.equal(typeof value.sql, 'string')
})

test('should add note on full table receipt when detailScope is full', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users', detailScope: 'full' }, [{ table: 'users', summary: '用户表' }])
  assert.equal(value.note, '用户表')
})

test('should keep only matched notes keyed by returned table names when listing tables', async () => {
  const value = await run({ kind: 'tables', schema: 'app' }, [
    { table: 'users', summary: '用户表' },
    { schema: 'app', table: 'orders', summary: '订单表' },
  ])
  assert.equal(value.items.length, 3)
  assert.deepEqual(value.notes, { users: '用户表', orders: '订单表' })
  assert.equal(Object.keys(value.notes).length, 2)
})

test('should omit note and notes keys when no notes are configured', async () => {
  const tableValue = await run({ kind: 'table', schema: 'app', table: 'users' })
  assert.equal('note' in tableValue, false)
  const listValue = await run({ kind: 'tables', schema: 'app' })
  assert.equal('notes' in listValue, false)
})

test('should omit note and notes keys when configured notes do not match', async () => {
  const notes = [{ schema: 'app', table: 'missing', summary: '缺失表' }]
  const tableValue = await run({ kind: 'table', schema: 'app', table: 'users' }, notes)
  assert.equal('note' in tableValue, false)
  const listValue = await run({ kind: 'tables', schema: 'app' }, notes)
  assert.equal('notes' in listValue, false)
  assert.equal(listValue.items.length, 3)
})

test('should apply a schema-scoped note only to the matching schema', async () => {
  const notes = [{ schema: 'app', table: 'orders', summary: '应用订单' }]
  const matched = await run({ kind: 'table', schema: 'app', table: 'orders' }, notes)
  assert.equal(matched.note, '应用订单')
  const other = await run({ kind: 'table', schema: 'other', table: 'orders' }, notes)
  assert.equal('note' in other, false)
})

test('should treat damaged note config as unconfigured without throwing', async () => {
  const value = await run({ kind: 'table', schema: 'app', table: 'users' }, [{ table: 'users' }])
  assert.equal('note' in value, false)
  assert.equal(value.columns.length, 1)
})
}

// ---- catalog-tables.test.mjs ----
{
test('mysql table pages reuse one SHOW FULL TABLES snapshot and never touch the dictionary', async () => {
  let showTables = 0, dictionary = 0
  const rows = Array.from({ length: 250 }, (_, index) => ({ Tables_in_biz: `t${index}`, Table_type: index % 25 === 0 ? 'VIEW' : 'BASE TABLE' }))
  const connection = {
    query: async query => {
      const sql = typeof query === 'string' ? query : query.sql
      if (/SHOW FULL TABLES/i.test(sql)) { showTables += 1; return [rows] }
      if (/SHOW TABLE STATUS/i.test(sql)) return [[{ Name: 't0', Engine: 'InnoDB' }]]
      return [[]]
    },
    execute: async () => { dictionary += 1; return [[]] },
  }
  const first = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', offset: 0 })
  const second = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', offset: 100 })
  const third = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', offset: 200 })
  assert.equal(showTables, 1, '首次探测结果直接作为列表快照，不再重复全库 SHOW')
  assert.equal(dictionary, 0, 'SHOW 可用时不得回退字典')
  assert.equal(first.items.length, 100)
  assert.equal(first.more, true)
  assert.equal(second.items[0].name, 't100')
  assert.equal(third.items.length, 50)
  assert.equal(third.more, false)
  assert.equal(first.items[0].kind, 'VIEW')
  assert.equal(first.items[1].kind, 'BASE TABLE')
  assert.equal(first.items[0].comment, '', 'SHOW FULL TABLES 不带注释，补空串而不是 undefined')
  assert.equal(first.items[0].dataBytes, null, '视图体积未知，保持 null')
  assert.equal(first.items[1].dataBytes, undefined, '列表页不取体积列')
  assert.equal(first.collectedAt, second.collectedAt)
  const refreshed = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', offset: 0, refresh: true })
  assert.equal(refreshed.items[0].name, 't0')
  assert.equal(showTables, 2, 'refresh 重新读一次快照')
})

test('mysql first screen probes only SHOW FULL TABLES and defers SHOW TABLE STATUS to the stats channel', async () => {
  const issued = []
  const connection = {
    query: async query => {
      const sql = typeof query === 'string' ? query : query.sql
      issued.push(sql)
      return /SHOW TABLE STATUS/i.test(sql)
        ? [[], [{ name: 'Name' }, { name: 'Engine' }]]
        : [[{ Tables_in_biz: 't0', Table_type: 'BASE TABLE' }]]
    },
  }
  const page = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' })
  assert.equal(page.items[0].name, 't0')
  assert.deepEqual(issued, ['SHOW FULL TABLES FROM `biz`'], '首屏复用探测结果，只发一次 SHOW FULL TABLES，不触发 SHOW TABLE STATUS')

  const before = issued.length
  const stats = await tableStats(connection, 'mysql', { schema: 'biz', tables: ['t0'] })
  assert.equal(stats.items.length, 0)
  assert.equal(issued.length, before + 1, '统计通道：字段探测扫一次全库，首次统计复用该结果')
  assert.match(issued[before], /SHOW TABLE STATUS FROM `biz`/)
  const reuseEnd = issued.length
  await tableStats(connection, 'mysql', { schema: 'biz', tables: ['t0'] })
  assert.equal(issued.length, reuseEnd + 1, '快照只复用一次：下一次统计重新读')
  assert.match(issued[reuseEnd], /SHOW TABLE STATUS FROM `biz`/)
})

test('mysql table stats stay zero-safe on the SHOW TABLE STATUS path', async () => {
  const calls = []
  const connection = {
    query: async query => {
      const sql = typeof query === 'string' ? query : query.sql
      if (/SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_biz: 't0', Table_type: 'BASE TABLE' }]]
      if (/SHOW TABLE STATUS/i.test(sql)) {
        calls.push(sql)
        return [[{ Name: 't0', Engine: 'InnoDB', Rows: '0', Comment: '', Collation: 'utf8mb4_bin', Auto_increment: null, Create_time: null, Update_time: null, Data_length: '0', Index_length: null }]]
      }
      return [[]]
    },
    execute: async () => { throw new Error('统计不应回退字典') },
  }
  const result = await tableStats(connection, 'mysql', { schema: 'biz', tables: ['t0', 't1'] })
  assert.equal(calls.length, 1, '字段探测扫一次全库，首次统计直接复用该快照')
  assert.match(calls[0], /SHOW TABLE STATUS FROM `biz`/)
  // 0 行数是真实值，保留 0；缺列保持 null，不能渲染成 0。
  assert.deepEqual(result.items, [{
    name: 't0', engine: 'InnoDB', tablespace: null, dataBytes: 0, indexBytes: null,
    autoIncrement: null, createdAt: null, updatedAt: null, estimatedRows: 0, comment: '', collation: 'utf8mb4_bin',
  }])
})

test('mysql table stats read named fields on a rowsAsArray query-pool session', async () => {
  // 复刻 mysql2 语义：查询池连接以 rowsAsArray:true 打开，未显式关闭时所有结果集都是数组行。
  const statusFields = [
    { name: 'Name' }, { name: 'Engine' }, { name: 'Rows' }, { name: 'Comment' }, { name: 'Collation' },
    { name: 'Auto_increment' }, { name: 'Data_length' }, { name: 'Index_length' }, { name: 'Create_time' }, { name: 'Update_time' },
  ]
  const statusObject = { Name: 't0', Engine: 'InnoDB', Rows: 2, Comment: '订单', Collation: 'utf8mb4_bin', Auto_increment: 3, Data_length: 1024, Index_length: 128, Create_time: '2026-01-01 00:00:00', Update_time: '2026-01-02 00:00:00' }
  const statusArray = statusFields.map(field => statusObject[field.name])
  const connection = {
    query: async query => {
      const options = typeof query === 'string' ? { sql: query } : query
      const asArray = options.rowsAsArray !== false
      if (/SHOW FULL TABLES/i.test(options.sql)) return [[['t0', 'BASE TABLE']], [{ name: 'Tables_in_biz' }, { name: 'Table_type' }]]
      if (/SHOW TABLE STATUS/i.test(options.sql)) return [asArray ? [statusArray] : [statusObject], statusFields]
      return [[]]
    },
    execute: async () => { throw new Error('SHOW 可用时统计不应回退字典') },
  }
  const result = await tableStats(connection, 'mysql', { schema: 'biz', tables: ['t0'] })
  assert.equal(result.items.length, 1, '数组行下也必须按字段名取到统计，而不是丢掉整行')
  assert.equal(result.items[0].name, 't0')
  assert.equal(result.items[0].dataBytes, 1024)
  assert.equal(result.items[0].updatedAt, '2026-01-02 00:00:00')
})

test('catalog aborts before issuing SQL when the signal is already cancelled', async () => {
  let queried = 0
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(catalog({ query: async () => { queried += 1; return [[]] } }, 'mysql', { kind: 'schemas' }, controller.signal), /取消/)
  assert.equal(queried, 0)
})

test('catalog normalizes driver-specific index and constraint rows', () => {
  assert.deepEqual(normalizeIndexes([
    { Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'tenant_id', Seq_in_index: 1, Index_type: 'BTREE' },
    { Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'id', Seq_in_index: 2, Index_type: 'BTREE' },
  ]), [{ name: 'PRIMARY', unique: true, type: 'PRIMARY', columns: ['tenant_id', 'id'] }])
  assert.deepEqual(normalizeConstraints([
    { constraint_name: 'PK_ORDERS', constraint_type: 'P', column_name: 'TENANT_ID', position: 1, status: 'ENABLED' },
    { constraint_name: 'PK_ORDERS', constraint_type: 'P', column_name: 'ID', position: 2, status: 'ENABLED' },
  ]), [{
    name: 'PK_ORDERS', type: 'primary', columns: ['TENANT_ID', 'ID'], status: 'ENABLED',
    referencedOwner: undefined, referencedConstraint: undefined, deleteRule: undefined, expression: undefined,
  }])
})

test('mysql SHOW FULL TABLES probe uses the metadata timeout and caches only explicit unsupported errors', async () => {
  const issued = []
  let probes = 0, dictionaries = 0
  const connection = {
    query: async query => {
      issued.push(query)
      if (/^SHOW FULL TABLES/i.test(query.sql)) {
        probes += 1
        throw Object.assign(new Error('SHOW FULL TABLES is not supported'), { code: 'ER_NOT_SUPPORTED_YET' })
      }
      throw new Error('unexpected query')
    },
    execute: async () => {
      dictionaries += 1
      return [[{ name: 't0', kind: 'BASE TABLE', comment: '' }]]
    },
  }
  await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' })
  await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', refresh: true })
  assert.equal(probes, 1, '明确不支持才缓存 false')
  assert.equal(dictionaries, 2)
  assert.deepEqual(issued[0], { sql: 'SHOW FULL TABLES FROM `biz`', timeout: DRIVER_TIMEOUTS.metadata })
})

test('mysql SHOW FULL TABLES transient failures propagate and are retried on the next read', async t => {
  const failures = [
    ['permission', Object.assign(new Error('SHOW command denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 })],
    ['disconnect', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['cancelled', Object.assign(new Error('cancelled'), { cancelled: true })],
    ['driver timeout', Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })],
    ['deadline timeout', Object.assign(new Error('metadata deadline exceeded'), { code: 'ETIMEDOUT' })],
    ['unknown failure', new Error('temporary transport failure')],
  ]
  for (const [name, failure] of failures) {
    await t.test(name, async () => {
      let probes = 0
      const connection = {
        query: async query => {
          if (/^SHOW FULL TABLES/i.test(query.sql)) {
            probes += 1
            if (probes === 1) throw failure
            return [[{ Tables_in_biz: 't0', Table_type: 'BASE TABLE' }]]
          }
          throw new Error('transient probe failures must not fall back to the dictionary')
        },
        execute: async () => { throw new Error('unexpected execute') },
      }
      await assert.rejects(catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' }), error => error === failure)
      const recovered = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' })
      assert.equal(recovered.items[0].name, 't0')
      assert.equal(probes, 2, '第一次失败后，第二次读取重新探测并成功，结果直接作为列表')
    })
  }
})

test('mysql SHOW FULL TABLES probe honours cancellation and leaves capability unprobed', async () => {
  const controller = new AbortController()
  let probes = 0
  const connection = {
    query: async () => {
      probes += 1
      controller.abort()
      return [[{ Tables_in_biz: 't0', Table_type: 'BASE TABLE' }]]
    },
  }
  await assert.rejects(catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' }, controller.signal), /取消/)
  const recovered = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz' })
  assert.equal(recovered.items[0].name, 't0')
  assert.equal(probes, 2, '取消后重试重新探测，结果直接作为列表')
})

test('mysql schema overview consumes the probe snapshot, while later schema reads and refresh stay fresh', async () => {
  let shows = 0
  const connection = { query: async query => {
    const sql = typeof query === 'string' ? query : query.sql
    if (/^SHOW FULL TABLES/i.test(sql)) return [[{ Tables_in_biz: `t${++shows}`, Table_type: 'BASE TABLE' }]]
    throw new Error(`unexpected SQL: ${sql}`)
  } }
  const first = await catalog(connection, 'mysql', { kind: 'schema', schema: 'biz' })
  assert.equal(shows, 1)
  assert.equal(first.summary.objects, 1)
  const second = await catalog(connection, 'mysql', { kind: 'schema', schema: 'biz' })
  assert.equal(shows, 2, '后续概览仍读取最新数据')
  assert.equal(second.summary.objects, 1)
  const refreshedSchema = await catalog(connection, 'mysql', { kind: 'schema', schema: 'biz', refresh: true })
  assert.equal(shows, 3, 'schema refresh 重新读取快照')
  assert.equal(refreshedSchema.summary.objects, 1)
  const refreshed = await catalog(connection, 'mysql', { kind: 'tables', schema: 'biz', refresh: true })
  assert.equal(shows, 4, 'tables refresh 重新读取快照')
  assert.equal(refreshed.items[0].name, 't4')
})

test('mysql schema overview falls back to the dictionary when SHOW FULL TABLES is unsupported', async () => {
  let probes = 0, dictionaries = 0
  const connection = {
    query: async () => { probes++; throw Object.assign(new Error('unsupported'), { errno: 1235 }) },
    execute: async () => { dictionaries++; return [[{ objects: 2, dataBytes: 3, indexBytes: 1 }]] },
  }
  const first = await catalog(connection, 'mysql', { kind: 'schema', schema: 'biz' })
  const second = await catalog(connection, 'mysql', { kind: 'schema', schema: 'biz' })
  assert.equal(probes, 1)
  assert.equal(dictionaries, 2)
  assert.deepEqual(first.summary, { objects: 2, dataBytes: 3, indexBytes: 1 })
  assert.deepEqual(second.summary, first.summary)
})
}

// ---- csv.test.mjs ----
{
test('parses CRLF rows, quoted commas, escaped quotes and embedded newlines', () => {
  const text = 'id,name,note\r\n1,"Ada, A.","said ""hi"""\r\n2,Bob,"line 1\nline 2"\r\n'
  const table = parseCsv(text)
  assert.equal(table.delimiter, ',')
  assert.deepEqual(table.header, ['id', 'name', 'note'])
  assert.deepEqual(table.rows, [
    ['1', 'Ada, A.', 'said "hi"'],
    ['2', 'Bob', 'line 1\nline 2'],
  ])
})

test('strips a UTF-8 BOM and ignores the trailing empty line', () => {
  const table = parseCsv('\uFEFFa,b\n1,2\n')
  assert.deepEqual(table.header, ['a', 'b'])
  assert.deepEqual(table.rows, [['1', '2']])
})

test('detects tab and semicolon delimiters from the header line', () => {
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t')
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';')
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',')
  assert.deepEqual(parseCsv('a;b\n1;2').rows, [['1', '2']])
})

test('keeps empty cells and uneven rows instead of padding them', () => {
  const table = parseCsv('a,b,c\n1,,3\n4,5\n')
  assert.deepEqual(table.rows, [['1', '', '3'], ['4', '5']])
})

test('rejects NUL bytes, an unclosed quote and an empty file with a clear error', () => {
  assert.throws(() => parseCsv('a,b\n1,\0'), /NUL|空字节/)
  assert.throws(() => parseCsv('a,b\n1,"unclosed'), /引号|未闭合/)
  const empty = parseCsv('')
  assert.deepEqual(empty.header, [])
  assert.deepEqual(empty.rows, [])
})

test('enforces the row and byte ceilings', () => {
  const rows = Array.from({ length: CSV_MAX_ROWS + 1 }, (_, index) => `${index},x`).join('\n')
  assert.throws(() => parseCsv(`id,name\n${rows}`), /5000|上限/)
  assert.throws(() => parseCsv('a\n' + 'x'.repeat(CSV_MAX_BYTES + 1)), /5 MiB|上限/)
})
}

// ---- ddl.test.mjs ----
{
const executionMetadata = { columns: [{ name: 'id' }], indexes: {}, constraints: {} }
const revision = createHash('sha256').update(JSON.stringify(executionMetadata)).digest('hex')
const executionSteps = Array.from({ length: 3 }, (_, i) => ({ kind: 'comment', table: 'example', afterTable: 'example', sql: `step ${i}`, state: 'not-run' }))
const executionBase = { steps: executionSteps, revision, read: async () => executionMetadata, dependencies: async () => {}, peek: async () => [] }

const planMetadata = { columns: [{ name: 'id' }, { name: 'note' }] }

test('DDL preserves committed steps and stops after database rejection without retry', async () => {
  const calls = [], receipts = []
  const result = await runDdlSteps({ ...executionBase, progress: value => receipts.push(structuredClone(value)), execute: async sql => { calls.push(sql); if (sql === 'step 1') throw Object.assign(new Error('constraint violation'), { code: 'ORA-02293' }) } })
  assert.deepEqual(calls, ['step 0', 'step 1'])
  assert.deepEqual(result.steps.map(s => s.state), ['success', 'failed', 'not-run'])
  assert.equal(result.status, 'partial')
  assert.equal(receipts[0].steps[0].state, 'unknown', 'Emit uncertainty before sending SQL')
  assert.equal(executionSteps[0].state, 'not-run', 'Execution cannot mutate approval plan')
})

test('DDL committed command with failed reconciliation stays unknown even if later dictionary read succeeds', async () => {
  let reads = 0, executions = 0
  const result = await runDdlSteps({ ...executionBase, execute: async () => { executions++ }, read: async () => { if (++reads === 1) throw Object.assign(new Error('dictionary failure'), { code: 'ER_TABLEACCESS_DENIED_ERROR' }); return executionMetadata } })
  assert.equal(executions, 1)
  assert.deepEqual(result.steps.map(s => s.state), ['unknown', 'not-run', 'not-run'])
  assert.equal(result.status, 'unknown')
})

test('DDL disconnect and nonempty truncate reconciliation stop with unknown status', async () => {
  const disconnected = await runDdlSteps({ ...executionBase, execute: async () => { throw Object.assign(new Error('connection lost'), { code: 'ECONNRESET' }) } })
  assert.equal(disconnected.steps[0].state, 'unknown')
  const truncated = await runDdlSteps({ ...executionBase, steps: [{ ...executionSteps[0], kind: 'truncateTable' }, executionSteps[1]], execute: async () => {}, peek: async () => [[1]] })
  assert.deepEqual(truncated.steps.map(s => s.state), ['unknown', 'not-run'])
})

test('DDL refuses subsequent statement when external structure changes between steps', async () => {
  let reads = 0, executions = 0
  const result = await runDdlSteps({ ...executionBase, execute: async () => { executions++ }, read: async () => ++reads > 1 ? { ...executionMetadata, columns: [...executionMetadata.columns, { name: 'external' }] } : executionMetadata })
  assert.equal(executions, 1)
  assert.deepEqual(result.steps.map(s => s.state), ['success', 'failed', 'not-run'])
})

test('DDL serial plan follows table renames and marks data-loss operations', () => {
  const plan = createDdlPlan('mysql', 'business', 'records', [{ kind: 'renameTable', name: 'renamed' }, { kind: 'addColumn', column: { name: 'amount', type: 'DECIMAL(20,4)', nullable: true } }, { kind: 'dropColumn', name: 'note' }], planMetadata)
  assert.ok(plan.steps[1].sql.includes('`business`.`renamed`')); assert.equal(plan.destructive, true); assert.equal(plan.steps.length, 3)
})

test('DDL rejects arbitrary statements in types, checks, sort-like identifiers and step overflow', () => {
  for (const ops of [[{ kind: 'addColumn', column: { name: 'x', type: 'INT); DROP DATABASE business;--' } }], [{ kind: 'dropDatabase' }], Array.from({ length: 21 }, () => ({ kind: 'comment', comment: 'x' })), [{ kind: 'addConstraint', name: 'x', type: 'check', check: { column: 'id', operator: 'gt', value: '0 OR 1=1' } }]]) assert.throws(() => createDdlPlan('mysql', 'business', 'records', ops, planMetadata))
})

test('destructive DDL never adds CASCADE or PURGE; literal text stays quoted for both MySQL modes', () => {
  for (const dialect of ['mysql', 'oracle']) { const plan = createDdlPlan(dialect, 'business', 'records', [{ kind: 'truncateTable' }, { kind: 'dropTable' }], planMetadata); assert.ok(!/CASCADE|PURGE/.test(plan.steps.map(s => s.sql).join(' '))); assert.equal(plan.destructive, true) }
  for (const mode of ['', 'NO_BACKSLASH_ESCAPES']) assert.ok(createDdlPlan('mysql', 'business', 'records', [{ kind: 'comment', comment: "hello\\'world" }], planMetadata, mode).steps[0].sql.endsWith("world'"))
})

test('DDL refuses index and constraint changes when Oracle dictionary sections are partial', () => {
  const partialIndexes = { ...planMetadata, indexes: { status: 'partial', truncated: true, values: [] } }
  const partialConstraints = { ...planMetadata, constraints: { status: 'partial', truncated: true, values: [] } }
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addIndex', name: 'IX_NEW', columns: ['id'] }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropIndex', name: 'IX_OLD' }], partialIndexes), /索引.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'addConstraint', name: 'CK_NEW', type: 'check', check: { column: 'id', operator: 'gt', value: '0' } }], partialConstraints), /约束.*不完整/)
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{ kind: 'dropConstraint', name: 'CK_OLD' }], partialConstraints), /约束.*不完整/)
})

test('column alteration statements come from dialect hooks and keep the existing text', () => {
  const modify = (dialect, type) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'modifyColumn', column: { name: 'note', type, nullable: true } }], planMetadata).steps[0].sql
  assert.equal(modify('mysql', 'TEXT'), 'ALTER TABLE `business`.`records` MODIFY COLUMN `note` TEXT NULL')
  assert.equal(modify('oracle', 'VARCHAR2(10)'), 'ALTER TABLE "business"."records" MODIFY ("note" VARCHAR2(10) NULL)')

  const comment = (dialect, text) => createDdlPlan(dialect, 'business', 'records', [{ kind: 'columnComment', name: 'note', comment: text }], planMetadata).steps[0].sql
  assert.equal(comment('oracle', '说明'), `COMMENT ON COLUMN "business"."records"."note" IS '说明'`)
  // MySQL 的字段注释只能内联在列定义里，独立语句必须明确拒绝。
  assert.throws(() => comment('mysql', '说明'), /不支持独立的字段注释语句/)
})

test('MySQL modifyColumn preserves existing default, auto increment and collation while applying edited fields', () => {
  const metadata = {
    columns: [
      { name: 'note', type: 'VARCHAR(64)', nullable: true, defaultValue: 'abc', extra: '', collation: 'utf8mb4_bin' },
      { name: 'id', type: 'BIGINT', nullable: false, extra: 'auto_increment' },
      { name: 'created_at', type: 'TIMESTAMP', nullable: false, defaultValue: 'CURRENT_TIMESTAMP', extra: 'DEFAULT_GENERATED' },
    ],
  }
  const note = createDdlPlan('mysql', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'VARCHAR(128)', nullable: false, comment: '说明' },
  }], metadata).steps[0].sql
  assert.equal(note, "ALTER TABLE `business`.`records` MODIFY COLUMN `note` VARCHAR(128) COLLATE utf8mb4_bin DEFAULT 'abc' NOT NULL COMMENT '说明'")

  const id = createDdlPlan('mysql', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'id', type: 'BIGINT', nullable: false },
  }], metadata).steps[0].sql
  assert.match(id, /`id` BIGINT AUTO_INCREMENT NOT NULL$/)

  const createdAt = createDdlPlan('mysql', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'created_at', type: 'TIMESTAMP', nullable: false },
  }], metadata).steps[0].sql
  assert.match(createdAt, /`created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL$/)
})

test('MySQL modifyColumn rejects generated columns, extra attributes and unsupported default expressions', () => {
  const modify = (column, type = 'TEXT') => createDdlPlan('mysql', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type, nullable: true },
  }], { columns: [column] })
  assert.throws(() => modify({ name: 'note', type: 'VARCHAR(64)', nullable: true, generated: true }), /生成列/)
  assert.throws(() => modify({ name: 'note', type: 'VARCHAR(64)', nullable: true, extra: 'INVISIBLE' }), /额外属性/)
  assert.throws(() => modify({ name: 'note', type: 'VARCHAR(64)', nullable: true, defaultValue: '(rand())', extra: 'DEFAULT_GENERATED' }), /默认值表达式/)
  assert.throws(() => modify({ name: 'note', type: 'VARCHAR(64)', nullable: true, collation: 'utf8mb4_bin; DROP TABLE x' }), /排序规则/)
})

test('non-MySQL modifyColumn rejects generated columns without re-emitting preserved attributes', () => {
  const generatedPostgres = { columns: [{ name: 'note', type: 'text', nullable: true, generated: 's' }] }
  assert.throws(() => createDdlPlan('postgresql', 'app', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'varchar(20)', nullable: true },
  }], generatedPostgres), /生成列/)
  const generatedOracle = { columns: [{ name: 'NOTE', type: 'VARCHAR2(20)', nullable: true, virtualColumn: 'YES' }] }
  assert.throws(() => createDdlPlan('oracle', 'APP', 'RECORDS', [{
    kind: 'modifyColumn', column: { name: 'NOTE', type: 'VARCHAR2(20)', nullable: true },
  }], generatedOracle), /生成列/)
  const generatedSqlServer = { columns: [{ name: 'note', type: 'NVARCHAR(20)', nullable: true, generated: 1 }] }
  assert.throws(() => createDdlPlan('sqlserver', 'dbo', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'NVARCHAR(20)', nullable: true },
  }], generatedSqlServer), /生成列/)

  const postgres = createDdlPlan('postgresql', 'app', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'varchar(20)', nullable: true },
  }], { columns: [{ name: 'note', type: 'text', nullable: true, defaultValue: 'now()', identity: '' }] }).steps[0].sql
  assert.equal(postgres, 'ALTER TABLE "app"."records" ALTER COLUMN "note" TYPE varchar(20), ALTER COLUMN "note" DROP NOT NULL')
  assert.ok(!/DEFAULT/.test(postgres))

  const oracle = createDdlPlan('oracle', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'VARCHAR2(10)', nullable: true },
  }], { columns: [{ name: 'note', type: 'VARCHAR2(20)', nullable: true, defaultValue: 'SYSDATE', extra: 'YES' }] }).steps[0].sql
  assert.equal(oracle, 'ALTER TABLE "business"."records" MODIFY ("note" VARCHAR2(10) NULL)')

  const sqlserver = createDdlPlan('sqlserver', 'business', 'records', [{
    kind: 'modifyColumn', column: { name: 'note', type: 'NVARCHAR(20)', nullable: true },
  }], { columns: [{ name: 'note', type: 'NVARCHAR(10)', nullable: true, defaultValue: 'GETDATE()', identity: true }] }).steps[0].sql
  assert.equal(sqlserver, 'ALTER TABLE [business].[records] ALTER COLUMN [note] NVARCHAR(20) NULL')
})
}

// ---- dml-insert-rows.test.mjs ----
{
const metadata = (overrides = {}) => ({
  columns: [
    { name: 'id', type: 'bigint', key: 'PRI', nullable: 'NO' },
    { name: 'name', type: 'varchar(100)', nullable: 'YES' },
    { name: 'note', type: 'text', nullable: 'YES' },
  ],
  indexes: { status: 'actual', values: [] },
  constraints: { status: 'actual', values: [] },
  ...overrides,
})

test('plans one multi-row INSERT on MySQL with a flat parameter list', () => {
  const plan = createDmlPlan('mysql', 'app', 'user', {
    kind: 'insert',
    rows: [
      { id: '1', name: 'Ada', note: null },
      { id: '2', name: 'Bob', note: 'x' },
    ],
  }, metadata())
  assert.equal(plan.sql, 'INSERT INTO `app`.`user` (`id`, `name`, `note`) VALUES (?, ?, ?), (?, ?, ?)')
  assert.deepEqual(plan.params, ['1', 'Ada', null, '2', 'Bob', 'x'])
  assert.equal(plan.expectedRows, 2)
  assert.equal(plan.operation, 'insert')
})

test('uses numbered placeholders on PostgreSQL and quoted identifiers on SQLite', () => {
  const postgres = createDmlPlan('postgresql', 'public', 'notes', {
    kind: 'insert',
    rows: [{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }],
  }, metadata())
  assert.equal(postgres.sql, 'INSERT INTO "public"."notes" ("id", "name") VALUES ($1, $2), ($3, $4)')
  assert.deepEqual(postgres.params, ['1', 'Ada', '2', 'Bob'])

  const sqlite = createDmlPlan('sqlite', 'main', 'notes', {
    kind: 'insert',
    rows: [{ id: '1', name: 'Ada' }, { id: '2', name: 'Bob' }],
  }, metadata())
  assert.equal(sqlite.sql, 'INSERT INTO "main"."notes" ("id", "name") VALUES (?, ?), (?, ?)')
})

test('rejects mismatched row shapes, zero rows, unknown columns and more than 100 rows', () => {
  const base = { kind: 'insert', rows: [{ id: '1', name: 'Ada' }] }
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [{ id: '1' }, { id: '2', name: 'Bob' }] }, metadata()), /字段集合/)
  // 同键数但键集合不同也必须拒绝，不能让缺的键静默变成 NULL。
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', {
    kind: 'insert', rows: [{ id: '1', name: 'Ada' }, { id: '2', note: 'x' }],
  }, metadata()), /字段集合/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [] }, metadata()), /1–100|至少/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: [{ missing: '1' }] }, metadata()), /不存在/)
  const many = Array.from({ length: 101 }, (_, index) => ({ id: String(index) }))
  assert.throws(() => createDmlPlan('mysql', 'app', 'user', { kind: 'insert', rows: many }, metadata()), /1–100|100/)
})

test('enforces the 256 KiB batch budget but keeps the single-row 16 KiB limit', () => {
  const wide = metadata({
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI', nullable: 'NO' },
      ...Array.from({ length: 4 }, (_, index) => ({ name: `payload_${index}`, type: 'longtext', nullable: 'YES' })),
    ],
  })
  const values = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`payload_${index}`, 'x'.repeat(8000)]))
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: String(index), ...values }))
  assert.throws(() => createDmlPlan('mysql', 'app', 'bulk', { kind: 'insert', rows }, wide), /256 KiB|16 KiB|超过/)

  // 单行仍按 16 KiB：两个 9000 字符的值合计已越过旧上限。
  assert.throws(() => createDmlPlan('mysql', 'app', 'bulk', {
    kind: 'insert', values: { id: '1', payload_0: 'x'.repeat(9000), payload_1: 'y'.repeat(9000) },
  }, wide), /16 KiB|256 KiB|超过/)
})

test('keeps the existing single-row INSERT shape and plans Oracle INSERT ALL batches with OB fallback', () => {
  const single = createDmlPlan('mysql', 'app', 'user', { kind: 'insert', values: { id: '1', name: 'Ada' } }, metadata())
  assert.equal(single.sql, 'INSERT INTO `app`.`user` (`id`, `name`) VALUES (?, ?)')
  assert.equal(single.expectedRows, 1)

  const oracleMetadata = metadata({ columns: [{ name: 'ID', type: 'NUMBER', key: 'PRI', nullable: 'NO' }] })
  const oracle = createDmlPlan('oracle', 'APP', 'USER', { kind: 'insert', rows: [{ ID: '1' }, { ID: '2' }] }, oracleMetadata)
  assert.equal(oracle.sql, 'INSERT ALL\n  INTO "APP"."USER" ("ID") VALUES (TO_NUMBER(:1))\n  INTO "APP"."USER" ("ID") VALUES (TO_NUMBER(:2))\nSELECT 1 FROM DUAL')
  assert.deepEqual(oracle.params, ['1', '2'])
  assert.equal(oracle.expectedRows, 2)
  assert.equal(oracle.batchFallback, undefined)

  const ob = createDmlPlan('oceanbase-oracle', 'APP', 'USER', { kind: 'insert', rows: [{ ID: '1' }, { ID: '2' }] }, oracleMetadata)
  assert.equal(ob.sql, 'INSERT ALL\n  INTO "APP"."USER" ("ID") VALUES (?)\n  INTO "APP"."USER" ("ID") VALUES (?)\nSELECT 1 FROM DUAL')
  assert.deepEqual(ob.params, ['1', '2'])
  assert.deepEqual(ob.batchFallback, { singleRowSql: 'INSERT INTO "APP"."USER" ("ID") VALUES (?)', rowWidth: 1 })
})

test('OceanBase Oracle falls back to row-by-row INSERTs when INSERT ALL is rejected', async () => {
  const { executeDml } = await import('../../../../src/host/data-sources/oceanbase-oracle/maintenance.mjs')
  const oracleMetadata = metadata({ columns: [{ name: 'ID', type: 'NUMBER', key: 'PRI', nullable: 'NO' }] })
  const plan = createDmlPlan('oceanbase-oracle', 'APP', 'USER', { kind: 'insert', rows: [{ ID: '1' }, { ID: '2' }] }, oracleMetadata)
  const calls = []
  const db = { execute: async (sql, params) => {
    calls.push([sql, params])
    if (calls.length === 1) throw new Error('INSERT ALL unsupported')
    return { rowsAffected: 1 }
  } }
  assert.equal(await executeDml(db, plan), 2)
  assert.equal(calls[0][0], plan.sql)
  assert.deepEqual(calls.slice(1), [
    ['INSERT INTO "APP"."USER" ("ID") VALUES (?)', ['1']],
    ['INSERT INTO "APP"."USER" ("ID") VALUES (?)', ['2']],
  ])
  const failingDb = { execute: async (sql, params) => {
    if (sql.includes('INSERT ALL')) throw new Error('INSERT ALL unsupported')
    if (params[0] === '2') throw Object.assign(new Error('dup'), { code: 'OB_JDBC', sqlState: '23000', vendorCode: 1 })
    return { rowsAffected: 1 }
  } }
  await assert.rejects(() => executeDml(failingDb, plan), error => error.message === 'dup' && error.effect === 'none')
})

test('rejects a SQL Server batch that would exceed the 2100-parameter ceiling', () => {
  const columns = [
    { name: 'id', type: 'int', key: 'PRI', nullable: 'NO' },
    ...Array.from({ length: 25 }, (_, index) => ({ name: `c${index}`, type: 'varchar(10)', nullable: 'YES' })),
  ]
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: String(index), ...Object.fromEntries(columns.slice(1).map(column => [column.name, 'x'])),
  }))
  assert.throws(() => createDmlPlan('sqlserver', 'dbo', 'wide', { kind: 'insert', rows }, metadata({ columns })), /绑定参数超过 2000/)
})

test('merges consecutive same-shape batch inserts on MySQL while keeping operation count', () => {
  const plan = createDmlPlan('mysql', 'app', 'user', {
    kind: 'batch',
    operations: [
      { kind: 'insert', values: { id: '1', name: 'Ada' } },
      { kind: 'insert', values: { name: 'Bob', id: '2' } },
      { kind: 'update', original: { id: '3', name: 'C' }, values: { name: 'D' } },
      { kind: 'insert', values: { id: '4', name: 'E' } },
      { kind: 'insert', values: { id: '5', note: 'x' } },
      { kind: 'insert', values: { id: '6', note: 'y' } },
    ],
  }, metadata())
  assert.equal(plan.statements.length, 4)
  assert.equal(plan.operationCount, 6)
  assert.equal(plan.expectedRows, 6)
  assert.equal(plan.statements[0].sql, 'INSERT INTO `app`.`user` (`id`, `name`) VALUES (?, ?), (?, ?)')
  assert.deepEqual(plan.statements[0].params, ['1', 'Ada', '2', 'Bob'])
  assert.equal(plan.statements[0].expectedRows, 2)
  assert.equal(plan.statements[3].sql, 'INSERT INTO `app`.`user` (`id`, `note`) VALUES (?, ?), (?, ?)')
  assert.deepEqual(plan.statements[3].params, ['5', 'x', '6', 'y'])
  assert.equal(plan.statements[3].expectedRows, 2)
})

test('keeps batch inserts row-by-row on dialects with statement-level triggers', () => {
  for (const dialect of ['postgresql', 'sqlserver', 'oracle']) {
    const columns = [
      { name: 'ID', type: dialect === 'oracle' ? 'NUMBER' : 'int', key: 'PRI', nullable: 'NO' },
      { name: 'NAME', type: dialect === 'oracle' ? 'VARCHAR2(100)' : 'varchar(100)', nullable: 'YES' },
    ]
    const plan = createDmlPlan(dialect, dialect === 'oracle' ? 'APP' : 'app', 'USER', {
      kind: 'batch',
      operations: [
        { kind: 'insert', values: { ID: '1', NAME: 'Ada' } },
        { kind: 'insert', values: { ID: '2', NAME: 'Bob' } },
      ],
    }, metadata({ columns }))
    assert.equal(plan.statements.length, 2)
    assert.equal(plan.operationCount, 2)
    assert.equal(plan.expectedRows, 2)
  }
})
}
