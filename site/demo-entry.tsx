/**
 * 静态演示入口：挂载真实 DatabaseWorkspace，用固定数据桥替代 Host 接口。
 * 只在浏览器内运行，不发起任何网络请求；数据来自 preview/fixture.ts。
 */
import '../src/client/runtime-compat.ts'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from '../src/client/workspace/shell/database-workspace.tsx'
import { selectTable, type Connection, type Table, type WorkspaceBridge } from '../src/shared/workbench.ts'
import { connections as fixtureConnections, previewBridge } from '../preview/fixture.ts'

const INITIAL_SQL = '-- 演示数据：点左侧表名可生成查询，或直接运行\nSELECT * FROM orders;'

const connections: Connection[] = fixtureConnections.map((connection, index) => ({
  ...connection,
  generation: `demo-g${index + 1}`,
  live: true,
  health: 'ready',
  workbench: {
    schema: connection.database,
    queryTabs: [{ id: 'query', name: '查询 1', sql: INITIAL_SQL }],
    activeTabId: 'query',
  },
}))

const demoTable = (connection: Connection, name: string): Table | undefined =>
  previewBridge.tables(connection).find(table => table.name.toLowerCase() === name.toLowerCase())

async function runQuery(connection: Connection, sql: string, signal: AbortSignal) {
  try {
    return await previewBridge.execute(connection, sql, signal)
  } catch (error) {
    if (signal.aborted) throw error
    // 自定义 SQL 也返回固定结果，让访客可以自由编辑并看到网格反馈。
    const table = previewBridge.tables(connection)[0]
    const result = await previewBridge.execute(connection, selectTable(connection, table), signal)
    return { ...result, message: '演示模式返回固定数据，未连接真实数据库' }
  }
}

const bridge: WorkspaceBridge = {
  mode: 'preview',
  conversationId: 'static-demo',
  connections,
  tables: connection => previewBridge.tables(connection),
  execute: runQuery,
  executeManual: runQuery,
  listWorkspace: async () => ({
    connections,
    folders: [],
    lastActiveId: connections[0]?.id,
    passwordStorage: false,
    revision: 1,
  }),
  activate: async () => {},
  catalog: async (connection, input) => {
    const tables = previewBridge.tables(connection)
    if (input.kind === 'schemas') {
      return { items: [{ name: connection.database || 'demo' }], more: false, collectedAt: '', source: 'live' }
    }
    if (input.kind === 'tables') {
      return {
        items: tables.map(table => ({ name: table.name, type: 'BASE TABLE', comment: table.comment })),
        more: false, collectedAt: '', source: 'live',
      }
    }
    if (input.kind === 'table') {
      const table = demoTable(connection, input.table || '') || tables[0]
      return {
        columns: table.columns.map(column => ({ ...column })),
        primaryKeys: table.columns.filter(column => column.key === 'PK').map(column => column.name),
        indexes: { status: 'actual', values: [] },
        constraints: { status: 'actual', values: [] },
        collectedAt: '', source: 'live',
      }
    }
    return { items: [], more: false, collectedAt: '', source: 'live' }
  },
  browse: async (connection, input) => {
    const table = demoTable(connection, input.table) || previewBridge.tables(connection)[0]
    const result = await previewBridge.execute(connection, selectTable(connection, table), new AbortController().signal)
    return { ...result, generatedSql: selectTable(connection, table), warning: '' }
  },
  templates: async (kind, payload) => {
    if (kind === 'template-search') {
      return {
        items: [
          { id: 'tpl-orders', title: '订单明细查询', summary: '订单主表固定演示数据', originalSql: 'SELECT * FROM orders;' },
          { id: 'tpl-customers', title: '客户脱敏视图', summary: '敏感字段已脱敏', originalSql: 'SELECT * FROM customers;' },
        ],
      }
    }
    if (kind === 'template-get') {
      return {
        id: payload?.id,
        title: payload?.id === 'tpl-customers' ? '客户脱敏视图' : '订单明细查询',
        summary: '演示模板',
        originalSql: payload?.id === 'tpl-customers' ? 'SELECT * FROM customers;' : 'SELECT * FROM orders;',
      }
    }
    if (kind === 'template-preview') return { generatedTitle: 'demo-query', generatedBase: 'demo-query', similar: [] }
    return {}
  },
  maintenance: async (_connection, input) => {
    if (input && input.kind === 'enable') return { enabled: false }
    return {
      source: 'query', canEnable: false, canInsert: false, canUpdate: false, canDelete: false,
      primaryKeys: [], resultPrimaryKeys: [], identityColumns: [],
      reason: '演示模式为只读；安装插件后可在 SIT 环境预览并确认写入。',
      columns: [],
    }
  },
}

function setDemoTheme(dark: boolean): void {
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  if (dark) document.body.setAttribute('data-ds-dark-theme', '')
  else document.body.removeAttribute('data-ds-dark-theme')
  for (const id of ['demo-dark', 'demo-light']) {
    const button = document.getElementById(id)
    if (button) button.setAttribute('aria-pressed', String((id === 'demo-dark') === dark))
  }
}

document.getElementById('demo-dark')?.addEventListener('click', () => setDemoTheme(true))
document.getElementById('demo-light')?.addEventListener('click', () => setDemoTheme(false))
setDemoTheme(true)

const host = document.getElementById('app')
if (host) {
  createRoot(host).render(React.createElement(DatabaseWorkspace, { conversationId: 'static-demo', bridge, preview: true }))
}
