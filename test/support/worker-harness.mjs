import { Worker } from 'node:worker_threads'

const DEFAULT_DEADLINE_MS = 10000

export const connectionWorkerInputs = Object.freeze({
  mysql: { dialect: 'mysql', host: 'fixture', port: 3306, database: 'app', username: 'reader', password: 'fixture' },
  oracle: { dialect: 'oracle', host: 'fixture', port: 1521, database: 'SERVICE', oracleMode: 'service', username: 'READER', password: 'fixture' },
  'oceanbase-oracle': { dialect: 'oceanbase-oracle', host: 'fixture', port: 2881, database: 'APP', tenant: 'tenant', username: 'READER', password: 'fixture' },
  redis: { dialect: 'redis', host: 'fixture', port: 6379, database: '0', redisMode: 'standalone', username: '', password: '' },
  nacos: { dialect: 'nacos', host: 'fixture', port: 8848, protocol: 'http', contextPath: '/nacos', database: '', username: '', password: '' },
  kafka: { dialect: 'kafka', brokers: ['fixture:9092'], saslMechanism: 'none' },
})

export function connectionWorkerEntry(source) {
  return ['mysql', 'oracle', 'oceanbase-oracle'].includes(source) ? 'connection-worker.mjs' : `${source}-worker.mjs`
}

/**
 * 启动一个真实的 Host Worker 子线程并等待其就绪。
 *
 * @param {import('node:test').TestContext} t
 * @param {object} options
 * @param {string} options.entry 相对 src/host/ 的 worker 入口文件名，如 'connection-worker.mjs'
 * @param {object} options.input 连接输入（至少包含 dialect）
 * @param {boolean} [options.testOnly=false]
 * @param {object} [options.workerData] 追加的 workerData
 * @param {string} [options.connectionId]
 * @param {number} [options.deadlineMs=10000]
 * @param {string|URL} [options.loader] 默认 test/fixtures/connection-native-loader.mjs
 */
export function spawnHostWorker(t, {
  entry,
  input,
  testOnly = false,
  workerData = {},
  connectionId,
  deadlineMs = DEFAULT_DEADLINE_MS,
  loader = new URL('../fixtures/connection-native-loader.mjs', import.meta.url).href,
} = {}) {
  const worker = new Worker(new URL(`../../src/host/${entry}`, import.meta.url), {
    execArgv: ['--import', loader],
    workerData: { source: input.dialect, ...workerData },
  })
  const messages = []

  const wait = predicate => new Promise((resolve, reject) => {
    const old = messages.find(predicate)
    if (old) {
      resolve(old)
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Worker contract deadline (${entry}, ${deadlineMs} ms)`))
    }, deadlineMs)
    const onMessage = message => {
      if (predicate(message)) {
        cleanup()
        resolve(message)
      }
    }
    const onError = error => {
      cleanup()
      reject(error)
    }
    const cleanup = () => {
      clearTimeout(timer)
      worker.off('message', onMessage)
      worker.off('error', onError)
    }
    worker.on('message', onMessage)
    worker.once('error', onError)
  })

  worker.on('message', message => messages.push(message))
  t.after(() => worker.terminate())

  const ready = wait(message => message.ready !== undefined)
  worker.postMessage({ input, testOnly, connectionId })
  return { worker, messages, wait, ready }
}