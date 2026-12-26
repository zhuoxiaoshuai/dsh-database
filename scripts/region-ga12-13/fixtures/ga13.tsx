import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SqlConnectionTree } from '../../../src/client/sql/connection-tree.tsx'
import { QueriesPage } from '../../../src/client/sql/queries-page.tsx'
import { WorkspaceTabs } from '../../../src/client/workspace/parts/layout/workspace-tabs.tsx'
import { setWorkbenchTheme } from '../../../src/client/workspace/parts/theme/workbench-theme.ts'

const params = new URLSearchParams(location.search)
const scene = params.get('scene') || 'tree'
const mode = params.get('case') || 'default'

const update = {
  id: 'upd-1', kind: 'update', expectedVersion: 3, risk: 'executable-changed',
  before: { title: '订单汇总', summary: '旧说明', tags: ['订单'], text: 'SELECT 1' },
  after: { title: '订单汇总 v2', summary: '新说明', tags: ['订单', '汇总'], text: 'SELECT 2' },
}
const archiveChange = {
  id: 'arc-1', kind: 'archive', expectedVersion: 2, risk: 'same',
  before: { title: '旧查询', summary: '已废弃', tags: ['历史'], text: 'SELECT 0' },
  archiveTargets: [{ id: 'arc-sub', expectedVersion: 1, before: { title: '旧查询副本', summary: '重复', tags: ['历史'], text: 'SELECT 0' } }],
}
const singleChange = ['single', 'hold', 'fail'].includes(mode)
const initialChanges = mode === 'archive' ? [archiveChange] : singleChange ? [update] : [update, archiveChange]

const fixture = {
  calls: [] as Array<{ action: string; body: Record<string, unknown> }>,
  events: [] as string[],
  mode,
  changes: structuredClone(initialChanges) as Array<Record<string, unknown>>,
  release: null as null | (() => void),
  lastScope: null as unknown,
  lastKnowledge: null as unknown,
}
;(window as unknown as { fixture: typeof fixture }).fixture = fixture

const searchItems = [
  { id: 'q-app', title: 'app 订单', version: 2, updatedAt: '2026-01-02T00:00:00.000Z', schema: 'app' },
  { id: 'q-report', title: 'report 汇总', version: 1, updatedAt: '2026-01-01T00:00:00.000Z', schema: 'report' },
  { id: 'q-legacy', title: '旧查询', version: 1, updatedAt: '2025-12-31T00:00:00.000Z' },
]

const bridge = {
  templates: async (action: string, body: Record<string, unknown>) => {
    fixture.calls.push({ action, body })
    if (action === 'template-search') return { items: searchItems }
    if (action === 'template-tidy-get') return fixture.changes.length ? {
      tidy: { id: 'b1', connectionId: 'c1', sourceId: 'mysql', createdAt: '2026-01-01T00:00:00.000Z', changes: fixture.changes },
    } : { tidy: null }
    if (action === 'template-tidy-apply') {
      if (fixture.mode === 'fail') throw new Error('审批服务不可用。')
      const applied = (body.ids as string[] | undefined) || fixture.changes.map(change => change.id as string)
      if (fixture.mode === 'hold') {
        return new Promise(resolveResult => {
          fixture.release = () => {
            fixture.changes = fixture.changes.filter(change => !applied.includes(change.id as string))
            resolveResult({ applied, failed: [], remaining: fixture.changes.length })
          }
        })
      }
      if (fixture.mode === 'partial') {
        // 第一次批量审批：upd-1 成功、arc-1 失败；重试时只提交 arc-1 并让它成功，验证可重试。
        const first = fixture.calls.filter(call => call.action === 'template-tidy-apply').length === 1
        if (first) {
          fixture.changes = fixture.changes.filter(change => change.id !== 'upd-1')
          return { applied: ['upd-1'], failed: [{ id: 'arc-1', message: '归档目标已变化，请刷新后重试。' }], remaining: 1 }
        }
        fixture.changes = fixture.changes.filter(change => !applied.includes(change.id as string))
        return { applied, failed: [], remaining: fixture.changes.length }
      }
      fixture.changes = fixture.changes.filter(change => !applied.includes(change.id as string))
      return { applied, failed: [], remaining: fixture.changes.length }
    }
    if (action === 'template-tidy-reject') {
      const ids = (body.ids as string[] | undefined) || fixture.changes.map(change => change.id as string)
      fixture.changes = fixture.changes.filter(change => !ids.includes(change.id as string))
      return { applied: [], failed: [], remaining: fixture.changes.length }
    }
    return {}
  },
}

