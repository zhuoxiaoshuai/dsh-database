/** 浏览器会话自身发起请求，保留 cookie、origin 及实际认证路径。 */
export const installedApi = (page, sessionId) => body => page.evaluate(async ({ sessionId, body }) => {
  const response = await fetch('/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}, { sessionId, body })
