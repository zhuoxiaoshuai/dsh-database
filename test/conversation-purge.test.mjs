import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PaneStore, paneFileName } from '../src/host/pane-store.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { removeResultFiles } from '../src/host/result-file.ts'
import { temporaryDirectory } from './helpers.mjs'

const tab = (id, connectionId) => ({
  id,
  name: `SQL ${id}`,
  sql: 'select 1',
  target: { connectionId, schema: 'app' },
  sequence: 1,
})

const result = (value = 'value') => ({ columns: ['note'], rows: [[value]], truncated: false, elapsedMs: 1 })

test('PURGEa 删除会话物理清理该会话执行记录，其它会话不受影响', t => {
  const root = temporaryDirectory(t, 'purge-conversation-')
  const store = new ExecutionStore(root)
  const first = store.create({ conversationId: 'conv-a', operation: 'query' })
  store.complete(first.executionId, 'succeeded', 'ok', result('a'))
  const second = store.create({ conversationId: 'conv-a', operation: 'query' })
  const other = store.create({ conversationId: 'conv-b', operation: 'query' })
  store.complete(other.executionId, 'succeeded', 'ok', result('b'))

  assert.equal(store.purgeConversation('conv-a'), 2)
  assert.equal(store.get(first.executionId), undefined)
  assert.equal(store.get(second.executionId), undefined)
  assert.ok(store.get(other.executionId), '别的会话记录必须保留')
  const text = readFileSync(join(root, 'ai-executions.json'), 'utf8')
  assert.equal(text.includes(first.executionId), false, '磁盘上不能再留该会话的执行记录')
  assert.equal(text.includes(other.executionId), true)

  assert.equal(store.purgeConversation('conv-a'), 0, '重复清理幂等')
  assert.equal(store.storageDegraded, false)
})

test('PURGEb 清理会话不动页签布局：panes/* 字节不变', t => {
  const root = temporaryDirectory(t, 'purge-keeps-panes-')
  const panes = new PaneStore(root)
  panes.ensure('pane-keep')
  panes.update('pane-keep', { schema: 'app', queryTabs: [tab('sql:1', 'c1')] })
  const path = join(root, 'panes', paneFileName('pane-keep'))
  const before = readFileSync(path, 'utf8')

  const executions = new ExecutionStore(root)
  const row = executions.create({ conversationId: 'conv-a', operation: 'query' })
  executions.purgeConversation('conv-a')

  assert.equal(executions.get(row.executionId), undefined)
  assert.equal(readFileSync(path, 'utf8'), before, '页签布局与页签文件都不参与会话清理')
})

test('PURGEc 接线：会话移除先释放再物理清理，清理只碰执行记录', () => {
  const register = readFileSync(new URL('../src/host/register.ts', import.meta.url), 'utf8')
  const removed = register.slice(register.indexOf('api-session/removed'), register.indexOf('const registered = new Map'))
  assert.match(removed, /service\.releaseOwner\(conversationId\)/)
  assert.match(removed, /service\.purgeConversation\(conversationId\)/)
  assert.equal(/panes?\./.test(removed), false, '会话移除路径不得读写页签 store')

  const store = readFileSync(new URL('../src/host/execution-store.ts', import.meta.url), 'utf8')
  const purge = store.slice(store.indexOf('purgeConversation('), store.indexOf('dispatched(executionId: string)'))
  assert.equal(/pane|workbench|layout/i.test(purge), false, 'purgeConversation 只清执行记录')
})

