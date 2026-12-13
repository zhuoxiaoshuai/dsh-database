import { appendFileSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'

const marker = new URL(import.meta.url).searchParams.get('marker')
const heartbeat = marker ? setInterval(() => appendFileSync(marker, 'alive\n'), 10) : undefined
heartbeat?.unref()

// AI 基线用：环境变量 `DSH_DB_WORKER_DISPATCH_LOG` 指向文件时，把「驱动实际收到的每一条请求」
// 追加落盘，与 Host 侧派发计数分开记账。不设该变量时行为完全不变。
// 注：Worker 的 import.meta.url 会丢掉查询串（Node 24 实测），所以不能用 ?dispatch= 传参。
const dispatchLog = process.env.DSH_DB_WORKER_DISPATCH_LOG
function logDispatch(message) {
  if (!dispatchLog) return
  try {
    appendFileSync(dispatchLog, `${JSON.stringify({
      action: message.action ?? null,
      requestId: message.requestId ?? null,
      kind: message.input?.kind ?? null,
      sql: message.input?.sql ?? null,
      database: message.input?.database ?? null,
      cancel: message.cancel === true,
    })}\n`)
  } catch { /* 打点失败不得影响夹具本身 */ }
}

const inflight = new Map()
const inserted = new Set(['1'])
let catalogBusy = false

function statementResult(sql) {
  if (/MANY_ROWS/.test(String(sql || ''))) {
    return { result: { columns: ['n'], rows: Array.from({ length: 25 }, (_, index) => [String(index + 1)]), truncated: false, elapsedMs: 1 } }
  }
  const parts = String(sql || '').split(';').map(part => part.trim()).filter(Boolean)
  const apply = part => {
    const created = part.match(/INSERT INTO records \(id\) VALUES \((\d+)\)/i)
    if (created) inserted.add(created[1])
    if (/^DELETE\s+FROM\s+records\b/i.test(part)) inserted.clear()
  }
  if (parts.length > 1) {
    const bad = parts.findIndex(part => /missing_column/i.test(part))
    if (bad >= 0) {
      parts.slice(0, bad).forEach(apply)
      return { error: 'Unknown column missing_column' }
    }
    parts.forEach(apply)
    const batch = parts.map(part => {
      const literal = part.match(/SELECT\s+(\d+)/i)
      return { columns: literal ? ['n'] : ['id', 'note'], rows: [[literal ? literal[1] : '1', ...(literal ? [] : ['secret-value'])]], truncated: false, elapsedMs: 1, sql: part }
    })
    const last = batch.at(-1)
    return { result: { ...last, rows: last.rows.map(row => row.slice(0, last.columns.length)), batch, elapsedMs: parts.length, truncated: false } }
  }
  // 单语句缺列的驱动回执：带 MySQL errno 1054，供「缺列 → 取列清单」定向建议的回归使用。
  if (/missing_column/i.test(parts[0] || '')) return { error: 'Unknown column missing_column', errno: 1054 }
  apply(parts[0] || '')
  const id = String(sql || '').match(/WHERE\s+id\s*=\s*(\d+)/i)?.[1]
  if (id) return { result: { columns: ['id', 'note'], rows: inserted.has(id) ? [[id, 'secret-value']] : [], truncated: false, elapsedMs: 1 } }
  return undefined
}
parentPort.on('message', message => {
  logDispatch(message)
  if (message.cancel && message.requestId) {
    const timer = inflight.get(message.requestId)
    if (timer) clearTimeout(timer)
    inflight.delete(message.requestId)
    catalogBusy = false
    parentPort.postMessage({ requestId: message.requestId, cancelled: true, error: '读取已取消。' })
    return
  }
  if (message.input?.fail) {
    parentPort.postMessage({ ok: false, ready: false, error: 'fixture failure' })
    return
  }
  if (message.action === 'reconnect') {
    parentPort.postMessage({
      requestId: message.requestId,
      result: { version: 'fixture-db-1', database: message.input?.database || 'app', elapsedMs: 1, health: 'ready' },
    })
    return
  }
  if (message.action === 'revive') {
    parentPort.postMessage({
      requestId: message.requestId,
      result: { version: 'fixture-db-1', database: 'app', elapsedMs: 1, health: 'ready' },
    })
    return
  }
  if (message.action === 'maintenance') {
    const timer = setTimeout(() => {
      inflight.delete(message.requestId)
      parentPort.postMessage({
        requestId: message.requestId,
        result: { status: 'ok', collectedAt: new Date().toISOString(), source: 'fixture' },
      })
    }, 100)
    inflight.set(message.requestId, timer)
    return
  }
  if (message.requestId) {
    if (message.action === 'query' || message.action === 'manual-query') {
      // A3 测试钩子：按魔法 SQL 上报请求级/连接级资源降级，驱动 host 侧 #applyResource。
      const degradeProbe = String(message.input?.sql || '').match(/DEGRADE_(REQUEST|CONNECTION)_RESOURCE/)
      if (degradeProbe) {
        const resourceId = degradeProbe[1] === 'REQUEST' ? `query:${message.requestId}` : 'catalog'
        parentPort.postMessage({ resource: { id: resourceId, state: 'degraded', epoch: 1, category: 'network' } })
      }
      const structuredCode = {
        STRUCTURED_BUSY: 'connection_busy',
        STRUCTURED_CANCELLED: 'request_cancelled',
        STRUCTURED_TIMEOUT: 'connection_timeout',
        STRUCTURED_OFFLINE: 'connection_offline',
      }[String(message.input?.sql || '').match(/STRUCTURED_[A-Z]+/)?.[0]]
      if (structuredCode) {
        parentPort.postMessage({
          requestId: message.requestId,
          error: '文案不包含分类关键字',
          code: structuredCode,
          retryable: true,
        })
        return
      }
      const scripted = statementResult(message.input?.sql)
      if (scripted?.error) {
        parentPort.postMessage({ requestId: message.requestId, error: scripted.error, retryable: false, ...(scripted.errno === undefined ? {} : { errno: scripted.errno, sqlState: scripted.sqlState }) })
        return
      }
      const delay = /SLEEP_TEST/.test(String(message.input?.sql || '')) ? 2000 : 0
      const timer = setTimeout(() => {
        inflight.delete(message.requestId)
        parentPort.postMessage({
          requestId: message.requestId,
          result: scripted?.result || {
            columns: ['id', 'note'],
            rows: [['1', 'secret-value']],
            truncated: false,
            elapsedMs: 1,
            collectedAt: new Date().toISOString(),
            source: 'fixture',
            trustedAuthorization: !!message.authorized,
          },
        })
      }, delay)
      inflight.set(message.requestId, timer)
      return
    }
    if (message.input?.kind === 'indexes') {
      parentPort.postMessage({
        requestId: message.requestId,
        result: {
          indexes: { status: 'unavailable', reason: '当前账号无权读取索引。' },
          collectedAt: new Date().toISOString(),
          source: 'fixture',
        },
      })
      return
    }
    if (message.input?.kind === 'table') {
      // 与真实 MySQL 的 detailScope=definition 分支同形：只回 DDL，不回列清单。
      if (message.input?.detailScope === 'definition') {
        parentPort.postMessage({
          requestId: message.requestId,
          result: {
            definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE `app`.`records` (`id` bigint NOT NULL, `note` varchar(255))' }] },
            collectedAt: new Date().toISOString(),
            source: 'fixture',
          },
        })
        return
      }
      parentPort.postMessage({
        requestId: message.requestId,
        result: {
          columns: [{ name: 'id', type: 'bigint' }, { name: 'note', type: 'varchar' }],
          indexes: { status: 'unavailable', reason: '当前账号无权读取索引。' },
          constraints: { status: 'actual', values: [] },
          collectedAt: new Date().toISOString(),
          source: 'fixture',
        },
      })
      return
    }
    if (catalogBusy) {
      parentPort.postMessage({ requestId: message.requestId, error: '此连接正在处理请求，请稍后再试。' })
      return
    }
    catalogBusy = true
    // 仅测试用：允许用例通过 testSchemas 指定 schemas 目录返回的库名，默认仍为空列表。
    const testSchemas = message.input?.kind === 'schemas' && Array.isArray(message.input.testSchemas) ? message.input.testSchemas : []
    const delay = message.input?.kind === 'schemas' ? 80 : 0
    const timer = setTimeout(() => {
      catalogBusy = false
      inflight.delete(message.requestId)
      parentPort.postMessage({ requestId: message.requestId, result: { items: testSchemas.map(name => ({ name })), collectedAt: new Date().toISOString(), source: 'fixture' } })
    }, delay)
    inflight.set(message.requestId, timer)
    return
  }
  parentPort.postMessage({ ok: true, ready: true, result: { version: 'fixture-db-1', database: message.input.database, elapsedMs: 1, databases: [], health: 'ready' } })
})