const cache = {
  schemasSnapshot: () => [{ name: 'app' }, { name: 'report' }, { name: 'empty' }],
  schemasStatus: () => ({ status: 'ready' }),
  loadSchemas: async () => undefined,
  tablesSnapshot: () => [],
  tablesStatus: () => ({ status: 'ready' }),
  loadTables: async () => undefined,
  loadTableStats: () => undefined,
  detailSnapshot: () => undefined,
  detailStatus: () => undefined,
  loadTable: async () => undefined,
  loadIndexes: async () => undefined,
  statsStatus: () => undefined,
}

const connection = { id: 'c1', name: 'mysql@local', dialect: 'mysql', environment: 'sit', live: true, generation: 'g1' }
const noop = () => undefined

function TreeScene() {
  return <div className="db-workbench" style={{ height: '100%', display: 'flex', flexDirection: 'row' }}>
    <div id="tree" style={{ width: 'min(300px, 42vw)', height: '100%', overflow: 'auto', borderRight: '1px solid var(--db-line)' }}>
      {/* 真实树样式挂在 .db-object-tree.db-conn-tree 上，直接渲染 SqlConnectionTree 会丢掉行高与缩进。 */}
      <div className="db-object-tree db-conn-tree" style={{ height: '100%' }}>
      <SqlConnectionTree
        item={connection as never}
        cache={cache as never}
        selected
        schema="app"
        search=""
        treeFocus={{ id: 'c1:schema:app' } as never}
        bridge={bridge as never}
        onPick={noop}
        onFocus={noop}
        onOpen={() => { fixture.events.push('open') }}
        onMenu={noop}
        onQueries={scope => { fixture.lastScope = scope }}
        onNewQuery={noop}
        onKnowledge={(id, action) => { fixture.lastKnowledge = { id, action } }}
      />
      </div>
    </div>
    <div id="list" style={{ flex: 1, minWidth: 0, height: '100%', overflow: 'auto' }}>
      <QueriesPage bridge={bridge as never} connection={connection as never} active schema="app"
        onOpen={noop} onNew={noop} onSimilar={noop} onArchive={noop} onInsert={noop} />
    </div>
  </div>
}

function TabsScene() {
  const [active, setActive] = useState<'app' | 'report'>('app')
  const tabs = [
    { id: 'queries:app', label: '查询 · app' },
    { id: 'queries:report', label: '查询 · report' },
  ]
  const activeId = active === 'app' ? 'queries:app' : 'queries:report'
  return <div className="db-workbench" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
    <WorkspaceTabs tabs={tabs} active={activeId} onActivate={id => setActive(id === 'queries:report' ? 'report' : 'app')} />
    <div id="pane-app" style={{ display: active === 'app' ? 'block' : 'none', flex: 1, minHeight: 0, overflow: 'auto' }}>
      <QueriesPage bridge={bridge as never} connection={connection as never} active={active === 'app'} schema="app"
        onOpen={noop} onNew={noop} onSimilar={noop} onArchive={noop} onInsert={noop} />
    </div>
    <div id="pane-report" style={{ display: active === 'report' ? 'block' : 'none', flex: 1, minHeight: 0, overflow: 'auto' }}>
      <QueriesPage bridge={bridge as never} connection={connection as never} active={active === 'report'} schema="report"
        onOpen={noop} onNew={noop} onSimilar={noop} onArchive={noop} onInsert={noop} />
    </div>
  </div>
}

function ApprovalScene() {
  return <div className="db-workbench" style={{ height: '100%' }}>
    <QueriesPage bridge={bridge as never} connection={connection as never} active schema="app"
      onOpen={noop} onNew={noop} onSimilar={noop} onArchive={noop} onInsert={noop} />
  </div>
}

Object.assign(fixture, {
  setTheme: (theme: 'light' | 'dark') => {
    setWorkbenchTheme({ paletteId: 'mist-green', mode: theme })
    document.querySelector('.db-workbench')?.classList.toggle('db-dark', theme === 'dark')
  },
})

createRoot(document.getElementById('app') as HTMLElement).render(
  scene === 'approval' ? <ApprovalScene /> : scene === 'tabs' ? <TabsScene /> : <TreeScene />,
)
