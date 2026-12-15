import type { Connection } from '../shared/workbench.ts'
import type { HostSourceModule, PreparedTextOperation, TextEntryOptions } from './data-sources/module-types.ts'
import { ServiceError, CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'

type TextExecution = Extract<HostSourceModule['execution'], { mode: 'standard-text' }>
function beforeDispatchFailure(error: unknown): never {
  if (error && typeof error === 'object') Object.assign(error, { effect: 'none', phase: 'check' })
  throw error
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new ServiceError('请求已取消。', CONNECTION_ERROR_CODES.cancelled)
}

export async function prepareTextOperation(execution: TextExecution, text: unknown, context: Record<string, string>, options?: TextEntryOptions, signal?: AbortSignal) {
  checkCancelled(signal)
  const prepared = await Promise.resolve().then(() => execution.prepareText(text, context, options)).catch(beforeDispatchFailure)
  checkCancelled(signal)
  if (!prepared || prepared.stage !== 'prepared' || !['none', 'operation'].includes(prepared.record)) throw new Error('数据源文本执行配置无效。')
  return prepared
}

export async function authorizeTextOperation(execution: TextExecution, prepared: PreparedTextOperation, actor: 'user' | 'ai', binding: Connection, options?: TextEntryOptions, signal?: AbortSignal) {
  checkCancelled(signal)
  const authorization = await Promise.resolve().then(() => execution.authorize(prepared, actor, binding, options)).catch(beforeDispatchFailure)
  checkCancelled(signal)
  if (!authorization || authorization.stage !== 'authorized' || !['manual','ai'].includes(authorization.queue) || authorization.sourceKind !== prepared.sourceKind || authorization.record !== prepared.record) throw new Error('数据源授权计划无效。')
  return authorization
}
