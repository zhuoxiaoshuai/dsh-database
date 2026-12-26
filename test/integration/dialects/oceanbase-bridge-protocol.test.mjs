import { test as rawTest } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { resolve, delimiter } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { copyFile } from 'node:fs/promises'
import { temporaryDirectory } from '../../../test/support/temp-dir.mjs'
import { jar, javaExecutable, skipReason } from '../../../test/support/oceanbase-bridge.mjs'

function waitForExit(child, { timeoutMs = 5000, label = 'Java process' } = {}) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode })
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); child.off('exit', onExit); child.off('error', onError) }
    const onExit = (code, signal) => { cleanup(); resolve({ code, signal }) }
    const onError = error => { cleanup(); reject(error) }
    const timer = setTimeout(() => { cleanup(); reject(new Error(`${label} pid=${child.pid} did not exit within ${timeoutMs}ms (exitCode=${child.exitCode}, signalCode=${child.signalCode}, killed=${child.killed})`)) }, timeoutMs)
    child.once('exit', onExit); child.once('error', onError)
  })
}

async function stopChild(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  await waitForExit(child, { timeoutMs: 5000, label: 'Forced child termination' })
}

async function malformedProtocol(t, launch = spawn) {
  const child = launch(javaExecutable(), ['-cp', [jar, resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')].join(delimiter), 'local.dsh.ObBridge'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  t.after(() => stopChild(child))
  child.stdin.on('error', () => {}); child.stderr.resume(); child.stdout.resume()
  child.stdin.end('{"v":2,"id":"x","op":"hello"}\n')
  await waitForExit(child)
  assert.throws(() => process.kill(child.pid, 0))
}

const test = (name, options, fn) => typeof options === 'function'
  ? rawTest(name, { skip: skipReason }, options)
  : rawTest(name, { ...options, skip: skipReason }, fn)

test('malformed protocol terminates Java without a lingering process', { timeout: 15000 }, async t => {
  await malformedProtocol(t)
})

test('malformed protocol wait is bounded and cleans up a non-exiting child', { timeout: 15000 }, async t => {
  let child
  await assert.rejects(malformedProtocol(t, () => child = spawn(process.execPath, ['-e', 'setInterval(() => {},1000)'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })), /did not exit within/)
  const pid = child.pid
  t.after(() => assert.throws(() => process.kill(pid, 0), 'non-exiting child must be terminated by the registered cleanup'))
})

test('Java launch works in a path containing spaces/Chinese and after abrupt Worker termination', async t => {
  const directory = temporaryDirectory(t, 'OB 中文 path ')
  const copied = resolve(directory, 'oceanbase-bridge.jar')
  await copyFile(jar, copied)
  await copyFile(resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar'), resolve(directory, 'oceanbase-client-2.4.11.jar'))
  const worker = new Worker(`const {parentPort}=require('node:worker_threads');import(${JSON.stringify(pathToFileURL(resolve('src/host/data-sources/oceanbase-oracle/bridge.mjs')).href)}).then(async({JdbcBridge})=>{const b=new JdbcBridge({jar:${JSON.stringify(copied)}});await b.ready();parentPort.postMessage(b.pid)})`, { eval: true })
  t.after(() => worker.terminate())
  const pid = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
  await worker.terminate()
  const until = Date.now() + 5000
  for (;;) { try { process.kill(pid, 0) } catch { return } assert.ok(Date.now() < until, 'orphan Java process'); await new Promise(r => setTimeout(r, 50)) }
})
