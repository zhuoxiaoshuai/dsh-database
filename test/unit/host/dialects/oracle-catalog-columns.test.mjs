import test from 'node:test'
import assert from 'node:assert/strict'
import { read, statement } from '../../../../src/host/data-sources/oracle/catalog.mjs'
import { oracleType } from '../../../../src/shared/oracle-types.mjs'
import { SchemaCache } from '../../../../src/client/schema/schema-cache.ts'

const columnRows = [
  { NAME: 'ID', TYPE: 'NUMBER', NULLABLE: 'N', EXTRA: 'NO', PRECISION: 10, SCALE: 0, LENGTH: null, BYTELENGTH: 22, CHARUSED: null, CHARACTERSET: null, TYPEOWNER: null },
  { NAME: 'TOTAL', TYPE: 'NUMBER', NULLABLE: 'Y', EXTRA: 'NO', PRECISION: 10, SCALE: 0, LENGTH: null, BYTELENGTH: 22, CHARUSED: null, CHARACTERSET: null, TYPEOWNER: null },
]

test('should not reference VIRTUAL_COLUMN on ALL_TAB_COLUMNS when building the column statement', () => {
  const request = statement({ kind: 'columns', schema: 'APP', table: 'ORDERS' })
  assert.match(request.sql, /FROM all_tab_columns c/i)
  assert.doesNotMatch(request.sql, /virtual_column/i)
})

test('should return table columns when the dictionary lacks VIRTUAL_COLUMN and stop probing', async () => {
  let virtualProbes = 0
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) {
        virtualProbes++
        throw Object.assign(new Error('ORA-00904: "VIRTUAL_COLUMN": invalid identifier'), { code: 'ORA-00904' })
      }
      return { rows: [] }
    },
  }
  const first = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.deepEqual(first.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(first.columns[0].virtualColumn, undefined)
  const second = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.deepEqual(second.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(virtualProbes, 1, '能力探测失败后应按连接缓存，不再重复打库')
})

test('should flag virtual columns when ALL_TAB_COLS exposes VIRTUAL_COLUMN', async () => {
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [{ COLUMN_NAME: 'ID', VIRTUAL_COLUMN: 'NO' }, { COLUMN_NAME: 'TOTAL', VIRTUAL_COLUMN: 'YES' }] }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  const virtual = result.columns.find(column => column.name === 'TOTAL')
  assert.equal(virtual.virtualColumn, 'YES')
  assert.equal(oracleType(virtual).writable, false, '虚拟列不可写')
  assert.equal(oracleType(result.columns.find(column => column.name === 'ID')).writable, true)
})

test('should load the query page table structure through SchemaCache when VIRTUAL_COLUMN is unavailable', async () => {
  let columnQueries = 0
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) { columnQueries++; return { rows: columnRows } }
      if (/FROM all_tab_cols/i.test(sql)) throw Object.assign(new Error('ORA-00904: "VIRTUAL_COLUMN": invalid identifier'), { code: 'ORA-00904' })
      return { rows: [] }
    },
  }
  const connection = { id: 'oracle-pane', generation: 'g', dialect: 'oracle', live: true }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [], collectedAt: '', source: 'fixture' }
    : read(db, input), { emitCoalesceMs: 0 })
  try {
    const detail = await cache.loadTable(connection, 'APP', 'ORDERS')
    assert.deepEqual(detail.columns.map(column => column.name), ['ID', 'TOTAL'])
    assert.equal(columnQueries, 1, '查看表结构只执行一次主列查询')
  } finally { cache.cancelPending() }
})

test('should fetch the whole 501-row dictionary window in one round trip', async () => {
  const options = []
  const db = {
    callTimeout: 5000,
    execute: async (_sql, _params, runOptions) => { options.push(runOptions); return { rows: [] } },
  }
  await read(db, { kind: 'columns', schema: 'APP', table: 'ORDERS' })
  assert.equal(options[0]?.maxRows, 501)
  // 高延迟链路上按驱动默认 100 行分多次往返会成倍放大 RTT；一次取满可显著缩短元数据耗时。
  assert.equal(options[0]?.prefetchRows, 501)
  assert.equal(options[0]?.fetchArraySize, 501)
})

test('should query only the index dictionary for the indexes kind', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      executed.push(sql)
      return { rows: sql.includes('FROM all_indexes') ? [{ INDEX_NAME: 'IX_ORDERS', UNIQUENESS: 'UNIQUE', INDEX_TYPE: 'NORMAL', COLUMN_NAME: 'ID', COLUMN_POSITION: 1 }] : [] }
    },
  }
  const request = statement({ kind: 'indexes', schema: 'APP', table: 'ORDERS' })
  assert.match(request.sql, /FROM all_indexes i/i)
  assert.doesNotMatch(request.sql, /all_tab_columns/i)
  const result = await read(db, { kind: 'indexes', schema: 'APP', table: 'ORDERS' })
  assert.equal(executed.length, 1)
  assert.match(executed[0], /FROM all_indexes/i)
  assert.equal(result.indexes.status, 'actual')
})