test('PURGEd 清理失败告警必须带 conversationId，不能只报「清理失败」', () => {
  const register = readFileSync(new URL('../src/host/register.ts', import.meta.url), 'utf8')
  const handler = register.slice(register.indexOf("ctx.on('api-session/removed'"), register.indexOf('const registered = new Map'))
  assert.match(handler, /const conversationId = String\(id\)/)
  const warnings = [...handler.matchAll(/console\.warn\(`([^`]*)`/g)].map(match => match[1])
  assert.equal(warnings.length, 3, '失败、cwd 不可用、整体异常三条告警都要在')
  for (const message of warnings) assert.match(message, /会话 \$\{conversationId\}/, `告警缺少会话 id：${message}`)
  // 结果文件清理必须在删记录之前取 id，且用会话工作区定位。
  assert.match(handler, /service\.executionIdsFor\(conversationId\)/)
  assert.match(handler, /const cwd = sessionCwdOf\(conversationId\)/)
  assert.match(handler, /removeResultFiles\(\{ fs: hostFs\(\), cwd, executionIds \}\)/)
})

/* ---------------- 结果文件（.dsh/database-results/<executionId>.csv） ---------------- */

/** 最小假 fs：只实现删除路径用到的方法，路径用绝对字符串。 */
function fakeFs({ files, escape = false, failOn = [] }) {
  const absolute = (path, cwd) => (cwd ? join(cwd, path) : path)
  return {
    files,
    async resolve(path, opts) { return { targetKey: absolute(path, opts?.cwd), displayPath: path } },
    contains(parent, child) { return !escape && (child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`)) },
    async listDir() { return [] },
    async stat(target) { return files.has(target.targetKey) ? { type: 'file', size: 1, version: 'v1' } : undefined },
    async writeText() {},
    async deleteFile(target) {
      if (failOn.includes(target.targetKey)) throw new Error('EPERM')
      if (!files.delete(target.targetKey)) throw new Error('ENOENT')
    },
  }
}

test('PURGEe 删除会话结果文件：只删该会话执行 id 对应的 csv，缺失的跳过', async () => {
  const cwd = '/workspace/app'
  const files = new Map([
    [`${cwd}/.dsh/database-results/exec-a.csv`, 'a'],
    [`${cwd}/.dsh/database-results/exec-b.csv`, 'b'],
    [`${cwd}/.dsh/database-results/exec-other.csv`, 'other'],
  ])
  const outcome = await removeResultFiles({ fs: fakeFs({ files }), cwd, executionIds: ['exec-a', 'exec-b', 'exec-missing'] })
  assert.equal(outcome.removed, 2)
  assert.equal(outcome.skipped, 1, '文件不存在算跳过，不算失败')
  assert.deepEqual(outcome.failed, [])
  assert.equal(files.has(`${cwd}/.dsh/database-results/exec-other.csv`), true, '别的会话结果文件不动')
})

test('PURGEf 结果文件清理的失败要按执行 id 报出来，路径越界直接失败', async () => {
  const cwd = '/workspace/app'
  const files = new Map([['/workspace/app/.dsh/database-results/exec-a.csv', 'a']])
  const denied = await removeResultFiles({
    fs: fakeFs({ files, failOn: [`${cwd}/.dsh/database-results/exec-a.csv`] }),
    cwd,
    executionIds: ['exec-a'],
  })
  assert.deepEqual(denied.failed, ['exec-a'], '删除失败必须回执行 id，供告警按会话定位残留')

  const escaped = await removeResultFiles({ fs: fakeFs({ files: new Map(), escape: true }), cwd, executionIds: ['exec-a', 'exec-b'] })
  assert.deepEqual(escaped.failed.sort(), ['exec-a', 'exec-b'], '路径越界按失败处理')
  assert.equal(escaped.removed, 0)
})

test('PURGEg fs 或会话工作区不可用时不算失败，但要计入未清理数量', async () => {
  const noFs = await removeResultFiles({ cwd: '/workspace/app', executionIds: ['exec-a', 'exec-b'] })
  assert.deepEqual(noFs.failed, [])
  assert.equal(noFs.skipped, 2)
  const noCwd = await removeResultFiles({ fs: fakeFs({ files: new Map() }), executionIds: ['exec-a'] })
  assert.equal(noCwd.skipped, 1)
  const invalid = await removeResultFiles({ fs: fakeFs({ files: new Map() }), cwd: '/workspace/app', executionIds: ['../escape'] })
  assert.equal(invalid.skipped, 1)
  assert.deepEqual(invalid.failed, [])
})

test('PURGEh 记录删完就没有可清理的执行 id', t => {
  const root = temporaryDirectory(t, 'purge-ids-')
  const store = new ExecutionStore(root)
  const row = store.create({ conversationId: 'conv-a', operation: 'query' })
  assert.deepEqual(store.executionIds('conv-a'), [row.executionId])
  store.purgeConversation('conv-a')
  assert.deepEqual(store.executionIds('conv-a'), [], '记录删掉后不能再从 store 取 id')
})
