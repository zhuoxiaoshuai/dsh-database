/** 有界条件等待；调用场景显式给出期限和失败上下文。 */
export async function waitForCondition(check, { timeoutMs, message, intervalMs = 5 }) {
  const deadline = Date.now() + timeoutMs
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(message)
    await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, Math.max(0, deadline - Date.now()))))
  }
}
