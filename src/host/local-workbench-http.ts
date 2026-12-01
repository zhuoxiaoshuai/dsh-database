import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Local HTTP protocol only; the entry point owns storage and service cleanup. */
export function localWorkbenchHandler(options: {
  endpoint(): { host: string; cookie: string }
  token: string
  assets: string
  routes: Readonly<Record<string, readonly [string, string]>>
  api(request: IncomingMessage, response: ServerResponse): Promise<void>
}) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { host, cookie } = options.endpoint()
    if (request.headers.host !== host) { response.writeHead(403); response.end(); return }
    const target = request.url || '/'
    if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
      response.writeHead(400); response.end(); return
    }
    const pathname = target.split('?', 1)[0]
    if (pathname === '/api/database/connections') {
      const authenticated = (request.headers.cookie || '').split(';').some(value => value.trim() === `${cookie}=${options.token}`)
      if (!authenticated || request.method === 'POST' && request.headers.origin !== `http://${host}`) {
        response.writeHead(403, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: '请从本地工作台页面发起连接。' })); return
      }
      await options.api(request, response); return
    }
    const route = options.routes[pathname]
    if (!route || request.method !== 'GET') { response.writeHead(404); response.end(); return }
    try {
      const body = await readFile(join(options.assets, route[0]))
      response.writeHead(200, { 'Content-Type': `${route[1]}; charset=utf-8`, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', ...(pathname === '/' ? { 'Set-Cookie': `${cookie}=${options.token}; HttpOnly; SameSite=Strict; Path=/` } : {}) })
      response.end(body)
    } catch { response.writeHead(503); response.end('Run npm run build first') }
  }
}
