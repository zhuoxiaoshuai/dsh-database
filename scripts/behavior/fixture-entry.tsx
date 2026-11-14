/**
 * 行为验收套件专用夹具入口（spec §3.1：scripts/behavior/fixture-entry.tsx）。
 *
 * 与区域脚本同一思路：挂载真实 DatabaseWorkspace，用可选 bridge 接缝注入固定数据。
 * 只被 scripts/ui-behavior.mjs 以 esbuild stdin 方式读取，不参与产品构建。
 *
 * 额外接缝（仅供行为套件使用，均为页面级开关，不改产品代码）：
 * - window.__blockMaintenance：维护能力检查返回 canEnable=false，用于 GA-09 不可维护态
 * - window.__rejectActivate：点击连接时抛错，用于触发 toast（GA-L-R1）
 * - window.__behavior：只读探针，断言优先读真实 DOM / 真实事件，探针只做交叉校验
 */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const SOURCE_CSS = '__SOURCE_CSS__'
const ACTIVATE_FAILURE_TEXT = '无法保存当前连接：凭证读取失败。'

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
// 8 行：4 行「林一」、4 行「陈二」 → 查找「林一」的命中格数可精确预测为 4。
const rows = Array.from({ length: 8 }, (_, i) => [String(10001 + i), ['林一', '陈二'][i % 2], (99.5 + i * 12.25).toFixed(2), '已支付'])
const result = { columns, rows, truncated: false, elapsedMs: 18 }

const BLOCKED_REASON = '结果不含主键，无法定位要修改的行。'

const calls = { execute: 0 }
window.__executeCalls = 0

const bridge = {
  mode: 'host',
  conversationId: 'behavior',
  connections: [connection],
  tables: () => [],
  execute: async () => { calls.execute += 1; window.__executeCalls = calls.execute; return result },
  executeManual: async () => { calls.execute += 1; window.__executeCalls = calls.execute; return result },
  listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1 }),
  activate: async () => { if (window.__rejectActivate) throw new Error(ACTIVATE_FAILURE_TEXT) },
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
  templates: async (kind, payload) => {
    if (kind === 'template-search') return {
      items: [
        { id: 'tpl-1', title: '按客户汇总订单', summary: '近 30 天已支付订单', originalSql: 'SELECT COUNT(*) AS total FROM business.records' },
        { id: 'tpl-2', title: '今日活跃客户', summary: '', originalSql: 'SELECT DISTINCT customer_name FROM business.records' },
      ],
    }
    if (kind === 'template-get') return {
      id: payload?.id,
      title: payload?.id === 'tpl-2' ? '今日活跃客户' : '按客户汇总订单',
      summary: '',
      originalSql: 'SELECT COUNT(*) AS total FROM business.records',
    }
    if (kind === 'template-preview') return { generatedTitle: 'fixture-query', generatedBase: 'fixture-query', similar: [] }
    if (kind === 'template-publish') return { id: 'q-new', title: payload?.title || 'fixture-query', version: 1 }
    return {}
  },
  browse: async () => ({ ...result, generatedSql: 'SELECT * FROM business.records LIMIT 20', warning: '' }),
  maintenance: async (_connection, input) => {
    // capability / enable 两种入参形状不同：enable 必须回 {enabled}，否则维护开关点完不翻转。
    if (input && input.kind === 'enable') return { enabled: Boolean(input.enabled) }
    if (input && input.kind === 'capability') {
      if (window.__blockMaintenance) return {
        id: 'fixture-blocked', source: 'query', canEnable: false, canInsert: false, canUpdate: false, canDelete: false,
        primaryKeys: [], resultPrimaryKeys: [], identityColumns: [], reason: BLOCKED_REASON,
        columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: false })),
      }
      return {
        id: 'fixture-capability', source: 'query', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
        primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [], reason: '',
        columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
      }
    }
    return {
      source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
      primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [],
      columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
    }
  },
}

let sourceStyle
function installSourceCss() {
  if (!sourceStyle) { sourceStyle = document.createElement('style'); sourceStyle.dataset.behaviorSourceCss = 'true' }
  sourceStyle.textContent = SOURCE_CSS
  document.head.appendChild(sourceStyle)
}

let root
function mount() {
  calls.execute = 0
  window.__executeCalls = 0
  if (root) { root.unmount(); root = null }
  const container = document.getElementById('app')
  container.innerHTML = ''
  root = createRoot(container)
  root.render(React.createElement(DatabaseWorkspace, { conversationId: 'behavior', bridge }))
  requestAnimationFrame(() => requestAnimationFrame(installSourceCss))
}

/** 只读探针：断言仍以真实 DOM / 事件为准，这里用于交叉校验与减少重复查询。 */
window.__behavior = {
  resultRows: () => document.querySelectorAll('.db-query-result-grid tbody tr').length,
  resultFrames: () => document.querySelectorAll('.db-query-result-frame').length,
  executeCalls: () => window.__executeCalls,
  search: () => {
    const input = document.querySelector('.db-grid-search-input')
    return {
      visible: !!document.querySelector('.db-grid-search'),
      value: input ? input.value : null,
      focused: document.activeElement === input,
    }
  },
  maintenanceToggle: () => {
    const button = document.querySelector('.db-maintenance-toggle')
    if (!button) return null
    const reason = button.querySelector('.db-maintenance-reason')
    return {
      ariaDisabled: button.getAttribute('aria-disabled'),
      ariaPressed: button.getAttribute('aria-pressed'),
      label: (button.textContent || '').trim(),
      title: button.getAttribute('title'),
      reasonVisible: reason ? reason.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : false,
    }
  },
}

window.fixture = {
  mount,
  installSourceCss,
  setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
  setBlockMaintenance: value => { window.__blockMaintenance = value },
  setRejectActivate: value => { window.__rejectActivate = value },
  executeCalls: () => window.__executeCalls,
}

mount()
