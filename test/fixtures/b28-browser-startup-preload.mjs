import http from 'node:http'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { appendFileSync } from 'node:fs'

const marker = process.env.B28_STARTUP_MARKER
const failure = process.env.B28_STARTUP_FAILURE
const record = (event, details = {}) => appendFileSync(marker, `${JSON.stringify({ event, ...details })}\n`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'playwright' || specifier === 'esbuild') return { url: new URL('./browser-startup-stubs.mjs', import.meta.url).href, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const createServer = http.createServer
http.createServer = (...args) => {
  const server = createServer(...args)
  const listen = server.listen
  server.listen = function (...listenArgs) {
    const callback = listenArgs.at(-1)
    if (typeof callback === 'function') {
      listenArgs[listenArgs.length - 1] = () => {
        record('listening', { port: server.address()?.port })
        if (failure === 'listen') {
          server.emit('error', new Error('B-28 mock listen failure'))
          return
        }
        callback()
      }
      return listen.apply(this, listenArgs)
    }
    const result = listen.apply(this, listenArgs)
    result.once('listening', () => record('listening', { port: server.address()?.port }))
    return result
  }
  const close = server.close
  server.close = function (callback) {
    return close.call(this, error => {
      record('server-close', { error: error?.message })
      callback?.(error)
    })
  }
  return server
}
syncBuiltinESMExports()