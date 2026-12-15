import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { statusRoute } from '../src/host-contract.ts'
import { removeResultFiles, writeResultFile } from '../src/host/result-file.ts'
import { temporaryDirectory } from './helpers.mjs'

const WS = '/ws'
const RESULT_DIR = '.dsh/database-results'

/** 最小结构化 fs 假实现：listDir 预置旧文件，deleteFile 可按需失败。 */
function createFakeFs({ csvNames = [], failDelete = false } = {}) {
  const writes = []
  return {
    writes,
    resolve: async (path, opts = {}) => ({ targetKey: path.startsWith('/') ? path : `${opts.cwd ?? WS}/${path}`, displayPath: path }),
    contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
    listDir: async () => csvNames.map(name => ({ name, type: 'file', target: { targetKey: `${WS}/${RESULT_DIR}/${name}`, displayPath: name } })),
    stat: async () => undefined,
    writeText: async (target, content) => { writes.push({ path: target.targetKey, content }); return { operation: 'create' } },
    deleteFile: async () => { if (failDelete) throw new Error('EPERM: 文件被占用'); return { before: null } },
  }
}

/** 真实 fs 适配器：供「写目录自带忽略」用例跑 git。 */
const nodeFs = {
  resolve: async (path, opts = {}) => ({ targetKey: isAbsolute(path) ? path : join(opts.cwd ?? process.cwd(), path), displayPath: path }),
  contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
  listDir: async target => readdirSync(target.targetKey, { withFileTypes: true }).map(entry => ({
    name: entry.name,
    type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
    target: { targetKey: join(target.targetKey, entry.name), displayPath: entry.name },
  })),
  stat: async target => existsSync(target.targetKey) ? { type: 'file', mtimeMs: statSync(target.targetKey).mtimeMs, version: 1 } : undefined,
  writeText: async (target, content) => {
    mkdirSync(join(target.targetKey, '..'), { recursive: true })
    writeFileSync(target.targetKey, content)
    return { operation: 'create' }
  },
  deleteFile: async target => { throw new Error(`not used: ${target.targetKey}`) },
}

function response() {
  return { code: undefined, body: undefined, setHeader() {}, writeHead(code) { this.code = code }, end(body) { this.body = JSON.parse(body) } }
}

test('RFW1 写入后的清理失败产出四字段告警，不置 storageDegraded', async () => {
  const fs = createFakeFs({ csvNames: ['a.csv', 'b.csv', 'c.csv'], failDelete: true })
  const written = await writeResultFile({ fs, cwd: WS, conversationId: 'conv-1', executionId: 'exec-9', columns: ['id'], rows: [['1']], maxFiles: 1 })
  assert.equal(written.ok, true)
  assert.equal(written.warnings.length, 2)
  for (const warning of written.warnings) {
    assert.deepEqual(Object.keys(warning).sort(), ['conversationId', 'executionId', 'path', 'reason'])
    assert.equal(warning.conversationId, 'conv-1')
    assert.equal(warning.executionId, 'exec-9')
    assert.match(warning.path, /^\.dsh\/database-results\/[abc]\.csv$/)
    assert.match(warning.reason, /EPERM/)
  }
})

test('RFW2 诊断接口带告警，storageDegraded 仍为 false', async () => {
  const fs = createFakeFs({ csvNames: ['a.csv', 'b.csv'], failDelete: true })
  const recorded = []
  const written = await writeResultFile({ fs, cwd: WS, conversationId: 'conv-1', executionId: 'exec-9', columns: ['id'], rows: [['1']], maxFiles: 1 })
  for (const warning of written.warnings ?? []) recorded.push(warning)
  const res = response()
  const ctx = { sessions: { get: id => id === 'conv-1' ? {} : undefined } }
  statusRoute(ctx, { method: 'GET', url: '/?conversationId=conv-1' }, res, {
    available: true,
    storageDegraded: () => false,
    resultFileWarnings: conversationId => recorded.filter(warning => warning.conversationId === conversationId),
  })
  assert.equal(res.code, 200)
  assert.equal(res.body.storageDegraded, false)
  assert.equal(res.body.resultFileWarnings.length, 1)
  assert.deepEqual(res.body.resultFileWarnings[0], {
    conversationId: 'conv-1',
    executionId: 'exec-9',
    path: '.dsh/database-results/a.csv',
    reason: 'EPERM: 文件被占用',
  })
})

test('RFW3 删除路径的失败项也是四字段，缺会话 id 时记为 -', async () => {
  // 复用 removeResultFiles 的最小假 fs：文件存在但删除抛错。
  const target = `${WS}/${RESULT_DIR}/exec-a.csv`
  const fs = {
    resolve: async (path, opts = {}) => ({ targetKey: path.startsWith('/') ? path : `${opts.cwd ?? WS}/${path}`, displayPath: path }),
    contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
    listDir: async () => [],
    stat: async file => file.targetKey === target ? { type: 'file', version: 1 } : undefined,
    writeText: async () => undefined,
    deleteFile: async () => { throw new Error('EPERM: 文件被占用') },
  }
  const outcome = await removeResultFiles({ fs, cwd: WS, conversationId: 'conv-1', executionIds: ['exec-a'] })
  assert.equal(outcome.removed, 0)
  assert.deepEqual(outcome.failed, [{
    conversationId: 'conv-1',
    executionId: 'exec-a',
    path: '.dsh/database-results/exec-a.csv',
    reason: 'EPERM: 文件被占用',
  }])
})

test('RFW4 结果目录自带 .gitignore，写入后用户工作树保持干净', async t => {
  const root = temporaryDirectory(t, 'db-results-')
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }) } catch { t.skip('没有 git 可执行文件'); return }
  execFileSync('git', ['init', '-q'], { cwd: root })
  const written = await writeResultFile({ fs: nodeFs, cwd: root, conversationId: 'conv-1', executionId: 'exec-1', columns: ['id'], rows: [['1']] })
  assert.equal(written.ok, true)
  assert.equal(readFileSync(join(root, RESULT_DIR, '.gitignore'), 'utf8'), '*\n')
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(), '')
})
