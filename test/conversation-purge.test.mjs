import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PaneStore, paneFileName } from '../src/host/pane-store.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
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
  assert.match(removed, /service\.releaseOwner\(id\)/)
  assert.match(removed, /service\.purgeConversation\(id\)/)
  assert.equal(/panes?\./.test(removed), false, '会话移除路径不得读写页签 store')

  const store = readFileSync(new URL('../src/host/execution-store.ts', import.meta.url), 'utf8')
  const purge = store.slice(store.indexOf('purgeConversation('), store.indexOf('dispatched(executionId: string)'))
  assert.equal(/pane|workbench|layout/i.test(purge), false, 'purgeConversation 只清执行记录')
})
