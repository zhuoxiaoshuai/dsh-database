export type ToolExecution = {callId?: string; rootCallId?: string; signal?: AbortSignal; agent?: {session?: {id?: string}}}
/** 派发前拒绝：结构化标记「没发出去」，统一回执的 attempt 才能给出 sent=false。 */
function preDispatchError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, effect: 'none', phase: 'check' })
}
export function toolOwner(execution: ToolExecution, validOwner: (id: string) => boolean): string {
  const id = execution.agent?.session?.id || ''
  if (!validOwner(id)) throw preDispatchError('当前工具调用缺少有效对话身份。', 'INVALID_OWNER')
  if (execution.signal?.aborted) throw Object.assign(preDispatchError('请求已取消。', 'CANCELLED'), { cancelled: true })
  return id
}