function oracleKeyRows(kind, count) {
  return Array.from({ length: count }, (_, index) => kind === 'indexes'
    ? { INDEX_NAME: `IX_${index}`, UNIQUENESS: 'NONUNIQUE', INDEX_TYPE: 'NORMAL', COLUMN_NAME: 'ID', COLUMN_POSITION: 1 }
    : { CONSTRAINT_NAME: `CK_${index}`, CONSTRAINT_TYPE: 'C', STATUS: 'ENABLED', COLUMN_NAME: 'ID', POSITION: 1 })
}

function oracleKeysConnection(indexes, constraints) {
  return {
    callTimeout: 5000,
    async execute(sql) {
      if (/FROM all_indexes/i.test(sql)) return { rows: indexes }
      if (/FROM all_constraints/i.test(sql)) return { rows: constraints }
      if (/FROM all_tab_columns/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      throw new Error(`unexpected Oracle catalog query: ${sql}`)
    },
  }
}

test('Oracle index sections mark the 501-row probe boundary as partial and keep normalized values', async () => {
  for (const count of [500, 501, 502]) {
    const result = await read(oracleKeysConnection(oracleKeyRows('indexes', count), []), { kind: 'indexes', schema: 'APP', table: 'ORDERS' })
    assert.equal(result.indexes.status, count >= 501 ? 'partial' : 'actual')
    assert.equal(result.indexes.truncated, count >= 501)
    assert.equal(result.indexes.values.length, count)
    assert.equal(result.indexes.values[0].name, 'IX_0')
    if (count >= 501) assert.match(result.indexes.reason, /上限|不完整/)
  }
})

test('Oracle table key sections mark truncated indexes and constraints without conflating column truncation', async () => {
  for (const count of [500, 501, 502]) {
    const result = await read(oracleKeysConnection(oracleKeyRows('indexes', count), oracleKeyRows('constraints', count)), {
      kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'keys',
    })
    for (const section of [result.indexes, result.constraints]) {
      assert.equal(section.status, count >= 501 ? 'partial' : 'actual')
      assert.equal(section.truncated, count >= 501)
      assert.equal(section.values.length, count)
    }
    assert.equal(result.constraints.values[0].name, 'CK_0')
    assert.notEqual(result.truncated, true, '索引/约束截断不篡改列结果自己的截断标记')
  }
})

test('Oracle catalog tool consumers surface partial key metadata instead of claiming completeness', async () => {
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const result = await read(oracleKeysConnection(oracleKeyRows('indexes', 501), []), { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'keys' })
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  const outcome = await tool.read(async input => input.kind === 'table' ? result : { indexes: result.indexes, collectedAt: result.collectedAt, source: result.source }, () => {})
  assert.equal(outcome.value.indexes.status, 'partial')
  assert.match(outcome.conclusion, /不完整|上限/)
})

test('should default a table detail read to keys without querying DBMS_METADATA', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    async execute(sql) {
      executed.push(sql)
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      if (/FROM all_indexes/i.test(sql)) return { rows: oracleKeyRows('indexes', 1) }
      if (/FROM all_constraints/i.test(sql)) return { rows: oracleKeyRows('constraints', 1) }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.equal(executed.some(sql => /DBMS_METADATA/i.test(sql)), false, '默认表详情不应执行 DDL 查询')
  assert.deepEqual(result.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(result.indexes.status, 'actual')
  assert.equal(result.constraints.status, 'actual')
  assert.equal(result.definition, undefined)
  assert.equal(result.storage, undefined)
})

test('should still return the table definition when detailScope is explicitly full', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    async execute(sql) {
      executed.push(sql)
      if (/DBMS_METADATA/i.test(sql)) return { rows: [[{ length: 12, getData: async () => 'CREATE TABLE', close: async () => {} }]] }
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      if (/FROM all_indexes/i.test(sql)) return { rows: oracleKeyRows('indexes', 1) }
      if (/FROM all_constraints/i.test(sql)) return { rows: oracleKeyRows('constraints', 1) }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'full' })
  assert.equal(executed.some(sql => /DBMS_METADATA/i.test(sql)), true, '显式 full 仍应取建表语句')
  assert.equal(result.definition.status, 'actual')
  assert.equal(result.definition.values[0].ddl, 'CREATE TABLE')
})

test('should forward full detail when the catalog tool is called with brief=false', async () => {
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS', brief: false })
  assert.equal(tool.input.detailScope, 'full')
  const briefTool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.equal(briefTool.input.detailScope, undefined, '默认 brief 不应触发重查询')
})

test('should forward full detail when the catalog tool is called with detailScope=full', async () => {
  // AI 要完整结构最自然的写法是 detailScope:'full'。旧实现把它排除成 undefined 后落到 brief 默认值，
  // 静默返回精简列（丢 precision/scale/length/storage/definition），AI 拿到不完整数据却不自知。
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'full' })
  assert.equal(tool.input.detailScope, 'full')
})
