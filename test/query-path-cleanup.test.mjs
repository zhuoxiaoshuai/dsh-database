import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('new query always opens a fresh tab and never resurrects a closed draft', () => {
  const pane = source('../src/client/sql/workspace-bindings.tsx')
  const shell = source('../src/client/workspace/shell/workbench-shell.tsx')
  // 新建入口必须无条件新建页签并把草稿写入新 id 的 runtime：不得回填最近关闭的草稿。
  assert.ok(shell.includes('const createQueryTab = '))
  assert.ok(shell.includes('const id = newQueryTabId()'))
  assert.ok(shell.includes("workbenchTabs.writeDraft(id, draft)"))
  assert.equal(/sqlCacheRef|closedDrafts|lastClosed/.test(pane + shell), false)
  assert.equal(pane.includes('queryTabs: persistedQueryTabs(tabs)'), false)
  // 页签持久化只来自仍打开页签的 runtime 草稿，关闭即永久删除。
  assert.ok(source('../src/client/workspace/source/workspace-navigation.ts').includes('runtimeMap.current.delete(id)'))
})

test('hidden tabs stay mounted in TabHost and gate background effects through tab visibility', () => {
  const host = source('../src/client/workspace/tab-host.tsx')
  const object = source('../src/client/object-workspace.tsx')
  const sql = source('../src/client/sql-workspace-tab.tsx')
  const ai = source('../src/client/ai-collab-pane.tsx')
  assert.ok(host.includes('hidden={!visible}'), '隐藏页签只切换 hidden，不卸载预算内页签')
  assert.ok(host.includes('export function useTabVisible'))
  assert.ok(host.includes('selectTabEvictions'), '仅超预算时后台淘汰 cold 页签')
  assert.ok(object.includes('useTabVisible()'))
  assert.ok(object.includes('if (!active || !connection.live)'))
  assert.ok(sql.includes('if (active && connection.live && schema)'))
  assert.ok(sql.includes('useTabVisible'))
  assert.ok(ai.includes('if (active && connection.live && query.schema)'))
})

test('sidebar tab keeps the workbench mounted and follows host visibility', () => {
  const entry = source('../src/client/index.tsx')
  const registration = entry.slice(entry.indexOf('ctx.sidebarRightTabs.register'))
  assert.ok(registration.includes("id: 'database'"))
  assert.ok(registration.includes('keepMounted: true'))
  const body = entry.slice(entry.indexOf('const NativeSidebarBody'), entry.indexOf('const openWorkbench'))
  assert.ok(body.includes('props.useTabInfo()'))
  assert.ok(body.includes('visible: tab.visible'))
  assert.equal(body.includes('visible: true'), false)
  assert.ok(entry.includes('visible: props.visible !== false'))
})

test('AI hydration is single-flight and aborts its long poll', () => {
  const bus = source('../src/client/ai-query-bus.ts')
  assert.ok(bus.includes('recovering.current?.key === requestKey'))
  assert.ok(bus.includes('keyRef.current !== requestKey'))
  assert.ok(bus.includes("'execution-wait', { revision: seen }, shared.controller.signal"))
  assert.ok(bus.includes('shared.controller.abort()'))
  assert.ok(bus.includes('subscriptions = new WeakMap'))
})

test('all SQL entries validate Host authorization and use the trusted initiator lane in the worker', () => {
  const worker = source('../src/host/connection-worker.mjs')
  assert.ok(worker.includes('function trustedAuthorization'))
  assert.ok(worker.includes('trustedAuthorization(message.authorized, rest.sql)'))
  assert.ok(worker.includes("message.lane === 'manual' || message.action === 'manual-query' ? 'manual' : 'query'"))
})
