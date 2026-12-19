import React from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from '../../../src/client/workspace/shell/database-workspace.tsx'
import { setWorkbenchTheme } from '../../../src/client/workspace/parts/theme/workbench-theme.ts'
import { ACTIVATE_FAILURE_TEXT } from '../../lib/acceptance-shared.mjs'

const connection = {
  id: 'fixture-mysql', generation: 'g1', name: 'MySQL · local', dialect: 'mysql', environment: 'sit',
  database: 'business', version: '8.4', live: true, health: 'ready',
  workbench: {
    schema: 'business',
    queryTabs: [{ id: 'query', name: '查询 1', sql: 'SELECT order_id, customer, amount, status FROM business.records LIMIT 20' }],
    activeTabId: 'query',
  },
}
const columns = ['order_id', 'customer', 'amount', 'status']
const rows = Array.from({ length: 12 }, (_, i) => [
  String(10001 + i), ['林一', '陈二', '赵三'][i % 3], (99.5 + i * 37.25).toFixed(2), ['待支付', '已支付', '已完成'][i % 3],
])
const result = { columns, rows, truncated: false, elapsedMs: 18 }

const bridge = {
  mode: 'host',
  conversationId: 'ga12',
  connections: [connection],
  tables: () => [],
  execute: async () => result,
  executeManual: async () => result,
  listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1 }),
  templates: async () => ({ items: [] }),
  activate: async () => {
    if ((window as unknown as { __rejectActivate?: boolean }).__rejectActivate) throw new Error(ACTIVATE_FAILURE_TEXT)
  },
  catalog: async (_connection: unknown, input: { kind: string }) => {
    if (input.kind === 'schemas') return { items: [{ name: 'business' }], more: false, collectedAt: '', source: 'live' }
    if (input.kind === 'tables') return { items: [{ name: 'records', type: 'BASE TABLE' }], more: false, collectedAt: '', source: 'live' }
    if (input.kind === 'table') return {
      columns: columns.map(name => ({ name, type: 'VARCHAR(80)', comment: 'fixture column' })),
      primaryKeys: ['order_id'],
      indexes: { status: 'actual', values: [] },
      constraints: { status: 'actual', values: [] },
      collectedAt: '', source: 'live',
    }
    return { items: [], more: false, collectedAt: '', source: 'live' }
  },
  browse: async () => ({ ...result, generatedSql: 'SELECT * FROM business.records LIMIT 20', warning: '' }),
  maintenance: async () => ({
    source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
    primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [],
    columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
  }),
}

let sourceStyle: HTMLStyleElement | undefined
async function installSourceCss() {
  if (!sourceStyle) {
    sourceStyle = document.createElement('style')
    sourceStyle.dataset.regionGa12SourceCss = 'true'
    sourceStyle.textContent = await fetch('/fixture.css').then(response => response.text())
  }
  document.head.appendChild(sourceStyle)
}

let root: ReturnType<typeof createRoot> | undefined
function mount() {
  if (root) { root.unmount(); root = undefined }
  const container = document.getElementById('app') as HTMLElement
  container.innerHTML = ''
  root = createRoot(container)
  root.render(React.createElement(DatabaseWorkspace, { conversationId: 'ga12', bridge: bridge as never }))
  requestAnimationFrame(() => requestAnimationFrame(() => { void installSourceCss() }))
}

;(window as unknown as { fixture: Record<string, unknown> }).fixture = {
  mount,
  installSourceCss,
  setTheme: (mode: 'light' | 'dark') => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
  setRejectActivate: (value: boolean) => { (window as unknown as { __rejectActivate?: boolean }).__rejectActivate = value },
}

mount()
