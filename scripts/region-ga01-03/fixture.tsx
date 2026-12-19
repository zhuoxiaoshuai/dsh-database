/**
 * GA-01/02/03 区域验收夹具。
 *
 * 约束：挂载真实 DatabaseWorkspace、真实 src/client/style.css 与 theme.css；
 * 只通过 bridge 接缝注入数据，不改动产品源码与现有验收脚本。
 */
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from '../../src/client/workspace/shell/database-workspace.tsx'
import { WorkspaceTabs, type WorkspaceTab } from '../../src/client/workspace/parts/layout/workspace-tabs.tsx'
import { setWorkbenchTheme } from '../../src/client/workspace/parts/theme/workbench-theme.ts'
import SOURCE_CSS from 'virtual:source-css'

type TabSeed = { id: string; name: string; sql: string }
type FixtureOptions = { tabs?: 'few' | 'many' }

const SQL = 'SELECT 1 AS fixture'
const FOLDER = { id: 'folder-prod', name: '生产环境' }

/** 桌面/窄屏两种页签数量：few 用于无溢出基线，many 用于溢出场景。 */
function tabsFor(mode: 'few' | 'many'): TabSeed[] {
  if (mode === 'few') return [
    { id: 'tab-1', name: 'SQL 1', sql: SQL },
    { id: 'tab-2', name: 'SQL 2', sql: SQL },
  ]
  return Array.from({ length: 8 }, (_, index) => ({
    id: `tab-${index + 1}`,
    name: index === 0 ? 'SQL 1' : `月度销售汇总与渠道复购率分析 2026 年 11 月第 ${String(index + 1).padStart(2, '0')} 批`,
    sql: SQL,
  }))
}

/** 连接夹具：一条在线 MySQL（展开 schema 树），一条离线 Oracle（状态点对照）。 */
function buildConnections(tabs: TabSeed[]) {
  return [
    {
      id: 'conn-mysql', generation: 'g1', name: 'MySQL · 生产订单库（华东一区只读副本）', dialect: 'mysql',
      environment: 'sit', database: 'business', version: '8.4', live: true, health: 'ready', folderId: FOLDER.id,
      workbench: { schema: 'business', queryTabs: tabs, activeTabId: tabs[0].id },
    },
    {
      id: 'conn-oracle', generation: 'g2', name: 'Oracle · 归档库', dialect: 'oracle',
      environment: 'prod', database: 'archive', version: '19c', live: false, health: 'idle',
    },
  ]
}

const TABLES = [
  ...Array.from({ length: 40 }, (_, i) => ({ name: `orders_${String(i + 1).padStart(2, '0')}`, type: 'BASE TABLE' })),
  ...Array.from({ length: 15 }, (_, i) => ({ name: `payments_${String(i + 1).padStart(2, '0')}`, type: 'BASE TABLE' })),
  ...Array.from({ length: 5 }, (_, i) => ({ name: `customers_${String(i + 1).padStart(2, '0')}`, type: 'BASE TABLE' })),
  { name: 'v_orders_daily', type: 'VIEW' },
  { name: 'v_customer_ltv', type: 'VIEW' },
]

function catalogReply(input: { kind?: string; schema?: string }) {
  const empty = { items: [], more: false, collectedAt: '2026-11-14 09:00:00', source: 'live' }
  if (input.kind === 'schemas') return { ...empty, items: [{ name: 'business' }, { name: 'analytics' }, { name: 'archive' }] }
  if (input.kind === 'tables') {
    const items = input.schema === 'business' ? TABLES : input.schema === 'analytics' ? TABLES.slice(0, 3) : [{ name: 'orders_01', type: 'BASE TABLE' }]
    return { ...empty, items }
  }
  return empty
}

let sourceStyle: HTMLStyleElement | undefined
/** 源样式永远压到 head 末尾：DatabaseWorkspace 会重置成生成副本，同级选择器下后者胜出。 */
function installSourceCss(): void {
  if (!sourceStyle) { sourceStyle = document.createElement('style'); sourceStyle.dataset.regionSourceCss = 'true' }
  sourceStyle.textContent = SOURCE_CSS
  document.head.appendChild(sourceStyle)
}

let root: ReturnType<typeof createRoot> | undefined
let probeRoot: ReturnType<typeof createRoot> | undefined
let current: { connections: ReturnType<typeof buildConnections> } = { connections: buildConnections(tabsFor('few')) }
let revision = 1

