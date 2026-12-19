import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, normalizeConstraints, normalizeIndexes, tableStats } from '../../../../src/host/catalog.mjs'
import { DRIVER_TIMEOUTS } from '../../../../src/host/request-timeouts.mjs'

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
