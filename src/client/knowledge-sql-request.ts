import type { Connection, Result } from '../shared/workbench.ts'
import { executionTargetSchema } from '../shared/workbench.ts'
import { transportRequestError } from '../shared/connection-errors.ts'
import { validExecutionReply, validSteps } from './execution-reply.ts'
import type { ExecutionReceipt } from '../shared/execution.ts'
import { SQL_PAYLOAD_HEADER, SQL_PAYLOAD_MAX_BYTES } from '../shared/database-actions.ts'

const RECEIPT_RECOVERY_MS = 10_000

type Request = (body?: unknown, signal?: AbortSignal) => Promise<unknown>
type Frame = { type: string; requestId?: string; executionId?: string; connectionId?: string; generation?: string; schema?: string;
  result?: Result & { executionId?: string; executionStatus?: string }; error?: string; effect?: string; phase?: string; status?: string; steps?: Result['steps']; batch?: Result[] }

export async function executeKnowledgeRequest(endpoint: string, request: Request, connection: Connection, sql: string,
  options: { signal: AbortSignal; stopSignal: AbortSignal; receiptRecoveryMs?: number }): Promise<Result & { executionStatus?: string; executionId?: string }> {
  const { signal, stopSignal } = options
  // 测试可注入更短的恢复期限；生产调用不传时保持 10 秒。
  const recoveryMs = options.receiptRecoveryMs ?? RECEIPT_RECOVERY_MS
  const requestId = crypto.randomUUID()
  // 执行目标只解析一次：下发、回执身份、恢复读三处必须用同一个值，否则身份校验必然自相矛盾。
  const schema = executionTargetSchema(connection)
  const body = { action: 'sql-knowledge-run', id: connection.id, generation: connection.generation, requestId, input: { sql, schema } }
  if (signal.aborted || stopSignal.aborted) throw Object.assign(new Error('未派发，已取消。'), { effect: 'none', phase: 'check', requestPhase: 'before-fetch', executionStatus: 'cancelled' })
  const json = JSON.stringify(body)
  if (new TextEncoder().encode(json).byteLength > SQL_PAYLOAD_MAX_BYTES) throw Object.assign(new Error('请求超过 16 MiB，未派发。'), { effect: 'none', phase: 'check', requestPhase: 'before-fetch' })
  let executionId: string | undefined, cancelSent = '', cancelError = ''
  const cancel = () => {
    if (!executionId || cancelSent === executionId || signal.aborted) return
    cancelSent = executionId
    void request({ action: 'execution-cancel', executionId }, signal).catch(error => { cancelError = error instanceof Error ? error.message : '停止请求未确认。' })
  }
  stopSignal.addEventListener('abort', cancel)
  const identity = (value: Frame) => value.requestId === requestId && value.connectionId === connection.id
    && value.generation === connection.generation && value.schema === schema
  const failure = (message: string) => transportRequestError(message, connection.id, 'response')
  const validBatch = (batch: unknown) => batch === undefined || Array.isArray(batch) && batch.every(item => !!item && typeof item === 'object' && validExecutionReply(item, 'manual-query'))
  const validTerminal = (frame: Frame) => frame.type === 'result' && !!frame.result && validExecutionReply(frame.result, 'manual-query') && validBatch(frame.result.batch)
    && frame.result.executionId === executionId && ['succeeded', 'failed', 'cancelled', 'unknown'].includes(frame.result.executionStatus || '')
    || frame.type === 'error' && typeof frame.error === 'string' && ['none', 'unknown', 'committed'].includes(frame.effect || '')
    && ['check', 'execute', 'commit', 'receipt'].includes(frame.phase || '') && validSteps(frame.steps) && validBatch(frame.batch)
  const decode = (frame: Frame) => {
    if (!validTerminal(frame)) throw failure('执行终态缺少可信回执，结果未知。')
    if (frame.type === 'result' && frame.result) {
      if (frame.result.executionStatus === 'succeeded') return frame.result
      throw Object.assign(new Error(frame.result.message || '执行未成功完成。'), { trustedReceipt: true, effect: frame.result.executionStatus === 'unknown' ? 'unknown' : 'none', phase: 'receipt',
        executionId, executionStatus: frame.result.executionStatus, steps: frame.result.steps, batch: frame.result.batch })
    }
    if (frame.type === 'error') {
      throw Object.assign(new Error(frame.error), { trustedReceipt: true, effect: frame.effect, phase: frame.phase,
        executionId, executionStatus: frame.status, steps: frame.steps, batch: frame.batch,
        ...(frame.status === 'cancelled' && frame.effect === 'none' ? { requestPhase: 'before-fetch' } : {}) })
    }
    throw failure('执行终态缺少可信回执，结果未知。')
  }
  const recover = async (): Promise<Frame> => {
    const deadline = Date.now() + recoveryMs
    let last: ExecutionReceipt | undefined
    let revision = 0
    const reads = new AbortController(), abortReads = () => reads.abort()
  stopSignal.addEventListener('abort', cancel, { once: true })
    signal.addEventListener('abort', abortReads, { once: true })
    const deadlineTimer = setTimeout(abortReads, recoveryMs)
    try {
      while (!signal.aborted && !reads.signal.aborted && Date.now() < deadline) {
        try {
          const record = await request({ action: 'execution-get', ...(executionId ? { executionId } : { requestId, id: connection.id, generation: connection.generation, schema }) }, reads.signal) as NonNullable<typeof last>
          if (record.operation !== 'knowledge_sql_execute' || record.callId !== requestId || record.connectionId !== connection.id
            || record.generation !== connection.generation || record.schema !== schema) throw failure('执行回执身份不匹配。')
          if (typeof record.executionId !== 'string') throw failure('执行回执缺少身份。')
          executionId = record.executionId; last = record
          if (stopSignal.aborted) cancel()
          if (record.receiptPending === false && ['succeeded', 'failed', 'cancelled', 'unknown'].includes(record.status)) {
            if (record.status === 'succeeded') return { type: 'result', executionId, result: { ...(record.result || { columns: [], rows: [], elapsedMs: 0, truncated: true, resultMissing: true, message: '执行成功，预览已释放。' }), executionId, executionStatus: 'succeeded' } }
            return { type: 'error', executionId, status: record.status,
              effect: record.status === 'cancelled' || record.status === 'failed' && !record.events?.some((event: { kind?: string }) => event.kind === 'dispatched') ? 'none' : 'unknown', phase: 'receipt',
              error: `${record.message || '已恢复所属执行回执。'}${record.result?.truncated ? ' 恢复回执已截断，缺失步骤不能推断。' : ''}`,
              steps: record.result?.steps, batch: record.result?.batch }
          }
        } catch { /* Only retry reads. Never repeat the SQL request. */ }
        const remaining = deadline - Date.now()
        if (remaining <= 0 || signal.aborted || reads.signal.aborted) break
        // The existing conversation wait is event driven; cap each wait by the recovery deadline.
        const wait = new AbortController(), abortWait = () => wait.abort()
        reads.signal.addEventListener('abort', abortWait, { once: true })
        const timer = setTimeout(abortWait, Math.min(remaining, 1000))
        try {
          const next = await request({ action: 'execution-wait', revision }, wait.signal) as { revision?: number }
          if (typeof next.revision === 'number') revision = next.revision
        } catch { /* bounded read */ }
        finally { clearTimeout(timer); reads.signal.removeEventListener('abort', abortWait) }
      }
      return { type: 'error', executionId, status: 'unknown', effect: 'unknown', phase: 'receipt',
        error: `回执未能完整恢复，执行结果未知，请核验，勿重复提交。${cancelError}`, steps: last?.result?.steps, batch: last?.result?.batch }
    } finally { clearTimeout(deadlineTimer); signal.removeEventListener('abort', abortReads); stopSignal.removeEventListener('abort', cancel) }
  }
  try {
    let terminal: Frame | undefined
    const stream = new AbortController(), abortStream = () => { cancel(); stream.abort() }
    signal.addEventListener('abort', abortStream, { once: true })
    stopSignal.addEventListener('abort', abortStream, { once: true })
    try {
      const response = await fetch(endpoint, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: stream.signal,
        headers: { 'Content-Type': 'application/json', [SQL_PAYLOAD_HEADER]: '1' }, body: json })
      if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('application/x-ndjson')) throw failure('未收到有效的执行受理响应。')
      const reader = response.body.getReader(), decoder = new TextDecoder()
      let buffer = ''
      try {
        while (true) {
          const chunk = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
            if (stream.signal.aborted) { reject(new DOMException('已停止。', 'AbortError')); return }
            const onStop = () => reject(new DOMException('已停止。', 'AbortError'))
            stream.signal.addEventListener('abort', onStop, { once: true })
            void reader.read().then(value => { stream.signal.removeEventListener('abort', onStop); resolve(value) }, error => { stream.signal.removeEventListener('abort', onStop); reject(error) })
          })
          buffer += decoder.decode(chunk.value, { stream: !chunk.done })
          let newline: number
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
            if (!line.trim()) continue
            const frame = JSON.parse(line) as Frame
            if (!identity(frame) || terminal) throw failure('执行响应身份或顺序无效。')
            if (frame.type === 'accepted') {
              if (executionId || typeof frame.executionId !== 'string' || !frame.executionId) throw failure('执行受理身份无效。')
              executionId = frame.executionId
              if (stopSignal.aborted) cancel()
            } else {
              if (frame.executionId !== executionId && (executionId || frame.effect !== 'none')) throw failure('终态不属于本次执行。')
              if (!validTerminal(frame)) throw failure('执行终态缺少可信回执，正在读取所属执行记录。')
              terminal = frame
            }
          }
          if (chunk.done) break
        }
        if (buffer.trim() || !terminal) throw failure('执行响应中断，正在读取所属回执。')
      } finally { reader.releaseLock() }
    } catch (error) {
      if (signal.aborted) throw error
      terminal = await recover()
    } finally { stopSignal.removeEventListener('abort', abortStream); signal.removeEventListener('abort', abortStream) }
    return decode(terminal!)
  } finally { stopSignal.removeEventListener('abort', cancel) }
}
