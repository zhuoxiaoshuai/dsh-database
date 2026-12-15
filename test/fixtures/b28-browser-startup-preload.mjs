import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { appendFileSync } from 'node:fs'
import { chromium } from 'playwright'

const marker = process.env.B28_STARTUP_MARKER
const failure = process.env.B28_STARTUP_FAILURE
const record = (event, details = {}) => appendFileSync(marker, `${JSON.stringify({ event, ...details })}\n`)
const fail = stage => { throw new Error(`B-28 mock ${stage} failure`) }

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

const page = {
  on() {},
  setDefaultTimeout() {},
  async goto() { if (failure === 'navigate') fail('navigate') },
  async close() { record('page-close') },
}
const context = {
  async newPage() {
    if (failure === 'newPage') fail('newPage')
    return page
  },
  async close() { record('context-close') },
}
const browser = {
  async newPage() {
    if (failure === 'newPage') fail('newPage')
    return page
  },
  async newContext() {
    if (failure === 'newContext') fail('newContext')
    return context
  },
  async close() { record('browser-close') },
}
chromium.launch = async () => {
  if (failure === 'launch') fail('launch')
  return browser
}
