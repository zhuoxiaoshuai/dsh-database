import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/object-ddl')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'object-ddl-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { ObjectWorkspace } from './src/client/object-workspace.tsx'
      import { SchemaCache } from './src/client/schema/schema-cache.ts'
      import './src/client/style.css'

      const params = new URLSearchParams(location.search)
      const legacyDdl = params.get('legacy') === 'ddl'
      const calls = { catalog: 0, catalogInputs: [] as any[], preview: [], execute: [] }
      ;(window as any).__calls = calls
      const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
      const columns = [
        { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment' },
        { name: 'name', type: 'varchar(64)', nullable: 'NO' },
      ]
      const catalog = async (_connection: unknown, input: any) => {
        calls.catalog += 1
        calls.catalogInputs.push({ kind: input.kind, detailScope: input.detailScope ?? null })
        if (input.detailScope === 'definition') {
          return { collectedAt: '2026-12-20T00:00:00Z', source: 'fixture', detailScope: 'definition', definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE \`text\` (\\n  \`id\` bigint NOT NULL AUTO_INCREMENT,\\n  \`name\` varchar(64) NOT NULL,\\n  PRIMARY KEY (\`id\`)\\n) ENGINE=InnoDB;' }] } }
        }
        if (input.kind === 'tables') return { items: [{ schema: 'app', name: 'text', kind: 'TABLE', comment: '' }], collectedAt: '2026-12-20T00:00:00Z', source: 'fixture' }
        const columnsResult = { columns, collectedAt: '2026-12-20T00:00:00Z', source: 'fixture' }
        if (input.kind === 'columns') return columnsResult
        if (input.detailScope === 'keys') {
          return { ...columnsResult, detailScope: 'keys', primaryKeys: ['id'], indexes: { status: 'actual', values: [{ name: 'PRIMARY', columns: ['id'], unique: true }] }, constraints: { status: 'actual', values: [{ name: 'PRIMARY', type: 'primary', columns: ['id'] }] } }
        }
        return { ...columnsResult, primaryKeys: ['id'], indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] } }
      }
      const tableStats = async () => ({
        items: [{ name: 'text', comment: '文本表', engine: 'InnoDB', dataBytes: 16384, indexBytes: 49152, autoIncrement: 7, createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z', collation: 'utf8mb4_0900_ai_ci', tablespace: null }],
        source: 'fixture',
        collectedAt: '2026-12-21T00:00:00Z',
      })
      const cache = new SchemaCache(catalog, { tableStats })
      const bridge = {
        catalog,
        tableStats,
        maintenance: async (_connection: unknown, input: any) => {
          if (input.kind === 'capability') return { canEnable: true, id: 'cap-1', columns: [{ sourceColumn: 'id', resultColumn: 'id', editable: true }], identityColumns: ['id'], canUpdate: false, canInsert: false, canDelete: false }
          if (input.kind === 'enable') return { enabled: true }
          if (input.kind === 'reject') return { rejected: true }
          if (input.kind === 'ddl-preview') {
            calls.preview.push(input.operations)
            const steps = input.operations.map((op: any) => {
              if (op.kind === 'addColumn') return { kind: op.kind, sql: 'ALTER TABLE \`text\` ADD COLUMN \`' + op.column.name + '\` ' + op.column.type + (op.column.nullable ? ' NULL' : ' NOT NULL') + ';' }
              if (op.kind === 'addIndex') return { kind: op.kind, sql: 'ALTER TABLE \`text\` ADD INDEX \`' + op.name + '\` (\`' + (op.columns || []).join('\`, \`') + '\`);' }
              if (op.kind === 'dropColumn') return { kind: op.kind, sql: 'ALTER TABLE \`text\` DROP COLUMN \`' + op.name + '\`;' }
              return { kind: op.kind, sql: 'ALTER TABLE \`text\` ' + String(op.kind).toUpperCase() + ';' }
            })
            return { id: 'preview-' + calls.preview.length, schema: 'app', table: 'text', sqlMode: 'strict', steps, operations: input.operations, destructive: input.operations.some((op: any) => op.kind === 'dropColumn') }
          }
          if (input.kind === 'execute') {
            calls.execute.push(input.id)
            return { status: 'success', message: '已提交变更。', steps: [{ sql: 'ALTER TABLE \`text\` ADD COLUMN \`status\` varchar(16);', kind: 'addColumn', state: 'success' }] }
          }
          throw new Error('unexpected maintenance request: ' + input.kind)
        },
        browse: async () => ({ columns: ['id'], rows: [['1']], elapsedMs: 1 }),
      }

      function Host() {
        const [sub, setSub] = useState<any>(legacyDdl ? 'data' : 'columns')
        return <div className="db-workbench db-scheme-light" style={{ width: 980, height: 720, display: 'flex', flexDirection: 'column' }}>
          <output id="active-sub" hidden>{sub}</output>
          <ObjectWorkspace bridge={bridge as any} connection={connection as any} schema="app" table="text" isView={false} sub={sub} cache={cache} active initialDetail={legacyDdl ? 'ddl' : undefined} onSub={setSub} onStatus={() => {}} />
        </div>
      }
      createRoot(document.getElementById('app')).render(<Host />)
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app{display:flex;justify-content:center;padding:16px}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const pageErrors = []
const checks = []
const calls = page => page.evaluate(() => window.__calls)

try {
  const page = await browser.newPage({ viewport: { width: 1020, height: 780 } })
  page.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.locator('.db-object-subnav').waitFor()
  const labels = await page.locator('.db-object-subnav .db-result-tabs button').evaluateAll(nodes => nodes.map(node => (node.textContent || '').replace(/\d+/g, '').trim()))
  assert.deepEqual(labels, ['数据', '字段', '索引', '约束', '表注释', '变更预览'])
  assert.equal(await page.locator('.db-object-subnav .db-result-tabs button', { hasText: '建表语句' }).count(), 0, '顶部不再有建表语句页签')
  assert.equal(await page.locator('.db-object-subnav .db-result-tabs button', { hasText: '修改语句' }).count(), 0, '修改语句并入变更预览')
  checks.push('表详情页签为 数据 / 字段 / 索引 / 约束 / 表注释 / 变更预览，顶部无建表语句与修改语句页签')

  // 右侧 40px 图标轨浮层：默认收起 → 表详情 → 建表语句（复制/下载/刷新）→ 关闭再开回到表详情
  assert.equal(await page.locator('.db-object-detail-panel').count(), 0)
  await page.locator('.db-detail-rail-btn[aria-label="表详情"]').click()
  const panel = page.locator('.db-object-detail-panel')
  await panel.waitFor()
  assert.deepEqual(await panel.locator('.db-inline-side-tabs>button').allTextContents(), ['表详情', '建表语句'])
  await panel.getByText('唯一 1').waitFor()
  await panel.getByText('文本表').waitFor()
  const workspaceDetail = await panel.locator('.db-inline-side-info').textContent()
  assert.match(workspaceDetail, /主键/)
  assert.match(workspaceDetail, /1 个 · 唯一 1/)
  assert.match(workspaceDetail, /占用空间/)
  assert.match(workspaceDetail, /索引大小/)
  assert.match(workspaceDetail, /utf8mb4/)
  assert.match(workspaceDetail, /文本表/, 'MySQL 空目录注释不得覆盖统计通道的真实表注释')
  assert.equal((await calls(page)).catalogInputs.filter(item => item.detailScope === 'keys').length, 1, '打开表详情时按需读取一次索引与约束')
  await panel.getByRole('tab', { name: '建表语句' }).click()
  await page.locator('.db-inline-side-ddl-code').waitFor()
  assert.match(await page.locator('.db-inline-side-ddl-code').textContent(), /CREATE TABLE `text`/)
  assert.equal(await panel.locator('.db-object-panel, [aria-label="建表语句"]').count(), 0, '建表语句不再作为主区面板')
  const beforeRefresh = (await calls(page)).catalog
  const downloadPromise = page.waitForEvent('download')
  await panel.getByRole('button', { name: '下载建表语句' }).click()
  const download = await downloadPromise
  assert.equal(download.suggestedFilename(), 'text-definition.sql')
  assert.match(await readFile(await download.path(), 'utf8'), /CREATE TABLE `text`/)
  await panel.getByRole('button', { name: '刷新建表语句' }).click()
  await page.waitForFunction(count => window.__calls.catalog > count, beforeRefresh)
  await panel.locator('.db-inline-side-close').click()
  await page.locator('.db-object-detail-panel').waitFor({ state: 'detached' })
  await page.locator('.db-detail-rail-btn[aria-label="表详情"]').click()
  await page.locator('.db-object-detail-panel').waitFor()
  assert.equal((await page.locator('.db-object-detail-panel .db-inline-side-tabs>button.is-active').textContent()).trim(), '表详情')
  await page.locator('.db-object-detail-panel .db-inline-side-close').click()
  checks.push('右侧图标轨浮层承载表详情/建表语句：默认收起，建表语句支持下载 .sql 与刷新，关闭再开默认表详情')

  // 进入编辑态：新增字段 + 索引，切页签草稿保留，变更预览由宿主生成 SQL 并执行
  await page.getByRole('button', { name: '编辑结构' }).click()
  await page.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  assert.equal(await page.getByRole('button', { name: '完成编辑' }).count(), 1)
  await page.getByRole('button', { name: '新增字段' }).click()
  const newRow = page.locator('.db-inline-grid tbody tr').last()
  await newRow.locator('input[data-column-prop="name"]').fill('status')
  await newRow.locator('td').nth(1).locator('select').selectOption('varchar(16)')
  await page.getByRole('tab', { name: /^索引/ }).click()
  await page.getByRole('button', { name: '新增索引' }).click()
  const newIndex = page.locator('.db-inline-index-grid tbody tr').last()
  await newIndex.locator('input[data-index-key]').fill('idx_status')
  await newIndex.locator('.db-inline-picker-trigger').click()
  await page.locator('.db-inline-picker-pop .db-inline-picker-option').filter({ hasText: 'name' }).click()
  await page.keyboard.press('Escape')
  await page.locator('.db-inline-picker-pop').waitFor({ state: 'detached' })
  await page.getByRole('tab', { name: /^字段/ }).click()
  assert.equal(await page.locator('.db-inline-grid tbody tr').count(), 3, '切换页签后新增字段草稿保留')
  assert.equal(await page.locator('.db-inline-grid tbody tr').last().locator('input[data-column-prop="name"]').inputValue(), 'status')
  await page.getByRole('tab', { name: /^变更预览/ }).click()
  const preview = page.locator('.db-inline-preview-panel')
  await preview.waitFor()
  await page.waitForFunction(() => {
    const sql = document.querySelector('.db-inline-sql-code')?.textContent || ''
    return sql.includes('ADD COLUMN `status`') && sql.includes('ADD INDEX `idx_status`')
  })
  assert.match(await preview.textContent(), /新增 2/)
  const combinedSql = await page.locator('.db-inline-sql-code').textContent()
  assert.ok(combinedSql.trim().endsWith(';') && (combinedSql.match(/^ALTER TABLE /gm) || []).length === 1, '两条变更默认合并为一条带分号语句')
  await preview.getByRole('button', { name: '执行变更' }).click()
  await page.waitForFunction(() => document.querySelector('.db-inline-preview-status')?.textContent?.includes('已执行'))
  assert.equal(await page.locator('.db-inline-outcome').count(), 0, '成功后不弹提示横幅')
  assert.equal(await page.getByRole('button', { name: '编辑结构' }).count(), 1, '执行成功后退出编辑态')
  assert.equal(await page.locator('.db-inline-sql-code').count(), 1, '变更预览保留已执行 SQL')
  checks.push('详情页内联编辑：新增字段与索引跨页签保留草稿，变更预览显示宿主 SQL 并执行成功，执行后退出编辑且保留已执行 SQL')

  // 旧页签兼容：sub=ddl 映射到数据页并打开右侧建表语句
  const legacy = await browser.newPage({ viewport: { width: 1020, height: 780 } })
  legacy.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await legacy.goto(`http://127.0.0.1:${server.address().port}/?legacy=ddl`)
  await legacy.locator('.db-object-detail-panel').waitFor()
  assert.equal((await legacy.locator('.db-object-detail-panel .db-inline-side-tabs>button.is-active').textContent()).trim(), '建表语句')
  await legacy.locator('.db-inline-side-ddl-code').waitFor()
  assert.match(await legacy.locator('.db-inline-side-ddl-code').textContent(), /CREATE TABLE `text`/)
  assert.equal((await legacy.locator('#active-sub').textContent()).trim(), 'data')
  await legacy.close()
  checks.push('旧页签 sub=ddl 兼容：映射到数据页并自动展开右侧建表语句')

  // 布局：多宽度不产生页面横向溢出
  for (const width of [1440, 980, 640]) {
    await page.setViewportSize({ width, height: 760 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `${width}px 页面横向溢出`)
  }
  checks.push('1440/980/640 多宽度无页面横向溢出')

  assert.deepEqual(pageErrors, [])
  console.log(JSON.stringify({ status: 'PASS', evidence: 'actual ObjectWorkspace with fixture catalog/maintenance bridge', checks, pageErrors }))
} catch (error) {
  if (pageErrors.length) console.error('pageErrors:', pageErrors)
  throw error
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
  await rm(outdir, { recursive: true, force: true })
}