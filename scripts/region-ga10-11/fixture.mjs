/**
 * GA-10 / GA-11 独立验收夹具：真实 DatabaseWorkspace + 真实 src/client/style.css。
 * 只读 src/，不改任何现有脚本；构建产物与截图全部落在临时目录或 regions/ 下。
 */
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { startFixtureServer } from '../lib/fixture-server.mjs'

const SQL_TEXT = 'SELECT order_id, customer, amount, status, note, payload FROM business.records LIMIT 20'
const LONG_JSON = JSON.stringify({ orderId: 10001, channel: 'web', tags: ['fixture', 'long'], remark: '这是一段用于验证字段详情 JSON 视图的长文本。' })
const LONG_XML = '<order id="10001"><channel>web</channel><items><item sku="A-1">示例商品</item><item sku="B-2">示例商品二</item></items></order>'

function fixtureSource(sourceCss) {
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const SOURCE_CSS = ${JSON.stringify(sourceCss)}
const SQL_TEXT = ${JSON.stringify(SQL_TEXT)}
const rows = Array.from({ length: 12 }, (_, i) => [
  String(10001 + i),
  ['林一', '陈二', '赵三', '钱四'][i % 4],
  (99.5 + i * 37.25).toFixed(2),
  ['待支付', '已支付', '已发货', '已完成'][i % 4],
  i === 0 ? ${JSON.stringify(LONG_JSON)} : '正常备注' + i,
  i === 0 ? ${JSON.stringify(LONG_XML)} : '<row/>',
])
const columns = ['order_id', 'customer', 'amount', 'status', 'note', 'payload']
const result = {
  columns, rows, truncated: false, elapsedMs: 23,
  sqlSource: {
    dialect: 'mysql',
    singleTable: { schema: 'business', table: 'records' },
    columns: columns.map(column => ({ schema: 'business', table: 'records', column })),
  },
}
const tableColumns = columns.map(name => ({
  name,
  type: name === 'amount' ? 'DECIMAL(20,4)' : name === 'payload' ? 'TEXT' : 'VARCHAR(80)',
  nullable: name !== 'order_id',
  comment: name === 'note' ? '订单备注：用于验证注释区三行滚动。'.repeat(4) : 'fixture column',
}))
const connection = {
  id: 'fixture-mysql', generation: 'g1', name: 'MySQL · local', dialect: 'mysql', environment: 'sit',
  database: 'business', version: '8.4', live: true, health: 'ready',
  workbench: {
    schema: 'business',
    queryTabs: [{ id: 'query', name: '查询 1', sql: SQL_TEXT }],
    activeTabId: 'query',
  },
}
const maintenanceCalls = []
const executeCalls = []
const bridge = {
  mode: 'host', conversationId: 'ga10-11', connections: [connection], tables: () => [],
  execute: async () => { executeCalls.push({ kind: 'execute' }); return result },
  executeManual: async (_input, text) => { executeCalls.push({ kind: 'executeManual', text }); return result },
  listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: 'fixture-mysql', passwordStorage: true, revision: 1 }),
  templates: async () => ({ items: [] }),
  activate: async () => {},
  catalog: async (_connection, input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'business' }], more: false, collectedAt: '', source: 'live' }
    if (input.kind === 'tables') return { items: [{ name: 'records', type: 'BASE TABLE' }, { name: 'payments', type: 'BASE TABLE' }], more: false, collectedAt: '', source: 'live' }
    if (input.kind === 'table') return {
      columns: tableColumns,
      primaryKeys: ['order_id'],
      indexes: { status: 'actual', values: [{ name: 'PRIMARY', unique: true, type: 'BTREE', columns: ['order_id'] }] },
      constraints: { status: 'actual', values: [] },
      comment: '订单主表',
      collectedAt: '', source: 'live',
    }
    if (input.kind === 'tableStats') return { items: [{ name: 'records', engine: 'InnoDB', estimatedRows: 33121, dataBytes: 13002342, updatedAt: '2026-11-02T08:00:00Z' }], collectedAt: '', source: 'live' }
    return { items: [], more: false, collectedAt: '', source: 'live' }
  },
  browse: async () => ({ ...result, generatedSql: SQL_TEXT, warning: '' }),
  maintenance: async (_connection, input) => {
    maintenanceCalls.push(JSON.parse(JSON.stringify(input)))
    if (input.kind === 'capability') {
      if (window.__capMode === 'deny') return {
        source: 'query', canEnable: false, canInsert: false, canUpdate: false, canDelete: false,
        reason: '当前连接为只读，无法修改数据。', primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'],
        identityColumns: ['order_id'], insertColumns: [], updateColumns: [], columns: [],
      }
      return {
        source: 'query', schema: 'business', table: 'records',
        canEnable: true, canInsert: true, canUpdate: true, canDelete: true, reason: '',
        primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: ['order_id'],
        insertColumns: columns.filter(name => name !== 'order_id'),
        updateColumns: columns.filter(name => name !== 'order_id'),
        columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
      }
    }
    if (input.kind === 'enable') return { enabled: !!input.enabled }
    if (input.kind === 'preview') return { id: 'preview-1', sql: 'UPDATE \`records\` SET ? = ? WHERE \`order_id\` = ?', params: ['preview'], executionId: 'exec-1' }
    if (input.kind === 'execute') return { status: 'success' }
    return {}
  },
}
let sourceStyle
function applySourceCss() {
  if (!sourceStyle || !sourceStyle.isConnected) {
    sourceStyle = document.createElement('style')
    sourceStyle.dataset.gaSourceCss = ''
    sourceStyle.textContent = SOURCE_CSS
  }
  document.head.appendChild(sourceStyle)
}
const container = document.getElementById('app')
const root = createRoot(container)
root.render(React.createElement(DatabaseWorkspace, { conversationId: 'ga10-11', bridge }))
requestAnimationFrame(() => requestAnimationFrame(applySourceCss))

window.fixture = {
  SQL_TEXT,
  setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
  installSourceCss: applySourceCss,
  setCapMode: mode => { window.__capMode = mode },
  maintenanceCalls: () => JSON.parse(JSON.stringify(maintenanceCalls)),
  executeCalls: () => JSON.parse(JSON.stringify(executeCalls)),
  clearCalls: () => { maintenanceCalls.length = 0; executeCalls.length = 0 },
}
`
}

export async function startFixture() {
  const outdir = resolve(tmpdir(), `ga10-11-${process.pid}-${Date.now()}`)
  await mkdir(outdir, { recursive: true })
  const css = `${await readFile('src/client/theme.css', 'utf8')}\n${await readFile('src/client/style.css', 'utf8')}`
  await build({
    stdin: {
      contents: fixtureSource(css),
      loader: 'tsx',
      resolveDir: resolve('.'),
      sourcefile: 'ga10-11-fixture.tsx',
    },
    bundle: true,
    format: 'esm',
    outdir,
    entryNames: 'fixture',
    assetNames: 'fixture',
    logLevel: 'error',
  })
  await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
  const server = await startFixtureServer(outdir)
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/`,
    close: async () => { await new Promise(done => server.close(done)) },
  }
}
