import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { ConnectionScheduler } from '../../../src/host/connection-scheduler.ts'
import { readJsonFileSync } from '../../../src/host/json-file.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { installRuntimeCompat } from '../../../src/client/runtime-compat.ts'

// ---- plugin-meta.test.mjs ----
{
// 宿主插件元数据契约：package.json.icon 与导出的 locale JSON 决定市场/管理页展示。
// 这里只校验静态清单与文件形状，真实解析由宿主 readPluginMeta 在安装后完成。

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
/** 与宿主 MAX_ICON_BYTES 保持一致。 */
const MAX_ICON_BYTES = 256 * 1024
const LANGUAGE_ID = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/

function readLocale(name) {
  return JSON.parse(readFileSync(join(ROOT, 'locale', `${name}.json`), 'utf8'))
}

test('should ship an in-package icon when the package is published', () => {
  // Arrange
  const icon = pkg.icon
  // Assert
  assert.equal(typeof icon, 'string', 'package.json.icon 必须声明')
  assert.doesNotMatch(icon, /^(?:[A-Za-z]:|[\\/])/, 'icon 必须是相对 manifest 目录的路径')
  assert.match(icon, /\.(?:svg|png|jpe?g|webp)$/i, 'icon 只接受 SVG/PNG/JPEG/WebP')
  assert.ok(pkg.files.includes(icon), 'icon 必须进入 files，否则发布包内缺失')
  const stat = statSync(join(ROOT, icon))
  assert.ok(stat.isFile(), 'icon 必须是普通文件')
  assert.ok(stat.size <= MAX_ICON_BYTES, 'icon 不得超过 256 KiB')
  const text = readFileSync(join(ROOT, icon), 'utf8')
  assert.match(text, /^<svg[\s>]/, 'SVG 必须从根元素开始')
  assert.match(text, /<\/svg>\s*$/, 'SVG 必须完整闭合')
})

test('should export locale dictionaries when the host reads display metadata', () => {
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json', 'locale 必须经 exports 暴露给宿主解析')
  assert.ok(pkg.files.includes('locale'), 'locale 目录必须进入 files')
  for (const language of ['en', 'zh']) {
    const meta = readLocale(language).meta
    assert.ok(meta, `${language}.json 缺少 meta`)
    assert.equal(typeof meta.title, 'string', `${language}.json 缺少标题`)
    assert.ok(meta.title.trim(), `${language}.json 标题不能为空`)
    assert.equal(typeof meta.description, 'string', `${language}.json 缺少描述`)
    assert.ok(meta.description.trim(), `${language}.json 描述不能为空`)
  }
})

test('should keep every locale filename a language id when scanning the directory', () => {
  for (const entry of readdirSync(join(ROOT, 'locale'))) {
    if (!entry.endsWith('.json')) continue
    const language = entry.slice(0, -'.json'.length)
    assert.match(language, LANGUAGE_ID, `${entry} 必须以语言 id 作为文件名`)
  }
})

test('should localize the Chinese title and description when both dictionaries exist', () => {
  const en = readLocale('en').meta
  const zh = readLocale('zh').meta
  assert.notEqual(zh.title, en.title, '中文标题不能直接复制英文')
  assert.notEqual(zh.description, en.description, '中文描述不能直接复制英文')
})
}

// ---- plugin-stability-limits.test.mjs ----
{
function response() {
  const res = new EventEmitter()
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.headers = {}
  res.setHeader = (name, value) => { res.headers[name] = value }
  res.writeHead = (status, headers = {}) => { res.status = status; res.headersSent = true; Object.assign(res.headers, headers) }
  res.end = body => { res.body = String(body || ''); res.writableEnded = true }
  res.destroy = () => { res.destroyed = true }
  return res
}

test('connection scheduler rejects excess global and per-connection waiters without occupying permits', async () => {
  for (const mode of ['global', 'per-connection']) {
    const scheduler = new ConnectionScheduler(1, 1, 1, 1, 30_000)
    const held = await scheduler.acquire('held')
    const pending = Array.from({ length: 512 }, (_, index) =>
      scheduler.acquire(mode === 'global' ? `queued-${index}` : 'held').then(permit => { permit.release(); return 'resolved' }, error => error))
    await assert.rejects(scheduler.acquire(mode === 'global' ? 'overflow' : 'held'), error =>
      error.code === 'connection_busy' && error.effect === 'none')
    assert.equal(scheduler.active('held'), 1)
    held.release()
    const outcomes = await Promise.all(pending)
    assert.ok(outcomes.every(outcome => outcome === 'resolved' || outcome.code === 'connection_busy'))
    for (const outcome of outcomes) if (outcome !== 'resolved') assert.equal(outcome.code, 'connection_busy')
    scheduler.close()
  }
})

test('JSON reader enforces its byte ceiling before parsing', t => {
  const { directory, cleanup } = temporaryDirectory('json-size-limit-')
  const path = join(directory, 'value.json')
  writeFileSync(path, '123456789')
  assert.throws(() => readJsonFileSync(path, 8), /安全读取上限/)
  assert.equal(readFileSync(path, 'utf8'), '123456789')
  assert.equal(readJsonFileSync(path, 9), 123456789)
})

test('oversized connection workspace is retained and protected from overwrite', t => {
  const { directory, cleanup } = temporaryDirectory('workspace-size-limit-')
  const store = new SavedDatabaseConnections(directory)
  writeFileSync(store.path, Buffer.alloc(16 * 1024 * 1024 + 1, 32))
  assert.throws(() => store.load(), /原文件已保留/)
  assert.throws(() => store.save({ connections: [] }), /未覆盖原文件/)
  assert.equal(readFileSync(store.path).length, 16 * 1024 * 1024 + 1)
})

test('oversized execution history degrades without replacing the source file', t => {
  const { directory, cleanup } = temporaryDirectory('execution-size-limit-')
  const path = join(directory, 'ai-executions.json')
  writeFileSync(path, Buffer.alloc(8 * 1024 * 1024 + 1, 32))
  const store = new ExecutionStore(directory)
  t.after(() => store.dispose())
  assert.equal(store.storageDegraded, true)
  assert.deepEqual(store.list('owner'), [])
  assert.equal(readFileSync(path).length, 8 * 1024 * 1024 + 1)
  assert.equal(existsSync(`${path}.corrupt.bak`), true)
})

test('connection API returns a terminal JSON error even when error serialization throws', async () => {
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'catalog', id: 'a', input: {} }))])
  req.method = 'POST'
  req.headers = { 'content-type': 'application/json' }
  const res = response()
  const brokenError = () => Object.defineProperty(new Error('hidden'), 'message', { get() { throw new Error('getter failed') } })
  const service = { request: async () => { throw brokenError() } }
  await connectionApi(service, {}, 'owner', req, res)
  assert.equal(res.status, 500)
  assert.equal(JSON.parse(res.body).error, '数据库请求未能完成，请刷新后重试。')
  assert.equal(res.writableEnded, true)
})

