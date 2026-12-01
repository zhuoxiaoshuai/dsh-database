import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
/** Only static fixture assets; scenario HTTP injection stays in the caller. */
export async function serveFixtureFile(directory, request, response, pathname = new URL(request.url, 'http://fixture').pathname) {
  const root = resolve(directory), file = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
  if (!file.startsWith(root + sep)) { response.writeHead(404); response.end(); return }
  try {
    const body = await readFile(file)
    response.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' })
    response.end(body)
  } catch { response.writeHead(404); response.end() }
}
// Chromium 的受限端口（net/base/port_util.cc 的 kRestrictedPorts）：夹具一旦绑到这些端口，
// 页面会以 net::ERR_UNSAFE_PORT 直接打不开，上层只看到 NO-REPORT，像是产品问题。
const RESTRICTED_PORT_MAX_LOW_BAND = 1023
const RESTRICTED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])
const MAX_PORT_ATTEMPTS = 20
export function isChromiumRestrictedPort(port) {
  return (port >= 1 && port <= RESTRICTED_PORT_MAX_LOW_BAND) || RESTRICTED_PORTS.has(port)
}
/** 取一个空闲端口；撞到 Chromium 受限端口就关掉重挑，不退化到固定端口。 */
async function listenOnAllowedPort(server) {
  let lastPort = 0
  for (let attempt = 0; attempt < MAX_PORT_ATTEMPTS; attempt += 1) {
    await new Promise((resolveListen, rejectListen) => {
      const onError = (error) => { server.off('listening', onListening); rejectListen(error) }
      const onListening = () => { server.off('error', onError); resolveListen() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(0, '127.0.0.1')
    })
    lastPort = server.address().port
    if (!isChromiumRestrictedPort(lastPort)) return lastPort
    await new Promise(resolveClose => server.close(resolveClose))
  }
  throw new Error(`夹具端口选取失败：连续 ${MAX_PORT_ATTEMPTS} 次都落在 Chromium 受限端口（kRestrictedPorts，最后一次 ${lastPort}），`
    + '页面会以 net::ERR_UNSAFE_PORT 打不开。这是夹具端口问题，不是产品断言失败。')
}
export async function startFixtureServer(directory) {
  const server = createServer((request, response) => { void serveFixtureFile(directory, request, response) })
  await listenOnAllowedPort(server)
  return server
}