function snapshotOf() {
  return { connections: current.connections, folders: [FOLDER], lastActiveId: 'conn-mysql', passwordStorage: true, revision }
}

const bridge = {
  mode: 'host',
  conversationId: 'region-ga',
  listWorkspace: async () => snapshotOf(),
  organizeWorkspace: async (payload: { folders: { id: string; name: string }[]; connections: { id: string; folderId?: string }[] }) => {
    const folderOf = new Map(payload.connections.map(row => [row.id, row.folderId]))
    current.connections = current.connections.map(row => ({ ...row, folderId: folderOf.get(row.id) })) as typeof current.connections
    revision += 1
    return { ...snapshotOf(), folders: payload.folders.length ? payload.folders : [FOLDER] }
  },
  activate: async () => true,
  templates: async () => ({ items: [] }),
  catalog: async (_connection: unknown, input: { kind?: string; schema?: string }) => catalogReply(input),
  execute: async () => ({ columns: ['fixture'], rows: [['1']], truncated: false, elapsedMs: 1 }),
  executeManual: async () => ({ columns: ['fixture'], rows: [['1']], truncated: false, elapsedMs: 1 }),
  browse: async () => ({ columns: ['fixture'], rows: [['1']], truncated: false, elapsedMs: 1, generatedSql: SQL, warning: '' }),
}

function mount(options: FixtureOptions = {}): void {
  const tabs = tabsFor(options.tabs ?? 'few')
  current = { connections: buildConnections(tabs) }
  if (root) root.unmount()
  const container = document.getElementById('app')!
  container.innerHTML = ''
  root = createRoot(container)
  root.render(React.createElement(DatabaseWorkspace, { conversationId: 'region-ga', bridge }))
  window.setTimeout(installSourceCss, 0)
}

/** 脏点探针：真实 WorkspaceTabs + 真实样式，单独覆盖 dirty 与关闭位可见性。 */
function Probe(): React.ReactElement {
  const [tabs, setTabs] = useState<WorkspaceTab[]>([
    { id: 'p1', label: '月度销售汇总', title: '月度销售汇总', closable: true, dirty: true },
    { id: 'p2', label: 'SQL 2', title: 'SQL 2', closable: true },
    { id: 'p3', label: '客户复购率与渠道结构分析 2026 年 11 月', title: '客户复购率与渠道结构分析 2026 年 11 月', closable: true, dirty: true },
  ])
  const [active, setActive] = useState('p1')
  return <WorkspaceTabs tabs={tabs} active={active} onActivate={setActive} onClose={id => setTabs(prev => prev.filter(tab => tab.id !== id))} />
}

function showProbe(visible: boolean): void {
  let host = document.getElementById('tab-probe')
  if (!host) {
    host = document.createElement('div')
    host.id = 'tab-probe'
    document.body.appendChild(host)
  }
  host.style.display = visible ? 'block' : 'none'
  if (!visible) return
  const main = document.querySelector('.db-workbench')
  const computed = main ? getComputedStyle(main) : undefined
  const vars: Record<string, string> = {}
  if (computed) for (const name of Array.from(computed)) if (name.startsWith('--db-')) vars[name] = computed.getPropertyValue(name)
  const dark = main?.classList.contains('db-dark') ? 'db-dark' : ''
  // 每次显示都按当前主题重渲染，避免 light 探针残留在 dark 测量中。
  if (!probeRoot) probeRoot = createRoot(host)
  probeRoot.render(<div className={`db-workbench ${dark}`} data-db-scheme={main?.getAttribute('data-db-scheme') || undefined}
    style={{ ...vars, position: 'fixed', left: 0, top: 0, width: 760, height: 26, zIndex: 99999, overflow: 'visible' } as React.CSSProperties}>
    <Probe />
  </div>)
  window.setTimeout(installSourceCss, 0)
}

const fixture = {
  mount,
  installSourceCss,
  showProbe,
  setTheme: (mode: 'light' | 'dark') => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
  labels: () => Array.from(document.querySelectorAll('.db-query-tab .db-task-label')).map(node => node.textContent || ''),
}

mount({ tabs: 'few' })
;(window as unknown as { fixture: typeof fixture }).fixture = fixture