test('connection API destroys an already-started response instead of writing a second outcome', async () => {
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'catalog', id: 'a', input: {} }))])
  req.method = 'POST'
  req.headers = { 'content-type': 'application/json' }
  const res = response()
  res.headersSent = true
  const brokenError = () => Object.defineProperty(new Error('hidden'), 'message', { get() { throw new Error('getter failed') } })
  const service = { request: async () => { throw brokenError() } }
  await connectionApi(service, {}, 'owner', req, res)
  assert.equal(res.destroyed, true)
  assert.equal(res.writableEnded, false)
})
}

// ---- runtime-compat.test.mjs ----
{
const PATCHED = [
  [Array.prototype, 'at'],
  [Array.prototype, 'findLast'],
  [Array.prototype, 'findLastIndex'],
  [String.prototype, 'at'],
  [String.prototype, 'replaceAll'],
  [Object, 'hasOwn'],
  [Promise, 'withResolvers'],
  [AbortSignal, 'any'],
  [AbortSignal, 'timeout'],
]

/** 摘掉所有原生实现，模拟旧版 Chromium；同步块结束后立即恢复，避免影响测试进程。 */
function onLegacyBrowser(run) {
  const saved = PATCHED.map(([target, name]) => [target, name, Object.getOwnPropertyDescriptor(target, name)])
  for (const [target, name] of PATCHED) delete target[name]
  const cryptoApi = globalThis.crypto
  const uuidDescriptor = Object.getOwnPropertyDescriptor(cryptoApi, 'randomUUID')
  Object.defineProperty(cryptoApi, 'randomUUID', { value: undefined, configurable: true })
  try { return run() } finally {
    for (const [target, name, descriptor] of saved) if (descriptor) Object.defineProperty(target, name, descriptor)
    if (uuidDescriptor) Object.defineProperty(cryptoApi, 'randomUUID', uuidDescriptor)
    else delete cryptoApi.randomUUID
  }
}

test('compat layer never overrides implementations the browser already has', () => {
  const at = Array.prototype.at
  installRuntimeCompat()
  assert.equal(Array.prototype.at, at)
})

test('compat layer restores the APIs the workbench calls on old Chromium', () => {
  const captured = onLegacyBrowser(() => {
    installRuntimeCompat()
    return {
      last: [1, 2, 3].at(-1),
      first: [1, 2, 3].at(0),
      truncated: [1, 2, 3].at(1.9),
      outOfRange: [1, 2, 3].at(-9),
      lastString: 'abc'.at(-1),
      replaced: 'a-b-c'.replaceAll('-', '_'),
      hasOwn: Object.hasOwn({ a: 1 }, 'a'),
      inherited: Object.hasOwn(Object.create({ a: 1 }), 'a'),
      uuid: globalThis.crypto.randomUUID(),
      combined: (() => {
        const first = new AbortController(), second = new AbortController()
        const bound = AbortSignal.any([first.signal, second.signal])
        first.abort('目录读取已取消')
        return { aborted: bound.aborted, reason: bound.reason }
      })(),
      timeout: AbortSignal.timeout(5),
      resolvers: Promise.withResolvers(),
    }
  })
  assert.equal(captured.last, 3)
  assert.equal(captured.first, 1)
  assert.equal(captured.truncated, 2)
  assert.equal(captured.outOfRange, undefined)
  assert.equal(captured.lastString, 'c')
  assert.equal(captured.replaced, 'a_b_c')
  assert.equal(captured.hasOwn, true)
  assert.equal(captured.inherited, false)
  assert.match(captured.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(captured.combined.aborted, true)
  assert.equal(captured.combined.reason, '目录读取已取消')
  assert.equal(typeof captured.resolvers.resolve, 'function')
  return new Promise(resolve => setTimeout(() => {
    assert.equal(captured.timeout.aborted, true)
    assert.equal(captured.timeout.reason?.name, 'TimeoutError')
    resolve()
  }, 30))
})

test('compat layer finds by predicate from the end', () => {
  const captured = onLegacyBrowser(() => {
    installRuntimeCompat()
    const rows = [{ status: 'ok' }, { status: 'failed' }, { status: 'ok' }]
    return {
      last: rows.findLast(row => row.status === 'ok'),
      index: rows.findLastIndex(row => row.status !== 'ok'),
      missing: rows.findLastIndex(row => row.status === 'unknown'),
    }
  })
  assert.deepEqual(captured.last, { status: 'ok' })
  assert.equal(captured.index, 1)
  assert.equal(captured.missing, -1)
})
}
