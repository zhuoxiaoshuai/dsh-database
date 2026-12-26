import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 对象列表右栏三页签验收：默认表详情、字段详情弹窗、按需建表语句、刷新/复制、切换对象、窄抽屉与权限/视图门禁。
const outdir = resolve('artifacts/ui/object-detail-tabs')
const keepArtifacts = process.env.KEEP_UI_ARTIFACTS === '1'
await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'object-detail-tabs-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useEffect, useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { SchemaCache } from './src/client/schema/schema-cache.ts'
      import { ObjectHome } from './src/client/object-home.tsx'
      import { ObjectWorkspace } from './src/client/object-workspace.tsx'
      import './src/client/style.css'

      const params = new URLSearchParams(location.search)
      const viewMode = params.get('view') === '1'
      const readonly = params.get('readonly') === '1'
      const ddlMode = params.get('ddl') || ''
      const detailError = params.get('detail') === 'error'
      const dropMode = params.get('drop') || ''
      const renameMode = params.get('rename') || ''
      const commentMode = params.get('comment') || ''
      const sqlite = params.get('sqlite') === '1'
      const width = Number(params.get('w') || 1140)
      const collectedAt = '2026-12-21T00:00:00Z'
      const indexes = [
        { name: 'PRIMARY', columns: ['id'], unique: true },
        { name: 'uni_order_no', columns: ['order_no'], unique: true },
        { name: 'idx_customer', columns: ['customer_id'], unique: false },
      ]
      const constraints = [{ name: 'PRIMARY', type: 'primary', columns: ['id'] }]
      const customerColumns = [
        { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment', defaultValue: null, comment: '客户主键' },
        { name: 'name', type: 'varchar(64)', nullable: 'NO', defaultValue: null, comment: '客户名称' },
        { name: 'email', type: 'varchar(128)', nullable: 'YES', key: 'UNI', defaultValue: null, comment: '邮箱' },
        { name: 'created_at', type: 'datetime', nullable: 'NO', defaultValue: 'CURRENT_TIMESTAMP', comment: '创建时间' },
      ]
      let remarkComment = '订单备注'
      const orderColumns = () => [
        { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment', defaultValue: null, comment: '订单主键' },
        { name: 'order_no', type: 'varchar(32)', nullable: 'NO', defaultValue: null, comment: '订单编号' },
        { name: 'customer_id', type: 'bigint', nullable: 'NO', key: 'MUL', defaultValue: null, comment: '客户编号' },
        { name: 'amount', type: 'decimal(12,2)', nullable: 'NO', defaultValue: '0.00', comment: '订单金额' },
        { name: 'remark', type: 'varchar(128)', nullable: 'YES', defaultValue: null, comment: remarkComment },
        { name: 'created_at', type: 'datetime', nullable: 'NO', defaultValue: 'CURRENT_TIMESTAMP', comment: '创建时间' },
        { name: 'paid_at', type: 'datetime', nullable: 'YES', defaultValue: null, comment: '支付时间' },
      ]
      const ddlFor = (table: string) => {
        const row = tables.find(item => item.name === table)
        const suffix = row?.comment ? ' COMMENT=' + quote(row.comment) : ''
        return table === 'customers'
          ? 'CREATE TABLE \`customers\` (\\n  \`id\` bigint NOT NULL AUTO_INCREMENT,\\n  \`name\` varchar(64) NOT NULL,\\n  \`email\` varchar(128) DEFAULT NULL,\\n  PRIMARY KEY (\`id\`),\\n  UNIQUE KEY \`uni_email\` (\`email\`)\\n) ENGINE=InnoDB' + suffix + ';'
          : 'CREATE TABLE \`' + table + '\` (\\n  \`id\` bigint NOT NULL AUTO_INCREMENT,\\n  \`order_no\` varchar(32) NOT NULL,\\n  \`customer_id\` bigint NOT NULL,\\n  \`amount\` decimal(12,2) NOT NULL DEFAULT 0.00,\\n  \`remark\` varchar(128) DEFAULT NULL COMMENT \\'' + remarkComment + '\\',\\n  PRIMARY KEY (\`id\`),\\n  UNIQUE KEY \`uni_order_no\` (\`order_no\`)\\n) ENGINE=InnoDB' + suffix + ';'
      }
      const tableData = (table: string) => table === 'customers'
        ? { columns: customerColumns, indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys: ['id'] }
        : { columns: orderColumns(), indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys: ['id'] }
      const keysPayload = (table: string) => table === 'customers'
        ? { columns: customerColumns, indexes: { status: 'actual', values: [{ name: 'PRIMARY', columns: ['id'], unique: true }] }, constraints: { status: 'actual', values: [{ name: 'PRIMARY', type: 'primary', columns: ['id'] }] }, primaryKeys: ['id'], detailScope: 'keys' }
        : { columns: orderColumns(), indexes: { status: 'actual', values: indexes }, constraints: { status: 'actual', values: constraints }, primaryKeys: ['id'], detailScope: 'keys' }
      const tables: any[] = [
        { name: 'orders', kind: 'TABLE', comment: '订单主表', dataBytes: 25794969, indexBytes: 6815744, engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', estimatedRows: 128430, autoIncrement: 128431, createdAt: '2026-11-02T02:18:22Z', updatedAt: '2026-12-20T08:30:00Z' },
        { name: 'customers', kind: 'TABLE', comment: '客户主表', dataBytes: 1048576, indexBytes: 262144, engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', estimatedRows: 2048, autoIncrement: 2049, createdAt: '2026-10-01T02:00:00Z', updatedAt: '2026-12-19T08:30:00Z' },
      ]
      const calls = { catalog: [] as any[], maintenance: [] as any[], opened: [] as any[], notice: [] as any[] }
      ;(window as any).__calls = calls
      const plans = new Map<string, { table: string; operations: any[]; steps: any[] }>()
      let previewSeq = 0
      let pendingRemark = ''
      const quote = (value: string) => "'" + String(value).replaceAll("'", "''") + "'"
      const makeSteps = (operations: any[], targetTable: string, targetSchema: string) => operations.map((op: any) => {
        if (op.kind === 'createTable') {
          const columns = (op.columns || []).map((column: any) => '  \`' + column.name + '\` ' + column.type + (column.nullable ? ' NULL' : ' NOT NULL') + (column.identity ? ' AUTO_INCREMENT' : '') + (column.comment ? ' COMMENT ' + quote(column.comment) : '')).join(',\\n')
          const primary = op.primary?.length ? ',\\n  PRIMARY KEY (' + op.primary.map((name: string) => '\`' + name + '\`').join(', ') + ')' : ''
          return { kind: op.kind, sql: 'CREATE TABLE \`' + targetTable + '\` (\\n' + columns + primary + '\\n) ENGINE=InnoDB;' }
        }
        if (op.kind === 'dropTable') return { kind: op.kind, sql: 'DROP TABLE \`' + targetSchema + '\`.\`' + targetTable + '\`;' }
        if (op.kind === 'renameTable') return { kind: op.kind, sql: 'RENAME TABLE \`' + targetSchema + '\`.\`' + targetTable + '\` TO \`' + op.name + '\`;' }
        if (op.kind === 'comment') return { kind: op.kind, sql: 'ALTER TABLE \`' + targetSchema + '\`.\`' + targetTable + '\` COMMENT = ' + quote(op.comment) + ';' }
        if (op.kind === 'modifyColumn') return { kind: op.kind, sql: 'ALTER TABLE \`' + targetTable + '\` MODIFY COLUMN \`' + op.column.name + '\` ' + op.column.type + (op.column.nullable ? ' NULL' : ' NOT NULL') + ' COMMENT ' + quote(op.column.comment || '') + ';' }
        return { kind: String(op.kind), sql: 'ALTER TABLE \`' + targetTable + '\` ' + String(op.kind).toUpperCase() + ';' }
      })
      const catalog = async (_connection: unknown, input: any) => {
        const table = String(input.table || input.search || (viewMode ? 'orders_view' : 'orders'))
        calls.catalog.push({ kind: input.kind, detailScope: input.detailScope ?? null, refresh: !!input.refresh, table })
        if (input.kind === 'table') {
          if (input.detailScope === 'definition') {
            if (ddlMode === 'error') throw new Error('读取建表语句失败')
            if (ddlMode === 'unavailable') return { collectedAt, source: 'fixture', detailScope: 'definition', definition: { status: 'unavailable', reason: '当前账号无权读取建表语句。' } }
            if (ddlMode === 'empty') return { collectedAt, source: 'fixture', detailScope: 'definition', definition: { status: 'actual', values: [] } }
            return { collectedAt, source: 'fixture', detailScope: 'definition', definition: { status: 'actual', values: [{ ddl: ddlFor(table) }] } }
          }
          if (input.detailScope === 'keys') return { ...keysPayload(table), collectedAt, source: 'fixture' }
          if (detailError) throw new Error('表结构读取失败')
          return { ...tableData(table), collectedAt, source: 'fixture' }
        }
        if (input.kind === 'tables') return { items: tables.map(item => ({ schema: 'app', name: item.name, kind: item.kind, comment: item.comment })), collectedAt, source: 'fixture' }
        if (input.kind === 'columns') return { columns: table === 'customers' ? customerColumns : orderColumns(), collectedAt, source: 'fixture' }
        if (input.kind === 'indexes') return { indexes: { status: 'actual', values: indexes }, collectedAt, source: 'fixture' }
        return { items: [], collectedAt, source: 'fixture' }
      }
      const cache = new SchemaCache(catalog)
      const bridge = {
        catalog,
        maintenance: async (_connection: unknown, input: any) => {
          calls.maintenance.push({ kind: input.kind, operations: input.operations?.map((op: any) => op.kind), id: input.id, targetName: input.targetName })
          if (input.kind === 'capability') return {
            canEnable: true, id: 'cap-1', identityColumns: ['id'],
            columns: orderColumns().map(column => ({ sourceColumn: column.name, resultColumn: column.name, editable: true })),
            canUpdate: false, canInsert: false, canDelete: false,
          }
          if (input.kind === 'enable') return { enabled: true }
          if (input.kind === 'reject') return { rejected: true }
          if (input.kind === 'ddl-preview') {
            const targetTable = String(input.table || 'orders')
            const targetSchema = String(input.schema || 'app')
            const steps = makeSteps(input.operations, targetTable, targetSchema)
            const id = 'preview-' + (++previewSeq)
            plans.set(id, { table: targetTable, operations: input.operations, steps })
            const changed = input.operations.find((op: any) => op.kind === 'modifyColumn' && op.column?.name === 'remark')
            if (changed) pendingRemark = changed.column.comment || ''
            return {
              id, schema: targetSchema, table: targetTable, sqlMode: 'strict', steps,
              sql: steps.map(step => step.sql).join('\\n'), operations: input.operations,
              before: { ...keysPayload(targetTable), collectedAt, source: 'fixture' },
              destructive: input.operations.some((op: any) => ['modifyColumn', 'dropColumn', 'dropTable', 'truncateTable'].includes(op.kind)),
            }
          }
          if (input.kind === 'execute') {
            const plan = plans.get(input.id)
            plans.delete(input.id)
            if (!plan) return { status: 'failed', message: '预览已失效，请重新生成。', steps: [] }
            const firstKind = plan.operations[0]?.kind
            if (firstKind === 'dropTable' && plan.table !== input.targetName) {
              return { status: 'failed', message: '确认表名不匹配。', steps: plan.steps.map((step: any) => ({ ...step, state: 'failed' })) }
            }
            if (firstKind === 'dropTable' && dropMode === 'unknown') throw new Error('结果未知：连接已关闭')
            if (firstKind === 'dropTable' && dropMode === 'fail') {
              return { status: 'failed', message: '删除表失败，请核对权限。', steps: plan.steps.map((step: any) => ({ ...step, state: 'failed' })) }
            }
            const renameName = firstKind === 'renameTable' ? String(plan.operations[0]?.name || '') : ''
            if (firstKind === 'renameTable' && renameMode === 'unknown') throw new Error('结果未知：连接已关闭')
            if (firstKind === 'renameTable' && renameMode === 'fail') {
              return { status: 'failed', message: '重命名表失败，请核对权限。', steps: plan.steps.map((step: any) => ({ ...step, state: 'failed' })) }
            }
            const commentValue = firstKind === 'comment' ? String(plan.operations[0]?.comment ?? '') : ''
            if (firstKind === 'comment' && commentMode === 'unknown') throw new Error('结果未知：连接已关闭')
            if (firstKind === 'comment' && commentMode === 'fail') {
              return { status: 'failed', message: '修改表注释失败，请核对权限。', steps: plan.steps.map((step: any) => ({ ...step, state: 'failed' })) }
            }
            if (firstKind === 'createTable') {
              if (!tables.some(item => item.name === plan.table)) {
                tables.push({ name: plan.table, kind: 'TABLE', comment: '新建表', dataBytes: 0, engine: 'InnoDB', estimatedRows: 0, autoIncrement: 1, updatedAt: collectedAt })
              }
            } else if (firstKind === 'dropTable') {
              const index = tables.findIndex(item => item.name === plan.table)
              if (index >= 0) tables.splice(index, 1)
            } else if (firstKind === 'renameTable' && renameName) {
              const index = tables.findIndex(item => item.name === plan.table)
              if (index >= 0) tables[index] = { ...tables[index], name: renameName }
            } else if (firstKind === 'comment') {
              const index = tables.findIndex(item => item.name === plan.table)
              if (index >= 0) tables[index] = { ...tables[index], comment: commentValue }
            } else if (pendingRemark) {
              remarkComment = pendingRemark
              pendingRemark = ''
            }
            return { status: 'success', message: '已按顺序执行。', steps: plan.steps.map((step: any) => ({ ...step, state: 'success' })) }
          }
          throw new Error('unexpected maintenance request: ' + input.kind)
        },
      }
      const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: sqlite ? 'sqlite' : 'mysql', environment: readonly ? 'pvt' : 'sit', database: 'app', live: true, health: 'ready' }
      const viewObjects = [
        { name: 'orders_view', kind: 'VIEW', comment: '订单视图', dataBytes: 2048, estimatedRows: 17, createdAt: '2026-12-18T08:30:00Z', updatedAt: '2026-12-18T08:30:00Z' },
      ]
      function Host() {
        const [, setRevision] = useState(0)
        const [opened, setOpened] = useState<{ name: string; kind: string } | null>(null)
        const [sub, setSub] = useState<any>('columns')
        useEffect(() => cache.subscribe(() => setRevision(value => value + 1)), [])
        const [highlight, setHighlight] = useState(viewMode ? 'orders_view' : 'orders')
        const snapshot = cache.tablesSnapshot(connection as any, 'app')
        const liveObjects = viewMode ? viewObjects : snapshot?.length
          ? snapshot.map(item => ({ ...(tables.find(row => row.name === item.name) || {}), ...item.record, name: item.name, kind: item.kind === 'view' ? 'VIEW' : 'TABLE', comment: item.comment }))
          : tables
        if (opened) return <div className="db-workbench db-scheme-light" style={{ width, height: 700, display: 'flex', flexDirection: 'column' }}>
          <ObjectWorkspace key={opened.name} bridge={bridge as any} connection={connection as any} schema="app" table={opened.name}
            isView={opened.kind === 'view'} sub={sub} cache={cache} active onSub={setSub} onStatus={() => {}} />
        </div>
        return <div className="db-workbench db-scheme-light" style={{ width, height: 700, display: 'flex', flexDirection: 'column' }}>
          <ObjectHome schema="app" folder={viewMode ? 'view' : 'table'} objects={liveObjects} busy={false}
            highlight={highlight} connection={connection as any} bridge={bridge as any} cache={cache}
            onHighlight={(name) => setHighlight(name)} onNotice={(text, tone) => calls.notice.push({ text, tone })}
            onOpen={(name, kind) => { calls.opened.push({ name, kind }); setOpened({ name, kind }); setSub('columns') }}/>
        </div>
      }
      window.addEventListener('beforeunload', () => {})
      if (navigator.clipboard === undefined) {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as any).__copied = text } } })
      } else {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard)
        navigator.clipboard.writeText = async (text: string) => { (window as any).__copied = text; try { await original(text) } catch {} }
      }
      createRoot(document.getElementById('app')!).render(<Host />)
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app{display:flex;justify-content:center;padding:20px;box-sizing:border-box}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const pageErrors = []
const checks = []
const newPage = async (query = '', viewport = { width: 1240, height: 820 }, openDetail = true) => {
  const page = await browser.newPage({ viewport })
  page.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/${query}`)
  await page.locator('.db-object-list tbody tr').first().waitFor()
  if (openDetail) {
    await page.locator('.db-object-list tbody tr').first().locator('button.db-text-button').click()
    await page.locator('.db-object-selection-detail').waitFor()
  }
  return page
}
const calls = page => page.evaluate(() => window.__calls)
const activeTab = page => page.locator('.db-selection-tab.is-active').textContent()
const selection = page => page.locator('.db-object-selection-detail')

try {
  // 1. 默认收起右栏，点击列表行才展示表详情；关闭后再次点击仍可展开
  const page = await newPage('', undefined, false)
  assert.equal(await page.locator('.db-object-home-detail.is-rail').count(), 1, '列表页右栏默认收起为图标轨')
  assert.equal(await selection(page).count(), 0, '默认不渲染右侧表详情')
  const firstRow = page.locator('.db-object-list tbody tr').first()
  await firstRow.locator('button.db-text-button').click()
  await selection(page).waitFor()
  await page.getByRole('button', { name: '收起右栏' }).click()
  await selection(page).waitFor({ state: 'detached' })
  await firstRow.locator('button.db-text-button').click()
  await selection(page).waitFor()
  await page.getByRole('button', { name: '关闭详情' }).click()
  await selection(page).waitFor({ state: 'detached' })
  await firstRow.locator('button.db-text-button').click()
  await selection(page).waitFor()
  checks.push('列表右侧详情默认收起；点击列表行展开，收起或关闭后再次点击列表行仍能展示')
  await page.locator('.db-selection-field').first().waitFor({ state: 'detached' }).catch(() => {})
  await page.locator('.db-selection-section').nth(1).getByText('唯一 2').waitFor()
  assert.deepEqual(await page.locator('.db-selection-tab').allTextContents(), ['表详情', '字段7', '建表语句'])
  assert.equal((await activeTab(page)).trim(), '表详情')
  assert.deepEqual(await page.locator('.db-selection-stat span').allTextContents(), ['行数', '占用空间', '数据大小', '索引大小', '字段数', '自动递增'])
  const detailText = await page.locator('.db-selection-pane').textContent()
  assert.match(detailText, /orders/)
  assert.match(detailText, /InnoDB/)
  assert.match(detailText, /app/)
  assert.match(detailText, /128430/)
  assert.match(detailText, /128431/)
  assert.match(detailText, /7/)
  assert.match(detailText, /占用空间/)
  assert.match(detailText, /索引大小/)
  assert.match(detailText, /字符集/)
  assert.match(detailText, /utf8mb4/)
  assert.match(detailText, /排序规则/)
  assert.match(detailText, /utf8mb4_0900_ai_ci/)
  assert.match(detailText, /创建时间/)
  assert.match(detailText, /修改时间/)
  assert.match(detailText, /订单主表/)
  assert.deepEqual(await page.locator('.db-selection-section').nth(1).locator('dt').allTextContents(), ['主键', '索引', '约束'])
  const structureText = await page.locator('.db-selection-section').nth(1).textContent()
  assert.match(structureText, /id/)
  assert.match(structureText, /3 个 · 唯一 2/)
  assert.match(structureText, /1 个/)
  assert.deepEqual(await page.locator('.db-selection-section').nth(2).locator('dt').allTextContents(), ['字符集', '排序规则', '创建时间', '修改时间', '注释'])
  assert.equal(await page.locator('.db-selection-field').count(), 0, '表详情不应显示字段列表')
  assert.equal(await page.getByRole('button', { name: /更多操作/ }).count(), 0, '三点菜单应移除')
  assert.equal(await page.getByText('刷新结构').count(), 0, '更多菜单里的刷新项不应存在（只保留底栏按钮）')
  assert.equal(await page.getByRole('button', { name: '刷新结构' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '复制名称' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '打开表', exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '修改注释' }).count(), 1)
  assert.ok((await calls(page)).catalog.some(item => item.kind === 'table' && item.detailScope === 'keys' && item.table === 'orders'), '表详情应按需读取索引与约束（keys）')
  assert.equal((await calls(page)).catalog.filter(item => item.detailScope === 'definition').length, 0, '只打开右栏时不应读取 DDL')
  checks.push('点击列表行展示表详情：概览 6 卡 + 结构 + 基本信息，无字段列表、无三点菜单，底栏保留打开表/复制名称/刷新结构；未切入 DDL 前不请求建表语句')

  // 2. 键盘切换页签
  await page.getByRole('tab', { name: /^表详情/ }).focus()
  await page.keyboard.press('ArrowRight')
  assert.equal((await activeTab(page)).trim(), '字段7')
  await page.keyboard.press('ArrowRight')
  assert.equal((await activeTab(page)).trim(), '建表语句')
  await page.keyboard.press('ArrowLeft')
  assert.equal((await activeTab(page)).trim(), '字段7')
  await page.keyboard.press('Home')
  assert.equal((await activeTab(page)).trim(), '表详情')
  await page.keyboard.press('End')
  assert.equal((await activeTab(page)).trim(), '建表语句')
  checks.push('页签支持 ArrowLeft/ArrowRight/Home/End 切换并保持 roving tabIndex')

  // 3. 字段页完整信息 + 工具条
  await page.getByRole('tab', { name: /^字段/ }).click()
  await page.locator('.db-selection-field').first().waitFor()
  assert.equal(await page.locator('.db-selection-field').count(), 7)
  assert.match(await page.locator('.db-selection-toolbar').textContent(), /7\s*个字段.*主键 id/s)
  const rowText = async name => page.locator('.db-selection-field').filter({ has: page.locator('.db-selection-field-name', { hasText: name }) }).first().textContent()
  const idRow = await rowText('id')
  assert.match(idRow, /PK/)
  assert.match(idRow, /bigint/)
  assert.match(idRow, /NOT NULL/)
  assert.match(idRow, /auto_increment/)
  assert.match(idRow, /订单主键/)
  assert.match(idRow, /默认 —/)
  const customerRow = await rowText('customer_id')
  assert.match(customerRow, /IDX/)
  assert.match(customerRow, /bigint/)
  const remarkRow = await rowText('remark')
  assert.match(remarkRow, /NULL/)
  assert.doesNotMatch(remarkRow, /NOT NULL/)
  assert.match(remarkRow, /订单备注/)
  const createdAtRow = await rowText('created_at')
  assert.match(createdAtRow, /默认 CURRENT_TIMESTAMP/)
  assert.equal(await page.getByRole('button', { name: '查看表结构详情' }).count(), 0, '列表字段页不再提供维护弹窗入口')
  assert.equal(await page.getByRole('button', { name: '打开表', exact: true }).count(), 1)
  checks.push('列表字段页只读展示 7 个字段的类型/键/NULL/extra/注释/默认值，工具条显示数量与主键 id；只保留底部打开表入口')

  // 4. 建表语句按需加载后缓存、复制、刷新
  await page.getByRole('tab', { name: '建表语句' }).click()
  await page.locator('.db-selection-ddl-code').waitFor()
  const ddlText = await page.locator('.db-selection-ddl-code').textContent()
  assert.match(ddlText, /CREATE TABLE \`orders\`/)
  assert.equal(await page.locator('.db-selection-dialect').textContent(), 'MySQL')
  const firstDefinition = (await calls(page)).catalog.filter(item => item.detailScope === 'definition')
  assert.equal(firstDefinition.length, 1)
  assert.equal(firstDefinition[0].refresh, false)
  await page.getByRole('button', { name: '复制', exact: true }).click()
  await page.waitForFunction(() => window.__copied?.includes('CREATE TABLE \`orders\`'))
  assert.match(await page.getByRole('button', { name: '已复制' }).textContent(), /已复制/)
  await page.getByRole('button', { name: '刷新结构' }).click()
  await page.waitForFunction(() => window.__calls.catalog.some(item => item.detailScope === 'definition' && item.refresh))
  assert.equal(await page.locator('.db-selection-ddl-code').count(), 1)
  checks.push('建表语句切入后才按需加载，显示 MySQL 方言标签、可复制并短暂显示已复制；底栏刷新按 DDL 页签发起 refresh')

  // 5. 切换对象回到表详情且字段数随对象刷新，不串数据
  await page.getByRole('button', { name: 'customers' }).click()
  await page.locator('.db-selection-title', { hasText: 'customers' }).waitFor()
  assert.equal((await activeTab(page)).trim(), '表详情')
  assert.deepEqual(await page.locator('.db-selection-tab').allTextContents(), ['表详情', '字段4', '建表语句'])
  await page.getByRole('tab', { name: /^字段/ }).click()
  await page.locator('.db-selection-field').first().waitFor()
  assert.equal(await page.locator('.db-selection-field').count(), 4)
  assert.match(await rowText('email'), /UNI/)
  assert.equal(await page.locator('.db-selection-field').filter({ hasText: 'order_no' }).count(), 0)
  await page.getByRole('tab', { name: '建表语句' }).click()
  await page.locator('.db-selection-ddl-code').waitFor()
  assert.match(await page.locator('.db-selection-ddl-code').textContent(), /CREATE TABLE \`customers\`/)
  await page.getByRole('button', { name: 'orders' }).click()
  await page.locator('.db-selection-title', { hasText: 'orders' }).waitFor()
  assert.equal((await activeTab(page)).trim(), '表详情')
  await page.getByRole('button', { name: '打开表', exact: true }).click()
  assert.deepEqual((await calls(page)).opened, [{ name: 'orders', kind: 'table' }])
  checks.push('切换表后回到表详情，字段数与 DDL 随对象刷新且不串数据；打开表仍调用原 onOpen')

  // 6. 打开表进入详情页：单按钮进入内联编辑、行内改字段注释、变更预览页确认执行并刷新
  await page.locator('.db-object-main .db-inline-pane').waitFor()
  const heading = page.locator('.db-object-main .db-resource-heading')
  assert.equal((await heading.locator('h3').textContent()).trim(), 'orders')
  assert.equal((await heading.locator('.db-resource-summary').textContent()).trim(), '订单主表')
  assert.equal(await heading.locator('button').count(), 1, '顶部只保留编辑结构按钮')
  assert.deepEqual(await page.locator('.db-object-subnav .db-result-tabs>button').evaluateAll(nodes => nodes.map(node => (node.textContent || '').replace(/\d+/g, '').trim())),
    ['数据', '字段', '索引', '约束', '表注释', '变更预览'])
  assert.equal(await page.locator('.db-object-detail-panel').count(), 0, '详情浮层默认收起')
  assert.equal(await page.getByRole('button', { name: '编辑结构' }).count(), 1)
  const readonlyRemark = await page.locator('.db-inline-readonly-grid tbody tr').filter({ hasText: 'remark' }).textContent()
  assert.match(readonlyRemark, /订单备注/)
  await page.getByRole('button', { name: '编辑结构' }).click()
  await page.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').first().waitFor()
  assert.equal(await page.getByRole('button', { name: '完成编辑' }).count(), 1)
  assert.equal(await page.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').count(), 7)
  const editRemark = page.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr[data-column-name="remark"]')
  await editRemark.locator('td').nth(6).locator('input').fill('订单备注（已调整）')
  await page.getByRole('tab', { name: /^变更预览/ }).click()
  await page.locator('.db-inline-preview-panel').waitFor()
  await page.waitForFunction(() => document.querySelector('.db-inline-sql-code')?.textContent?.includes('MODIFY COLUMN'))
  assert.match(await page.locator('.db-inline-preview-panel').textContent(), /修改/)
  assert.equal(await page.getByLabel('输入表名确认').count(), 0, '不再输入表名确认')
  await page.getByRole('button', { name: '执行变更' }).click()
  await page.waitForFunction(() => document.querySelector('.db-inline-preview-status')?.textContent?.includes('已执行'))
  assert.equal(await page.locator('.db-inline-outcome').count(), 0, '成功后不弹提示横幅')
  assert.match(await page.locator('.db-inline-sql-code').textContent(), /;\s*$/, '执行语句带分号')
  assert.equal(await page.getByRole('button', { name: '编辑结构' }).count(), 1, '执行后退出编辑态')
  await page.getByRole('tab', { name: /^字段/ }).click()
  await page.locator('.db-inline-readonly-grid tbody tr').filter({ hasText: '订单备注（已调整）' }).waitFor()
  // 右侧 40px 图标轨展开浮层：默认表详情，切页签按需读建表语句
  await page.locator('.db-detail-rail-btn[aria-label="表详情"]').click()
  const sidePanel = page.locator('.db-object-detail-panel')
  await sidePanel.waitFor()
  assert.deepEqual(await sidePanel.locator('.db-inline-side-tabs>button').allTextContents(), ['表详情', '建表语句'])
  assert.match(await sidePanel.textContent(), /orders/)
  assert.match(await sidePanel.textContent(), /订单主表/)
  const definitionBefore = (await calls(page)).catalog.filter(item => item.detailScope === 'definition' && item.table === 'orders').length
  await sidePanel.getByRole('tab', { name: '建表语句' }).click()
  await page.locator('.db-inline-side-ddl-code').waitFor()
  await page.waitForFunction(count => window.__calls.catalog.filter(item => item.detailScope === 'definition' && item.table === 'orders').length > count, definitionBefore)
  assert.match(await page.locator('.db-inline-side-ddl-code').textContent(), /订单备注（已调整）/)
  await sidePanel.locator('.db-inline-side-close').click()
  assert.equal(await page.locator('.db-object-detail-panel').count(), 0)
  await page.locator('.db-detail-rail-btn[aria-label="表详情"]').click()
  await page.locator('.db-object-detail-panel').waitFor()
  assert.equal((await page.locator('.db-object-detail-panel .db-inline-side-tabs>button.is-active').textContent()).trim(), '表详情')
  await page.locator('.db-object-detail-panel .db-inline-side-close').click()
  checks.push('详情页单按钮进入内联编辑：行内改字段注释、变更预览页宿主生成 SQL 并确认执行后刷新字段；顶部无建表语句页签，右侧图标轨浮层默认表详情并按需加载建表语句')

  // 7. 新建表复用 TableStructureEditor：校验、预览建表语句、确认创建并刷新列表与右栏
  const createPage = await newPage()
  await selection(createPage).waitFor()
  await createPage.getByRole('button', { name: '新建表' }).click()
  const createDialog = createPage.locator('.db-structure-editor.is-create')
  await createDialog.waitFor()
  assert.match(await createDialog.textContent(), /新建表/)
  assert.match(await createDialog.textContent(), /建表会直接影响数据库/)
  assert.equal(await createDialog.locator('.db-structure-create-meta').count(), 0, '门禁阶段不应显示表名输入')
  await createPage.getByRole('button', { name: /开启 .*维护/ }).click()
  await createDialog.locator('.db-structure-tabs').waitFor()
  const createTabs = await createDialog.locator('.db-structure-tabs button').allTextContents()
  assert.ok(createTabs.some(text => text.includes('字段') && text.includes('2')))
  assert.equal(await createDialog.locator('.db-structure-columns-table tbody tr').count(), 2)
  const createColumnRow = name => createDialog.locator('.db-structure-columns-table tbody tr')
    .filter({ has: createPage.locator('.db-structure-name-line', { hasText: name }) }).first()
  assert.match(await createColumnRow('id').textContent(), /主键/)
  assert.match(await createColumnRow('id').textContent(), /自增/)
  assert.match(await createColumnRow('created_at').textContent(), /created_at/)
  assert.equal(await createPage.locator('.db-structure-footer-summary').textContent(), '2 项待新增')
  const tableNameInput = createPage.getByLabel('表名称')
  await tableNameInput.fill('orders')
  assert.equal(await createPage.getByRole('button', { name: '预览建表语句' }).isDisabled(), true)
  assert.match(await createPage.locator('.db-structure-footer-error').textContent(), /已存在同名表 orders/)
  await tableNameInput.fill('coupons')
  await createPage.getByRole('button', { name: '编辑字段 id' }).click()
  assert.equal(await createPage.getByLabel('允许空值').isDisabled(), true)
  assert.equal(await createPage.getByLabel('允许空值').isChecked(), false)
  await createPage.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await createDialog.locator('.db-structure-columns-table tbody tr').count(), 2)
  assert.equal(await createColumnRow('id').count(), 1)
  await createPage.getByRole('button', { name: '新增字段', exact: true }).click()
  await createPage.getByLabel('字段名称').fill('code')
  await createPage.getByLabel('字段类型').fill('varchar(32)')
  await createPage.getByRole('button', { name: '完成' }).click()
  assert.equal(await createPage.locator('.db-structure-footer-summary').textContent(), '3 项待新增')
  await createPage.getByRole('button', { name: '删除字段 code' }).click()
  assert.equal(await createColumnRow('code').count(), 0)
  assert.equal(await createPage.locator('.db-structure-footer-summary').textContent(), '2 项待新增')
  await createPage.setViewportSize({ width: 420, height: 760 })
  await createPage.evaluate(() => {
    const workbench = document.querySelector('.db-workbench')
    workbench?.classList.remove('db-scheme-light')
    workbench?.classList.add('db-dark')
  })
  await createPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const createNarrowLayout = await createPage.evaluate(() => {
    const box = document.querySelector('.db-structure-editor')?.getBoundingClientRect()
    const body = document.querySelector('.db-structure-editor .db-dialog-body')
    return {
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      box: box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null,
      bodyOverflow: body ? body.scrollWidth > body.clientWidth + 1 : true,
      width: window.innerWidth,
      height: window.innerHeight,
    }
  })
  assert.equal(createNarrowLayout.pageOverflow, false, '新建表 420px 暗色页面横向溢出')
  assert.ok(createNarrowLayout.box, '新建表 420px 弹窗不存在')
  assert.ok(createNarrowLayout.box.left >= -1 && createNarrowLayout.box.right <= createNarrowLayout.width + 1)
  assert.ok(createNarrowLayout.box.bottom <= createNarrowLayout.height + 1)
  assert.equal(createNarrowLayout.bodyOverflow, false, '新建表 420px 正文横向溢出')
  if (keepArtifacts) await createPage.screenshot({ path: resolve(outdir, 'create-dark.png') })
  await createPage.setViewportSize({ width: 1180, height: 820 })
  await createPage.evaluate(() => {
    const workbench = document.querySelector('.db-workbench')
    workbench?.classList.remove('db-dark')
    workbench?.classList.add('db-scheme-light')
  })
  await createPage.getByRole('button', { name: '预览建表语句' }).click()
  await createDialog.locator('.db-structure-review').waitFor()
  assert.equal(await createDialog.locator('.db-structure-tabs').count(), 0)
  assert.equal(await createDialog.locator('.db-structure-create-meta').count(), 0)
  const createReviewText = await createDialog.locator('.db-structure-review').textContent()
  assert.match(createReviewText, /表名coupons/)
  assert.match(createReviewText, /字段2/)
  assert.match(createReviewText, /主键id/)
  assert.match(createReviewText, /CREATE TABLE \`coupons\`/)
  assert.match(createReviewText, /AUTO_INCREMENT/)
  assert.equal(await createPage.locator('.db-structure-footer-summary').textContent(), '将创建 app.coupons')
  if (keepArtifacts) await createPage.screenshot({ path: resolve(outdir, 'create-review.png') })
  await createPage.getByRole('button', { name: '确认创建' }).click()
  await createPage.waitForFunction(() => !document.querySelector('.db-structure-editor'))
  await createPage.locator('.db-selection-title', { hasText: 'coupons' }).waitFor()
  assert.equal((await activeTab(createPage)).trim(), '表详情')
  assert.match(await createPage.locator('.db-object-list').textContent(), /coupons/)
  assert.equal((await calls(createPage)).notice.at(-1).text, '已创建表 app.coupons')
  assert.ok((await calls(createPage)).catalog.some(item => item.kind === 'tables' && item.refresh))
  await createPage.getByRole('tab', { name: '建表语句' }).click()
  await createPage.locator('.db-selection-ddl-code').waitFor()
  assert.match(await createPage.locator('.db-selection-ddl-code').textContent(), /CREATE TABLE \`coupons\`/)
  await createPage.close()
  checks.push('新建表复用 TableStructureEditor：默认 id 主键自增与 created_at、重名校验、预览页隐藏页签/表名并展示概览与 CREATE TABLE；确认后刷新列表、选中新表并打开表详情')

  // 7b. 重命名表：右栏入口、表名校验、服务端 RENAME 预览、返回编辑/取消 reject、确认后目录与右栏联动
  const renamePage = await newPage()
  await selection(renamePage).waitFor()
  assert.equal(await renamePage.getByRole('button', { name: '重命名表' }).count(), 1)
  assert.deepEqual(await renamePage.locator('.db-selection-foot button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') || node.textContent?.trim())),
    ['打开表', '复制名称', '刷新结构', '重命名表', '删除表'])
  await renamePage.getByRole('button', { name: '重命名表' }).click()
  const renameDialog = renamePage.locator('.db-rename-dialog')
  await renameDialog.waitFor()
  const renameEnableCount = (await calls(renamePage)).maintenance.filter(item => item.kind === 'enable').length
  await renameDialog.getByLabel('新表名').fill('orders')
  const renamePreviewButton = () => renameDialog.getByRole('button', { name: '预览重命名' })
  assert.equal(await renamePreviewButton().isDisabled(), true)
  assert.match(await renameDialog.locator('.db-rename-error').textContent(), /新表名与当前表名相同/)
  await renameDialog.getByLabel('新表名').fill('customers')
  assert.match(await renameDialog.locator('.db-rename-error').textContent(), /已存在同名表 customers/)
  assert.equal(await renamePreviewButton().isDisabled(), true)
  await renameDialog.getByLabel('新表名').fill('orders_v2')
  assert.equal(await renameDialog.locator('.db-rename-error').count(), 0)
  assert.equal(await renamePreviewButton().isEnabled(), true)
  await renamePreviewButton().click()
  await renameDialog.locator('.db-rename-sql pre').waitFor()
  assert.match(await renameDialog.locator('.db-rename-sql pre').textContent(), /RENAME TABLE `app`\.`orders` TO `orders_v2`;/)
  assert.equal((await calls(renamePage)).maintenance.filter(item => item.kind === 'enable').length, renameEnableCount)
  const renameRejectBeforeCancel = (await calls(renamePage)).maintenance.filter(item => item.kind === 'reject').length
  await renameDialog.getByRole('button', { name: '关闭重命名表' }).click()
  await renameDialog.waitFor({ state: 'detached' })
  assert.equal((await calls(renamePage)).maintenance.filter(item => item.kind === 'reject').length, renameRejectBeforeCancel + 1, '关闭重命名预览应 reject 未执行计划')
  await renamePage.getByRole('button', { name: '重命名表' }).click()
  await renameDialog.waitFor()
  await renameDialog.getByLabel('新表名').fill('orders_v2')
  await renamePreviewButton().click()
  await renameDialog.locator('.db-rename-sql pre').waitFor()
  const renameSummary = await renameDialog.locator('.db-rename-summary').textContent()
  assert.match(renameSummary, /当前表app\.orders/)
  assert.match(renameSummary, /重命名为app\.orders_v2/)
  assert.equal(await renameDialog.locator('.db-rename-foot-summary').count(), 0)
  const renameRejectBeforeBack = (await calls(renamePage)).maintenance.filter(item => item.kind === 'reject').length
  await renameDialog.getByRole('button', { name: '返回编辑' }).click()
  await renameDialog.locator('.db-rename-sql').waitFor({ state: 'detached' })
  assert.equal(await renameDialog.getByLabel('新表名').inputValue(), 'orders_v2')
  assert.equal((await calls(renamePage)).maintenance.filter(item => item.kind === 'reject').length, renameRejectBeforeBack + 1, '返回编辑应 reject 未执行预览')
  await renamePreviewButton().click()
  await renameDialog.locator('.db-rename-sql pre').waitFor()
  if (keepArtifacts) await renamePage.screenshot({ path: resolve(outdir, 'rename-dialog.png') })
  await renameDialog.getByRole('button', { name: '确认重命名' }).click()
  await renamePage.waitForFunction(() => !document.querySelector('.db-rename-dialog'))
  await renamePage.locator('.db-selection-title', { hasText: 'orders_v2' }).waitFor()
  assert.equal((await activeTab(renamePage)).trim(), '表详情')
  assert.equal((await calls(renamePage)).notice.at(-1).text, '已重命名表 app.orders → app.orders_v2')
  assert.equal(await renamePage.locator('.db-object-list tbody').getByRole('button', { name: 'orders', exact: true }).count(), 0)
  assert.equal(await renamePage.locator('.db-object-list tbody').getByRole('button', { name: 'orders_v2', exact: true }).count(), 1)
  await renamePage.getByRole('tab', { name: '建表语句' }).click()
  await renamePage.locator('.db-selection-ddl-code').waitFor()
  assert.match(await renamePage.locator('.db-selection-ddl-code').textContent(), /CREATE TABLE `orders_v2`/)
  await renamePage.close()
  checks.push('重命名表入口位于右栏底栏删除表前：校验空值/同名/重名，返回编辑与取消均 reject 预览，服务端 RENAME 预览确认后刷新目录、选中新表并展示新表详情')

  // 7b-2. 重命名弹窗在 420px 暗色窄屏下不溢出（独立页面在窄面板中打开，避免响应式抽屉切换误关弹窗）
  const renameNarrowPage = await newPage('?w=380', { width: 420, height: 760 }, false)
  const openRenameDetail = renameNarrowPage.getByRole('button', { name: '打开对象详情' })
  if (await openRenameDetail.count()) await openRenameDetail.click()
  await selection(renameNarrowPage).waitFor()
  await renameNarrowPage.evaluate(() => {
    const workbench = document.querySelector('.db-workbench')
    workbench?.classList.remove('db-scheme-light')
    workbench?.classList.add('db-dark')
  })
  await renameNarrowPage.getByRole('button', { name: '重命名表' }).click()
  const renameNarrowDialog = renameNarrowPage.locator('.db-rename-dialog')
  await renameNarrowDialog.waitFor()
  await renameNarrowDialog.getByLabel('新表名').fill('orders_v2')
  await renameNarrowDialog.getByRole('button', { name: '预览重命名' }).click()
  await renameNarrowDialog.locator('.db-rename-sql pre').waitFor()
  const renameNarrow = await renameNarrowPage.evaluate(() => {
    const box = document.querySelector('.db-rename-dialog')?.getBoundingClientRect()
    const body = document.querySelector('.db-rename-body')
    return {
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      box: box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null,
      bodyOverflow: body ? body.scrollWidth > body.clientWidth + 1 : true,
      width: window.innerWidth,
      height: window.innerHeight,
    }
  })
  assert.equal(renameNarrow.pageOverflow, false, '重命名弹窗 420px 暗色页面横向溢出')
  assert.ok(renameNarrow.box, '重命名 420px 弹窗不存在')
  assert.ok(renameNarrow.box.left >= -1 && renameNarrow.box.right <= renameNarrow.width + 1)
  assert.ok(renameNarrow.box.bottom <= renameNarrow.height + 1)
  assert.equal(renameNarrow.bodyOverflow, false, '重命名弹窗 420px 正文横向溢出')
  if (keepArtifacts) await renameNarrowPage.screenshot({ path: resolve(outdir, 'rename-dark.png') })
  await renameNarrowDialog.getByRole('button', { name: '关闭重命名表' }).click()
  await renameNarrowDialog.waitFor({ state: 'detached' })
  await renameNarrowPage.close()
  checks.push('重命名弹窗 420px 暗色主题：摘要/输入/SQL 预览与底栏无横向溢出')

  // 7c. 重命名失败/结果未知保留弹窗与列表，不自动重试
  for (const [mode, pattern] of [['fail', /重命名表失败，请核对权限/], ['unknown', /结果未知/]]) {
    const failPage = await newPage(`?rename=${mode}`)
    await selection(failPage).waitFor()
    await failPage.getByRole('button', { name: '重命名表' }).click()
    const failDialog = failPage.locator('.db-rename-dialog')
    await failDialog.waitFor()
    await failDialog.getByLabel('新表名').fill('orders_renamed')
    await failDialog.getByRole('button', { name: '预览重命名' }).click()
    await failDialog.locator('.db-rename-sql pre').waitFor()
    await failDialog.getByRole('button', { name: '确认重命名' }).click()
    await failDialog.locator('.db-rename-outcome').waitFor()
    assert.match(await failDialog.locator('.db-rename-outcome').textContent(), mode === 'fail' ? /失败/ : /结果未知/)
    assert.match(await failDialog.locator('.db-rename-outcome').textContent(), pattern)
    assert.equal(await failDialog.getByRole('button', { name: '确认重命名' }).isDisabled(), true, `${mode} 后不允许用旧计划再次提交`)
    assert.equal(await failDialog.isVisible(), true)
    await failPage.locator('.db-selection-title', { hasText: 'orders' }).waitFor()
    assert.equal(await failPage.locator('.db-object-list tbody').getByRole('button', { name: 'orders', exact: true }).count(), 1)
    assert.equal((await calls(failPage)).notice.length, 0)
    await failDialog.getByRole('button', { name: '关闭', exact: true }).click()
    await failDialog.waitFor({ state: 'detached' })
    await failPage.close()
  }
  checks.push('重命名执行失败或结果未知时保留弹窗与列表选中项，展示对应状态并禁用旧计划重复提交')

  // 7d. 修改表注释：表详情注释行入口、校验、服务端 COMMENT 预览、返回编辑/关闭 reject、确认后同步列表/详情/DDL
  const commentPage = await newPage()
  await selection(commentPage).waitFor()
  assert.equal(await commentPage.locator('.db-selection-comment-text').textContent(), '订单主表')
  await commentPage.getByRole('button', { name: '修改注释' }).click()
  const commentDialog = commentPage.locator('.db-comment-dialog')
  await commentDialog.waitFor()
  const commentEnableCount = (await calls(commentPage)).maintenance.filter(item => item.kind === 'enable').length
  const commentInput = commentDialog.getByLabel('表注释', { exact: true })
  assert.equal(await commentInput.inputValue(), '订单主表')
  const commentPreviewButton = () => commentDialog.getByRole('button', { name: '预览修改' })
  assert.equal(await commentPreviewButton().isDisabled(), true, '未修改注释时预览应禁用')
  await commentInput.fill('a'.repeat(4001))
  assert.match(await commentDialog.locator('.db-comment-error').textContent(), /注释内容最多 4000 个字符/)
  assert.equal(await commentPreviewButton().isDisabled(), true)
  await commentInput.fill('订单主表（调整）')
  assert.equal(await commentDialog.locator('.db-comment-error').count(), 0)
  assert.equal(await commentPreviewButton().isEnabled(), true)
  await commentPreviewButton().click()
  await commentDialog.locator('.db-comment-sql pre').waitFor()
  assert.match(await commentDialog.locator('.db-comment-sql pre').textContent(), /ALTER TABLE `app`\.`orders` COMMENT = '订单主表（调整）';/)
  const commentSummary = await commentDialog.locator('.db-comment-summary').textContent()
  assert.match(commentSummary, /原注释订单主表/)
  assert.match(commentSummary, /新注释订单主表（调整）/)
  assert.equal(await commentDialog.locator('.db-comment-foot-summary').count(), 0)
  assert.equal((await calls(commentPage)).maintenance.filter(item => item.kind === 'enable').length, commentEnableCount)
  const commentRejectBeforeClose = (await calls(commentPage)).maintenance.filter(item => item.kind === 'reject').length
  await commentDialog.getByRole('button', { name: '关闭修改表注释' }).click()
  await commentDialog.waitFor({ state: 'detached' })
  assert.equal((await calls(commentPage)).maintenance.filter(item => item.kind === 'reject').length, commentRejectBeforeClose + 1, '关闭注释预览应 reject 未执行计划')
  await commentPage.getByRole('button', { name: '修改注释' }).click()
  await commentDialog.waitFor()
  await commentInput.fill('订单主表（调整）')
  await commentPreviewButton().click()
  await commentDialog.locator('.db-comment-sql pre').waitFor()
  const commentRejectBeforeBack = (await calls(commentPage)).maintenance.filter(item => item.kind === 'reject').length
  await commentDialog.getByRole('button', { name: '返回编辑' }).click()
  await commentDialog.locator('.db-comment-sql').waitFor({ state: 'detached' })
  assert.equal(await commentInput.inputValue(), '订单主表（调整）')
  assert.equal((await calls(commentPage)).maintenance.filter(item => item.kind === 'reject').length, commentRejectBeforeBack + 1, '返回编辑应 reject 未执行预览')
  await commentPreviewButton().click()
  await commentDialog.locator('.db-comment-sql pre').waitFor()
  if (keepArtifacts) await commentPage.screenshot({ path: resolve(outdir, 'comment-dialog.png') })
  await commentDialog.getByRole('button', { name: '确认修改' }).click()
  await commentPage.waitForFunction(() => !document.querySelector('.db-comment-dialog'))
  await commentPage.locator('.db-selection-comment-text', { hasText: '订单主表（调整）' }).waitFor()
  assert.equal((await activeTab(commentPage)).trim(), '表详情')
  assert.ok((await calls(commentPage)).catalog.some(item => item.kind === 'tables' && item.refresh))
  assert.match(await commentPage.locator('.db-object-list tbody tr.is-active').textContent(), /订单主表（调整）/)
  await commentPage.getByRole('tab', { name: '建表语句' }).click()
  await commentPage.locator('.db-selection-ddl-code').waitFor()
  assert.match(await commentPage.locator('.db-selection-ddl-code').textContent(), /COMMENT='订单主表（调整）'/)
  await commentPage.close()
  checks.push('表详情注释行修改表注释：校验空字符/未变化/超长，服务端 COMMENT 预览，返回编辑与关闭均 reject，确认后同步列表、详情与建表语句')

  // 7d-2. 清空表注释
  const clearCommentPage = await newPage()
  await selection(clearCommentPage).waitFor()
  await clearCommentPage.getByRole('button', { name: '修改注释' }).click()
  const clearDialog = clearCommentPage.locator('.db-comment-dialog')
  await clearDialog.waitFor()
  await clearDialog.getByLabel('表注释', { exact: true }).fill('')
  await clearDialog.getByRole('button', { name: '预览修改' }).click()
  await clearDialog.locator('.db-comment-sql pre').waitFor()
  assert.match(await clearDialog.locator('.db-comment-sql pre').textContent(), /COMMENT = '';/)
  assert.match(await clearDialog.locator('.db-comment-summary').textContent(), /清空注释/)
  assert.equal(await clearDialog.locator('.db-comment-foot-summary').count(), 0)
  await clearDialog.getByRole('button', { name: '确认修改' }).click()
  await clearCommentPage.waitForFunction(() => !document.querySelector('.db-comment-dialog'))
  await clearCommentPage.locator('.db-selection-comment-text', { hasText: '—' }).waitFor()
  assert.doesNotMatch(await clearCommentPage.locator('.db-object-list tbody tr.is-active').textContent(), /订单主表/)
  await clearCommentPage.getByRole('tab', { name: '建表语句' }).click()
  await clearCommentPage.locator('.db-selection-ddl-code').waitFor()
  assert.doesNotMatch(await clearCommentPage.locator('.db-selection-ddl-code').textContent(), /ENGINE=InnoDB COMMENT=/)
  await clearCommentPage.close()
  checks.push('表注释留空预览显示清空注释并生成 COMMENT = \'\'；确认后详情显示 —、列表注释清除且 DDL 不再带表注释')

  // 7d-3. 修改注释弹窗在 420px 暗色窄屏下不溢出
  const commentNarrowPage = await newPage('?w=380', { width: 420, height: 760 }, false)
  const openCommentDetail = commentNarrowPage.getByRole('button', { name: '打开对象详情' })
  if (await openCommentDetail.count()) await openCommentDetail.click()
  await selection(commentNarrowPage).waitFor()
  await commentNarrowPage.evaluate(() => {
    const workbench = document.querySelector('.db-workbench')
    workbench?.classList.remove('db-scheme-light')
    workbench?.classList.add('db-dark')
  })
  await commentNarrowPage.getByRole('button', { name: '修改注释' }).click()
  const commentNarrowDialog = commentNarrowPage.locator('.db-comment-dialog')
  await commentNarrowDialog.waitFor()
  await commentNarrowDialog.getByLabel('表注释', { exact: true }).fill('窄屏注释测试')
  await commentNarrowDialog.getByRole('button', { name: '预览修改' }).click()
  await commentNarrowDialog.locator('.db-comment-sql pre').waitFor()
  const commentNarrow = await commentNarrowPage.evaluate(() => {
    const box = document.querySelector('.db-comment-dialog')?.getBoundingClientRect()
    const body = document.querySelector('.db-comment-body')
    return {
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      box: box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null,
      bodyOverflow: body ? body.scrollWidth > body.clientWidth + 1 : true,
      width: window.innerWidth,
      height: window.innerHeight,
    }
  })
  assert.equal(commentNarrow.pageOverflow, false, '注释弹窗 420px 暗色页面横向溢出')
  assert.ok(commentNarrow.box, '注释 420px 弹窗不存在')
  assert.ok(commentNarrow.box.left >= -1 && commentNarrow.box.right <= commentNarrow.width + 1)
  assert.ok(commentNarrow.box.bottom <= commentNarrow.height + 1)
  assert.equal(commentNarrow.bodyOverflow, false, '注释弹窗 420px 正文横向溢出')
  if (keepArtifacts) await commentNarrowPage.screenshot({ path: resolve(outdir, 'comment-dark.png') })
  await commentNarrowDialog.getByRole('button', { name: '关闭修改表注释' }).click()
  await commentNarrowDialog.waitFor({ state: 'detached' })
  await commentNarrowPage.close()
  checks.push('修改注释弹窗 420px 暗色主题：编辑态/摘要/SQL 预览与底栏无横向溢出')

  // 7d-4. 修改注释失败/结果未知保留弹窗与列表，不自动重试
  for (const [mode, pattern] of [['fail', /修改表注释失败，请核对权限/], ['unknown', /结果未知/]]) {
    const failPage = await newPage(`?comment=${mode}`)
    await selection(failPage).waitFor()
    await failPage.getByRole('button', { name: '修改注释' }).click()
    const failDialog = failPage.locator('.db-comment-dialog')
    await failDialog.waitFor()
    await failDialog.getByLabel('表注释', { exact: true }).fill('订单主表（失败）')
    await failDialog.getByRole('button', { name: '预览修改' }).click()
    await failDialog.locator('.db-comment-sql pre').waitFor()
    await failDialog.getByRole('button', { name: '确认修改' }).click()
    await failDialog.locator('.db-comment-outcome').waitFor()
    assert.match(await failDialog.locator('.db-comment-outcome').textContent(), mode === 'fail' ? /失败/ : /结果未知/)
    assert.match(await failDialog.locator('.db-comment-outcome').textContent(), pattern)
    assert.equal(await failDialog.getByRole('button', { name: '确认修改' }).isDisabled(), true, `${mode} 后不允许用旧计划再次提交`)
    assert.equal(await failDialog.isVisible(), true)
    await failPage.locator('.db-selection-title', { hasText: 'orders' }).waitFor()
    assert.equal(await failPage.locator('.db-selection-comment-text').textContent(), '订单主表')
    assert.match(await failPage.locator('.db-object-list tbody').textContent(), /orders/)
    assert.equal((await calls(failPage)).notice.length, 0)
    await failDialog.getByRole('button', { name: '关闭', exact: true }).click()
    await failDialog.waitFor({ state: 'detached' })
    await failPage.close()
  }
  checks.push('修改注释执行失败或结果未知时保留弹窗与列表选中项，展示对应状态并禁用旧计划重复提交')

  // 7d-5. 不支持表注释的方言隐藏修改入口
  const sqlitePage = await newPage('?sqlite=1')
  await selection(sqlitePage).waitFor()
  assert.equal(await sqlitePage.locator('.db-selection-comment-text').textContent(), '订单主表')
  assert.equal(await sqlitePage.getByRole('button', { name: '修改注释' }).count(), 0)
  await sqlitePage.close()
  checks.push('SQLite 等不支持表注释的方言保留注释展示但隐藏修改入口')

  // 8. 删除表：独立危险入口、服务端 DROP TABLE 预览、表名确认、相邻表/空状态联动
  const dropPage = await newPage()
  await selection(dropPage).waitFor()
  assert.equal(await dropPage.getByRole('button', { name: '删除表' }).count(), 1)
  await dropPage.getByRole('button', { name: '删除表' }).click()
  const dropDialog = dropPage.locator('.db-drop-dialog')
  await dropDialog.waitFor()
  await dropDialog.locator('.db-drop-sql pre').waitFor()
  const rejectBeforeCancel = (await calls(dropPage)).maintenance.filter(item => item.kind === 'reject').length
  await dropDialog.getByRole('button', { name: '取消', exact: true }).click()
  await dropDialog.waitFor({ state: 'detached' })
  assert.equal((await calls(dropPage)).maintenance.filter(item => item.kind === 'reject').length, rejectBeforeCancel + 1, '取消删除确认应 reject 未执行预览')
  await dropPage.getByRole('button', { name: '删除表' }).click()
  await dropDialog.waitFor()
  await dropDialog.locator('.db-drop-sql pre').waitFor()
  const dropText = await dropDialog.textContent()
  assert.match(dropText, /无法撤销/)
  assert.match(dropText, /全部 128430 行数据/)
  assert.match(await dropDialog.locator('.db-drop-sql pre').textContent(), /DROP TABLE \`app\`\.\`orders\`;/)
  if (keepArtifacts) await dropPage.screenshot({ path: resolve(outdir, 'drop-dialog.png') })
  const dropConfirm = () => dropDialog.locator('.db-danger-button')
  assert.equal(await dropConfirm().isDisabled(), true)
  const dropInput = dropDialog.getByLabel('输入表名 orders 以确认')
  await dropInput.fill('order')
  assert.equal(await dropConfirm().isDisabled(), true)
  await dropInput.fill('orders')
  assert.equal(await dropConfirm().isEnabled(), true)
  await dropConfirm().click()
  await dropPage.waitForFunction(() => !document.querySelector('.db-drop-dialog'))
  await dropPage.locator('.db-selection-title', { hasText: 'customers' }).waitFor()
  assert.equal((await calls(dropPage)).maintenance.filter(item => item.kind === 'execute').at(-1).targetName, 'orders')
  assert.equal((await calls(dropPage)).notice.at(-1).text, '已删除表 app.orders')
  assert.doesNotMatch(await dropPage.locator('.db-object-list tbody').textContent(), /orders/)
  await dropPage.getByRole('button', { name: '删除表' }).click()
  await dropDialog.waitFor()
  await dropDialog.locator('.db-drop-sql pre').waitFor()
  assert.match(await dropDialog.textContent(), /全部 2048 行数据/)
  await dropDialog.getByLabel('输入表名 customers 以确认').fill('customers')
  await dropDialog.locator('.db-danger-button').click()
  await dropDialog.waitFor({ state: 'detached' })
  await dropPage.locator('.db-detail-empty').waitFor()
  assert.match(await dropPage.locator('.db-detail-empty').textContent(), /选择一张表查看详情/)
  await dropPage.getByText('没有匹配的表，新建第一张表').waitFor()
  assert.equal((await calls(dropPage)).notice.at(-1).text, '已删除表 app.customers')
  await dropPage.close()
  checks.push('删除表独立入口打开确认弹窗：展示不可撤销提示/影响行数/服务端 DROP TABLE，输入完整表名后才可执行；删除后自动切到相邻表，删空后回到空状态')

  // 8b. 删除失败/结果未知保留弹窗与列表，不自动重试
  for (const [mode, pattern] of [['fail', /删除表失败，请核对权限/], ['unknown', /结果未知/]]) {
    const failPage = await newPage(`?drop=${mode}`)
    await selection(failPage).waitFor()
    await failPage.getByRole('button', { name: '删除表' }).click()
    const failDialog = failPage.locator('.db-drop-dialog')
    await failDialog.locator('.db-drop-sql pre').waitFor()
    await failDialog.getByLabel('输入表名 orders 以确认').fill('orders')
    await failDialog.locator('.db-danger-button').click()
    await failDialog.locator('.db-drop-outcome').waitFor()
    assert.match(await failDialog.locator('.db-drop-outcome').textContent(), pattern)
    assert.equal(await failDialog.locator('.db-danger-button').isDisabled(), true, `${mode} 后不允许用旧计划再次提交`)
    assert.equal(await failDialog.isVisible(), true)
    await failPage.locator('.db-selection-title', { hasText: 'orders' }).waitFor()
    assert.match(await failPage.locator('.db-object-list tbody').textContent(), /orders/)
    assert.equal((await calls(failPage)).notice.length, 0)
    await failPage.close()
  }
  checks.push('删除执行失败或结果未知时保留确认弹窗与列表选中项，展示对应状态并禁用重复提交')

  // 9. 视图同骨架、无维护入口
  const viewPage = await newPage('?view=1')
  await selection(viewPage).waitFor()
  assert.deepEqual(await viewPage.locator('.db-selection-tab').allTextContents(), ['视图详情', '字段7', '建表语句'])
  const viewDetail = await viewPage.locator('.db-selection-pane').textContent()
  assert.match(viewDetail, /orders_view/)
  assert.match(viewDetail, /创建时间/)
  assert.match(viewDetail, /订单视图/)
  assert.deepEqual(await viewPage.locator('.db-selection-stat span').allTextContents(), ['字段数', '行数', '数据大小', '创建时间'])
  assert.equal(await viewPage.locator('.db-selection-section').count(), 2, '视图保持精简：仅概览与基本信息，无结构区')
  await viewPage.getByRole('tab', { name: /^字段/ }).click()
  await viewPage.locator('.db-selection-field').first().waitFor()
  assert.equal(await viewPage.getByRole('button', { name: '查看表结构详情' }).count(), 0)
  assert.equal(await viewPage.getByRole('button', { name: '新建表' }).count(), 0)
  assert.equal(await viewPage.getByRole('button', { name: '删除表' }).count(), 0)
  assert.equal(await viewPage.getByRole('button', { name: '重命名表' }).count(), 0)
  assert.equal(await viewPage.getByRole('button', { name: '修改注释' }).count(), 0)
  await viewPage.close()
  checks.push('视图复用同一三页签骨架（视图详情/字段/建表语句），展示创建时间且不显示表结构维护入口')

  // 8. 只读环境不显示维护入口
  const readonlyPage = await newPage('?readonly=1')
  await selection(readonlyPage).waitFor()
  assert.equal(await readonlyPage.getByRole('button', { name: '新建表' }).count(), 0)
  assert.equal(await readonlyPage.getByRole('button', { name: '删除表' }).count(), 0)
  assert.equal(await readonlyPage.getByRole('button', { name: '重命名表' }).count(), 0)
  assert.equal(await readonlyPage.getByRole('button', { name: '修改注释' }).count(), 0)
  await readonlyPage.getByRole('tab', { name: /^字段/ }).click()
  await readonlyPage.locator('.db-selection-field').first().waitFor()
  assert.equal(await readonlyPage.getByRole('button', { name: '查看表结构详情' }).count(), 0)
  await readonlyPage.close()
  checks.push('只读环境隐藏字段详情维护入口，不影响字段查看')

  // 9. DDL 不可用 / 为空 / 读取失败状态
  for (const [mode, pattern] of [['unavailable', '当前账号无权读取建表语句。'], ['empty', '建表语句为空。']]) {
    const ddlPage = await newPage(`?ddl=${mode}`)
    await selection(ddlPage).waitFor()
    await ddlPage.getByRole('tab', { name: '建表语句' }).click()
    await ddlPage.locator('.db-selection-note', { hasText: pattern }).waitFor()
    assert.equal(await ddlPage.locator('.db-selection-ddl-code').count(), 0)
    await ddlPage.close()
  }
  const errorPage = await newPage('?ddl=error')
  await selection(errorPage).waitFor()
  await errorPage.getByRole('tab', { name: '建表语句' }).click()
  await errorPage.locator('.db-selection-ddl-scroll .db-error').waitFor()
  assert.equal(await errorPage.locator('.db-selection-ddl-code').count(), 0)
  await errorPage.close()
  checks.push('建表语句按不可用/为空/读取失败分别展示原因与错误态，不渲染空代码块')

  // 10. 280 抽屉窄面板不溢出、暗色可读
  const narrowPage = await newPage('?w=700', { width: 1180, height: 820 }, false)
  await narrowPage.getByRole('button', { name: '打开对象详情' }).click()
  await selection(narrowPage).waitFor()
  await narrowPage.getByRole('tab', { name: /^字段/ }).click()
  await narrowPage.locator('.db-selection-field').first().waitFor()
  const narrowLayout = await narrowPage.evaluate(() => {
    const root = document.querySelector('.db-object-selection-detail')
    const panel = document.querySelector('.db-detail-panel')
    const tabs = document.querySelector('.db-selection-tabs')
    const toolbar = document.querySelector('.db-selection-toolbar')
    const fields = [...document.querySelectorAll('.db-selection-field')]
    return {
      panelWidth: Math.round(panel?.getBoundingClientRect().width || 0),
      rootOverflow: root ? root.scrollWidth - root.clientWidth : 99,
      tabsOverflow: tabs ? tabs.scrollWidth - tabs.clientWidth : 99,
      toolbarOverflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 99,
      fieldOverflow: fields.filter(node => node.scrollWidth > node.clientWidth + 1).length,
    }
  })
  assert.equal(narrowLayout.panelWidth, 280)
  assert.equal(narrowLayout.rootOverflow, 0)
  assert.ok(narrowLayout.tabsOverflow <= 1, `280 页签横向溢出 ${narrowLayout.tabsOverflow}px`)
  assert.equal(narrowLayout.toolbarOverflow, 0)
  assert.equal(narrowLayout.fieldOverflow, 0)
  await narrowPage.evaluate(() => {
    const workbench = document.querySelector('.db-workbench')
    workbench?.classList.remove('db-scheme-light')
    workbench?.classList.add('db-dark')
  })
  await narrowPage.getByRole('tab', { name: '建表语句' }).click()
  await narrowPage.locator('.db-selection-ddl-code').waitFor()
  const darkOverflow = await narrowPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  assert.equal(darkOverflow, false)
  if (keepArtifacts) await narrowPage.screenshot({ path: resolve(outdir, 'narrow-dark.png') })
  await narrowPage.close()
  checks.push('280 抽屉与暗色主题：三页签/工具条/字段行无横向溢出，DDL 可读')

  if (keepArtifacts) {
    const shotPage = await newPage()
    await selection(shotPage).waitFor()
    await shotPage.screenshot({ path: resolve(outdir, 'detail.png') })
    await shotPage.getByRole('tab', { name: /^字段/ }).click()
    await shotPage.locator('.db-selection-field').first().waitFor()
    await shotPage.screenshot({ path: resolve(outdir, 'fields.png') })
    await shotPage.getByRole('button', { name: '查看表结构详情' }).click()
    await shotPage.locator('.db-structure-editor').waitFor()
    await shotPage.screenshot({ path: resolve(outdir, 'structure.png') })
    await shotPage.close()
  }
  await page.close()

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'actual ObjectHome + ObjectSelectionDetail + TableStructureEditor with fixture catalog/maintenance bridge', checks, pageErrors }
  console.log(JSON.stringify(report))
} catch (error) {
  if (pageErrors.length) console.error('pageErrors:', pageErrors)
  throw error
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
  if (!keepArtifacts) await rm(outdir, { recursive: true, force: true })
}