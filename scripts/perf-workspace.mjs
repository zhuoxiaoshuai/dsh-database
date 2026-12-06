/**
 * 只读基准：量化 workspace 快照投影的算法成本。
 * 不启动 worker、不连数据库，只构造 20 连接 × 2000 条执行记录，
 * 对比“全量扫描 + 逐连接 find”和“按连接索引后 find”。
 *
 * 用法：node --experimental-strip-types scripts/perf-workspace.mjs
 * 输出 p50/p95 毫秒与每轮扫描次数；用于 P1 前后对比，不进入产品包。
 */
import { performance } from 'node:perf_hooks'
import { lastRunFromExecutions } from '../src/host/connection-service.ts'
import { publicConnection } from '../src/host/saved-connections.ts'

const CONNECTIONS = 20
const RECORDS_PER_CONNECTION = 100
const ITERATIONS = 30
const DOCUMENT_BYTES = 64 * 1024

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]
}

function buildFixture() {
  const rows = new Map()
  const records = []
  const results = new Map()
  for (let c = 0; c < CONNECTIONS; c++) {
    const id = `conn-${c}`
    const text = `select ${'x'.repeat(64)} from t_${c}`
    rows.set(id, {
      id,
      settings: { dialect: 'mysql', name: id, environment: 'prod', host: '127.0.0.1', port: 3306, username: 'u', database: `db_${c}` },
      desiredState: 'online',
    })
    for (let r = 0; r < RECORDS_PER_CONNECTION; r++) {
      const executionId = `${id}-${r}`
      // 目标记录放在该连接的最后一条，逼出最坏扫描路径。
      const isTarget = r === RECORDS_PER_CONNECTION - 1
      records.push({
        executionId,
        connectionId: id,
        generation: 'g',
        queryRevision: 1,
        documentText: isTarget ? text : `${text} -- ${r}`,
        schema: `db_${c}`,
        type: 'query',
        initiator: 'user',
        updatedAt: new Date(2026, 0, 1, 0, 0, r).toISOString(),
        message: '',
      })
      results.set(executionId, { columns: [{ name: 'a', type: 'varchar', nullable: true, comment: '' }], rows: [['1']], truncated: false, elapsedMs: 1 })
    }
  }
  return { rows, records, results }
}

function projectionOnce(rows, records, results) {
  // 模拟 ExecutionStore.all()：排序 + 每条投影克隆，这是每次 snapshot 的固定成本。
  const all = [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(row => ({ ...row }))
  for (const row of rows.values()) {
    const text = `select ${'x'.repeat(64)} from t_${row.id.slice(5)}`
    lastRunFromExecutions(all, {
      connectionId: row.id,
      generation: 'g',
      revision: 1,
      text,
      schema: `db_${row.id.slice(5)}`,
      controller: 'user',
    }, executionId => results.get(executionId))
    publicConnection(row, { live: true, health: 'ready', generation: 'g' }, {
      aiDocument: { sourceId: 'mysql', text: 'q'.repeat(DOCUMENT_BYTES), revision: 1, controller: 'user', context: { schema: '' } },
    })
  }
}

function indexedOnce(rows, records, results) {
  // 模拟 recordsByConnection()：一次遍历建索引，之后每连接只扫自己的记录。
  const byConnection = new Map()
  for (const record of records) {
    const list = byConnection.get(record.connectionId)
    if (list) list.push(record)
    else byConnection.set(record.connectionId, [record])
  }
  for (const row of rows.values()) {
    const text = `select ${'x'.repeat(64)} from t_${row.id.slice(5)}`
    lastRunFromExecutions(byConnection.get(row.id) || [], {
      connectionId: row.id,
      generation: 'g',
      revision: 1,
      text,
      schema: `db_${row.id.slice(5)}`,
      controller: 'user',
    }, executionId => results.get(executionId))
    publicConnection(row, { live: true, health: 'ready', generation: 'g' }, {
      aiDocument: { sourceId: 'mysql', text: 'q'.repeat(DOCUMENT_BYTES), revision: 1, controller: 'user', context: { schema: '' } },
    })
  }
}

function measure(label, run) {
  const samples = []
  let scans = 0
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now()
    run()
    samples.push(performance.now() - start)
    scans += CONNECTIONS
  }
  const perRoundScans = (scans / ITERATIONS) * 1
  console.log(`${label}: p50=${percentile(samples, 0.5).toFixed(2)}ms p95=${percentile(samples, 0.95).toFixed(2)}ms ` +
    `records=${CONNECTIONS * RECORDS_PER_CONNECTION} perRoundFind=${perRoundScans}`)
}

const { rows, records, results } = buildFixture()

// 预热，避免 JIT 抖动进入第一轮样本。
projectionOnce(rows, records, results)
indexedOnce(rows, records, results)

measure('legacy  all() + per-connection find', () => projectionOnce(rows, records, results))
measure('indexed per-connection find', () => indexedOnce(rows, records, results))
