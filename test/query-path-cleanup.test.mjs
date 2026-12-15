import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('new query always opens a fresh tab and never resurrects a closed draft', () => {
  const pane = source('../src/client/sql/workspace-bindings.tsx')
  const start = pane.indexOf('const openSql = ')
  assert.ok(start > 0)
  const body = pane.slice(start, pane.indexOf('const openKnowledgeTab', start))
  // 新建入口必须无条件追加页签：曾经这里在 sql 为空时回填「最近关闭的草稿」，导致新建查询打开旧窗口。
  // 工作台级页签下，有统一入口时由它创建（页签自带目标连接与库），本地分支同样只追加。
  assert.ok(body.includes('openQuery(schema, sql)'))
  assert.ok(body.includes("setTabs(old => [...old, { id, kind: 'sql', name, sql"))
  assert.equal(/sqlCacheRef|closedDrafts|lastClosed/.test(body), false)
  // 关闭即从工作台布局移除：持久化集合由工作台按当前打开的页签生成，
  // 连接 workbench 不再持有页签副本（否则重开工作区会把删掉的查询加回来）。
  assert.equal(pane.includes('queryTabs: persistedQueryTabs(tabs)'), false)
  assert.equal(/sqlCacheRef|closedDrafts|sqlTabsFor/.test(pane), false)
  // 旧的两参调用（fresh 标记）一并退役，避免留下能再次触发恢复语义的入口。
  assert.equal(pane.includes("openSql('', true)"), false)
})

test('inactive workbench tabs keep mounted state but gate background effects', () => {
  const pane = source('../src/client/sql/workspace-bindings.tsx')
  const frame = source('../src/client/workspace/source/source-workspace.tsx')
  const object = source('../src/client/object-workspace.tsx')
  const sql = source('../src/client/sql-workspace-tab.tsx')
  const ai = source('../src/client/ai-collab-pane.tsx')
  assert.ok(pane.includes('active={isActive}'))
  assert.ok(pane.includes('hidden={!isActive}'))
  assert.ok(pane.includes('keepMounted: true'))
  assert.ok(frame.includes('hidden={item.id !== navigation.active}'))
  assert.ok(object.includes('if (!active || !connection.live)'))
  assert.ok(sql.includes('if (active && connection.live && schema)'))
  assert.ok(ai.includes('if (active && connection.live && query.schema)'))
})

test('sidebar tab keeps the workbench mounted and follows host visibility', () => {
  const entry = source('../src/client/index.tsx')
  const registration = entry.slice(entry.indexOf('ctx.sidebarRightTabs.register'))
  assert.ok(registration.includes("id: 'database'"))
  assert.ok(registration.includes('keepMounted: true'))
  const body = entry.slice(entry.indexOf('const NativeSidebarBody'), entry.indexOf('const openWorkbench'))
  assert.ok(body.includes('props.useTabInfo()'))
  // 可见性按三态透传：false=隐藏（停轮询）、true=可见、undefined=旧宿主（降频 10s）。
  // 曾经这里折成 `props.visible !== false`，把旧宿主的 undefined 当成可见，永远 4s 轮询。
  assert.ok(body.includes('visible: tab.visible'))
  assert.ok(body.includes('paneId: tab.id'))
  assert.equal(body.includes('visible: true'), false)
  assert.ok(entry.includes('visible: props.visible'))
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
