/**
 * GA-04 / GA-05 区域验收夹具入口。
 *
 * 与 scripts/ui-whole-page-acceptance.mjs 同一思路：挂载真实 DatabaseWorkspace，
 * 通过可选 bridge 接缝注入固定数据；样式注入 src/client 源文件原文，避免构建副本滞后。
 * 本文件只被 scripts/region-ga04-05/index.mjs 以 esbuild stdin 方式读取，不参与产品构建。
 */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const SOURCE_CSS = '__SOURCE_CSS__'

const INITIAL_SQL = [
  '-- 近 30 天已支付订单，按客户汇总',
  'SELECT o.customer_name, COUNT(*) AS order_count',
  'FROM business.records o',
  "WHERE o.customer_name = '林一'",
  '  AND o.amount > 100',
  'GROUP BY o.customer_name',
  'ORDER BY order_count DESC',
  'LIMIT 20',
].join('\n')

const connection = {
  id: 'fixture-mysql',
  generation: 'g1',
  name: 'MySQL · local',
  dialect: 'mysql',
  environment: 'sit',
  database: 'business',
  version: '8.4',
  live: true,
  health: 'ready',
  workbench: {
    schema: 'business',
    queryTabs: [{ id: 'query', name: '查询 1', sql: INITIAL_SQL }],
    activeTabId: 'query',
  },
}

const columns = ['order_id', 'customer_name', 'amount', 'status']
const rows = Array.from({ length: 8 }, (_, i) => [String(10001 + i), ['林一', '陈二'][i % 2], (99.5 + i * 12.25).toFixed(2), '已支付'])
const result = { columns, rows, truncated: false, elapsedMs: 18 }

/** 调用记录：功能维度只认真实派发，不看 DOM 文案。 */
const calls = { execute: [], publish: [], activate: 0 }
const resetCalls = () => { calls.execute.length = 0; calls.publish.length = 0; calls.activate = 0 }

const bridge = {
  mode: 'host',
  conversationId: 'region-ga04-05',
  connections: [connection],
  tables: () => [],
  execute: async (_target, sql) => { calls.execute.push({ kind: 'execute', sql }); return result },
  executeManual: async (_target, sql) => { calls.execute.push({ kind: 'executeManual', sql }); return result },
  listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1 }),
  activate: async () => { calls.activate += 1 },
  catalog: async (_connection, input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'business' }, { name: 'analytics' }], more: false, collectedAt: '', source: 'live' }
    if (input.kind === 'tables') return {
      items: [{ name: 'records', type: 'BASE TABLE' }, { name: 'payments', type: 'BASE TABLE' }],
      more: false, collectedAt: '', source: 'live',
    }
    if (input.kind === 'table') return {
      columns: columns.map(name => ({ name, type: name === 'amount' ? 'DECIMAL(20,4)' : 'VARCHAR(80)', comment: 'fixture' })),
      primaryKeys: ['order_id'],
      indexes: { status: 'actual', values: [] },
      constraints: { status: 'actual', values: [] },
      collectedAt: '', source: 'live',
    }
    return { items: [], more: false, collectedAt: '', source: 'live' }
  },
  /** 模板/查询：search 列表、get 详情、preview 解析名、publish 落库（真实记录 payload）。 */
  templates: async (kind, payload) => {
    if (kind === 'template-search') return {
      items: [
        { id: 'tpl-1', title: '按客户汇总订单', summary: '近 30 天已支付订单', originalSql: 'SELECT COUNT(*) AS total FROM business.records' },
        { id: 'tpl-2', title: '今日活跃客户', summary: '', originalSql: 'SELECT DISTINCT customer_name FROM business.records' },
      ],
    }
    if (kind === 'template-get') {
      const map = {
        'tpl-1': { id: 'tpl-1', title: '按客户汇总订单', summary: '', originalSql: 'SELECT COUNT(*) AS total FROM business.records' },
        'tpl-2': { id: 'tpl-2', title: '今日活跃客户', summary: '', originalSql: 'SELECT DISTINCT customer_name FROM business.records' },
      }
      return map[payload?.id] || { id: payload?.id, title: '模板', summary: '', originalSql: 'SELECT 1' }
    }
    if (kind === 'template-preview') return { generatedTitle: 'fixture-query', generatedBase: 'fixture-query', similar: [] }
    if (kind === 'template-publish') {
      calls.publish.push(payload)
      return { id: 'q-new', title: payload?.title || 'fixture-query', version: 1 }
    }
    return {}
  },
  browse: async () => ({ ...result, generatedSql: 'SELECT * FROM business.records LIMIT 20', warning: '' }),
  maintenance: async () => ({
    source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
    primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [],
    columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
  }),
}

// 编辑器/选择器在运行时会拿到不同的 cache 实例，这里只要求 bridge 的 catalog 可用。
let sourceStyle
function installSourceCss() {
  if (!sourceStyle) { sourceStyle = document.createElement('style'); sourceStyle.dataset.regionGa0405SourceCss = 'true' }
  sourceStyle.textContent = SOURCE_CSS
  document.head.appendChild(sourceStyle)
}

let root
function mount() {
  resetCalls()
  if (root) { root.unmount(); root = null }
  const container = document.getElementById('app')
  container.innerHTML = ''
  root = createRoot(container)
  root.render(React.createElement(DatabaseWorkspace, { conversationId: 'region-ga04-05', bridge }))
  requestAnimationFrame(() => requestAnimationFrame(installSourceCss))
}

window.fixture = {
  mount,
  installSourceCss,
  setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
  calls: () => JSON.parse(JSON.stringify(calls)),
  resetCalls,
  editorText: () => document.querySelector('.db-editor .cm-content')?.innerText ?? '',
}

mount()
