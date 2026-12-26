import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/table-structure-editor')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'table-structure-editor-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { ObjectWorkspace } from './src/client/object-workspace.tsx'
      import { SchemaCache } from './src/client/schema/schema-cache.ts'
      import { ConfirmationHost } from './src/client/workspace/parts/overlay/confirm.tsx'
      import { allowNavigation } from './src/client/workspace/parts/navigation-guard.ts'
      import './src/client/style.css'

      const columns = [
        { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment', comment: '主键' },
        { name: 'name', type: 'varchar(64)', nullable: 'NO', key: 'UNI', comment: '姓名', collation: 'utf8mb4_bin' },
        { name: 'remark', type: 'varchar(255)', nullable: 'YES', defaultValue: null, comment: '备注' },
        { name: 'computed', type: 'int', nullable: 'YES', generated: '1', comment: '生成列' },
      ]
      const indexes = [{ name: 'PRIMARY', columns: ['id'], unique: true }, { name: 'idx_name', columns: ['name'], unique: true }]
      const constraints = [{ name: 'PRIMARY', type: 'primary', columns: ['id'] }]
      let tableComment = '用户表'
      const calls = { catalog: 0, preview: [], execute: [], reject: 0, enable: 0 }
      let lastSteps = []
      let maintenanceEnabled = false
      ;(window as any).__calls = calls

      const quote = (value: string) => "'" + String(value).replaceAll("'", "''") + "'"
      const makeSteps = (operations: any[]) => operations.map((op: any) => {
        if (op.kind === 'addColumn') return { kind: op.kind, sql: 'ALTER TABLE \`users\` ADD COLUMN \`' + op.column.name + '\` ' + op.column.type + (op.column.nullable ? ' NULL' : ' NOT NULL') }
        if (op.kind === 'dropColumn') return { kind: op.kind, sql: 'ALTER TABLE \`users\` DROP COLUMN \`' + op.name + '\`' }
        if (op.kind === 'modifyColumn') return { kind: op.kind, sql: 'ALTER TABLE \`users\` MODIFY COLUMN \`' + op.column.name + '\` ' + op.column.type + (op.column.nullable ? ' NULL' : ' NOT NULL') }
        if (op.kind === 'renameColumn') return { kind: op.kind, sql: 'ALTER TABLE \`users\` RENAME COLUMN \`' + op.name + '\` TO \`' + op.rename + '\`' }
        if (op.kind === 'columnComment') return { kind: op.kind, sql: 'ALTER TABLE \`users\` MODIFY COLUMN \`' + op.column.name + '\` COMMENT ' + quote(op.comment) }
        if (op.kind === 'addIndex') return { kind: op.kind, sql: 'CREATE ' + (op.unique ? 'UNIQUE ' : '') + 'INDEX \`' + op.name + '\` ON \`users\` (' + (op.columns || []).map((name: string) => '\`' + name + '\`').join(', ') + ')' }
        if (op.kind === 'dropIndex') return { kind: op.kind, sql: 'DROP INDEX \`' + op.name + '\` ON \`users\`' }
        if (op.kind === 'addConstraint') {
          if (op.type === 'primary') return { kind: op.kind, sql: 'ALTER TABLE \`users\` ADD CONSTRAINT \`' + op.name + '\` PRIMARY KEY (' + (op.columns || []).map((name: string) => '\`' + name + '\`').join(', ') + ')' }
          return { kind: op.kind, sql: 'ALTER TABLE \`users\` ADD CONSTRAINT \`' + op.name + '\` UNIQUE (' + (op.columns || []).map((name: string) => '\`' + name + '\`').join(', ') + ')' }
        }
        if (op.kind === 'dropConstraint') return { kind: op.kind, sql: 'ALTER TABLE \`users\` DROP CONSTRAINT \`' + op.name + '\`' }
        if (op.kind === 'comment') return { kind: op.kind, sql: 'ALTER TABLE \`users\` COMMENT = ' + quote(op.comment) }
        return { kind: String(op.kind), sql: 'ALTER TABLE \`users\` ' + String(op.kind).toUpperCase() }
      })
      const catalogPayload = () => ({
        columns,
        indexes: { status: 'actual', values: indexes },
        constraints: { status: 'actual', values: constraints },
        primaryKeys: { status: 'actual', values: ['id'] },
        collectedAt: '2026-12-21T00:00:00Z', source: 'fixture',
      })
      const definitionPayload = () => ({
        collectedAt: '2026-12-21T00:00:00Z', source: 'fixture', detailScope: 'definition',
        definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE \`users\` (\\n  \`id\` bigint NOT NULL AUTO_INCREMENT,\\n  PRIMARY KEY (\`id\`)\\n) ENGINE=InnoDB' + (tableComment ? ' COMMENT=' + quote(tableComment) : '') + ';' }] },
      })
      const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
      const catalog = async (_connection: unknown, input: any) => {
        calls.catalog += 1
        if (input.detailScope === 'definition') return definitionPayload()
        if (input.kind === 'tables') return { items: [{ schema: 'app', name: 'users', kind: 'TABLE', comment: tableComment }], collectedAt: '2026-12-21T00:00:00Z', source: 'fixture' }
        if (input.kind === 'columns') return { columns, collectedAt: '2026-12-21T00:00:00Z', source: 'fixture' }
        return catalogPayload()
      }
      const cache = new SchemaCache(catalog)
      const bridge = {
        catalog,
        maintenance: async (_connection: unknown, input: any) => {
          if (input.kind === 'capability') return { canEnable: true, id: 'cap-1', columns: columns.map((column: any) => ({ sourceColumn: column.name, resultColumn: column.name, editable: true })), identityColumns: ['id'], canUpdate: false, canInsert: false, canDelete: false }
          if (input.kind === 'enable') { maintenanceEnabled = input.enabled === true; calls.enable += 1; return { enabled: maintenanceEnabled } }
          if (input.kind === 'reject') { calls.reject += 1; return { rejected: true } }
          if (!maintenanceEnabled) throw new Error('请先人工开启此连接的维护模式。')
          if (input.kind === 'ddl-preview') {
            calls.preview.push(input.operations)
            const steps = makeSteps(input.operations)
            lastSteps = steps
            return {
              id: 'preview-' + calls.preview.length,
              schema: 'app', table: input.table || 'users', sqlMode: 'strict',
              steps, sql: steps.map((step: any) => step.sql).join('\\n'), operations: input.operations,
              before: catalogPayload(),
              destructive: input.operations.some((op: any) => ['modifyColumn', 'renameColumn', 'dropColumn', 'dropTable', 'truncateTable'].includes(op.kind)),
            }
          }
          if (input.kind === 'execute') {
            calls.execute.push(input)
            return { status: 'success', message: '已按顺序执行。', steps: lastSteps.map((step: any) => ({ ...step, state: 'success' })) }
          }
          throw new Error('unexpected maintenance request: ' + input.kind)
        },
        browse: async () => ({ columns: ['id', 'name', 'remark'], rows: [['1', 'Alice', 'note']], elapsedMs: 1 }),
      }

      const closeMode = new URLSearchParams(location.search).has('close')
      function Host() {
        const [sub, setSub] = useState<any>('columns')
        const [closed, setClosed] = useState(false)
        const requestClose = async () => {
          if (await allowNavigation({ connectionId: 'fixture', pageId: 'object-close-test' }, 'close-page')) setClosed(true)
        }
        return <ConfirmationHost>
          {closed ? <div id="fixture-closed">closed</div> : <div className="db-workbench db-scheme-light" style={{ width: '100%', maxWidth: 980, height: 720, display: 'flex', flexDirection: 'column' }}>
            <output id="active-sub" hidden>{sub}</output>
            <ObjectWorkspace bridge={bridge as any} connection={connection as any} schema="app" table="users" isView={false} sub={sub} cache={cache} active onSub={setSub} onStatus={() => {}} navigationId="object-close-test" />
            {closeMode && <button type="button" id="fixture-close-tab" style={{ position: 'fixed', right: 8, bottom: 8, zIndex: 100 }} onClick={() => void requestClose()}>关闭页签</button>}
          </div>}
        </ConfirmationHost>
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
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#app{display:flex;justify-content:center;padding:16px;box-sizing:border-box}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const pageErrors = []
const checks = []
const calls = page => page.evaluate(() => window.__calls)
const fieldRow = (page, name) => page.locator(`.db-inline-grid:not(.db-inline-readonly-grid) tbody tr[data-column-name="${name}"]`)

const stubClipboard = page => page.addInitScript(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__copiedText = text } } })
})
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } })
  await stubClipboard(page)
  page.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.locator('.db-object-subnav').waitFor()
  assert.equal(await page.locator('.db-inline-pane').count(), 1)
  assert.equal(await page.locator('.db-inline-readonly-grid tbody tr').count(), 4)
  assert.equal(await page.getByRole('button', { name: /维护表结构/ }).count(), 0, '不再有独立维护弹窗入口')
  checks.push('进入表详情即为只读字段页，无独立维护表结构弹窗入口')

  // 1. 点击编辑结构：不换页签/不换页面，只把只读单元格替换为行内控件
  const subBefore = await page.locator('#active-sub').textContent()
  await page.getByRole('button', { name: '编辑结构' }).click()
  await page.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  assert.equal(await page.locator('#active-sub').textContent(), subBefore, '进入编辑不切页签')
  assert.equal(await page.getByRole('button', { name: '完成编辑' }).count(), 1)
  assert.deepEqual(await page.locator('.db-inline-edit-actions>button').allTextContents(), ['放弃修改', '完成编辑'], '完成编辑旁提供放弃修改')
  assert.equal(await page.locator('.db-object-subnav .db-result-tabs>button').count(), 6)
  checks.push('单按钮进入编辑：不切换页签、不跳转页面，字段表格直接变为行内控件')

  // 2. 字段行内编辑：已有字段改类型/NULL/默认值/注释，新增与撤销删除
  const remark = fieldRow(page, 'remark')
  await remark.locator('td').nth(1).locator('select').selectOption('varchar(128)')
  await remark.locator('td').nth(2).locator('input[type=checkbox]').uncheck()
  await remark.locator('td').nth(4).locator('input').fill("'abc'")
  await remark.locator('td').nth(6).locator('input').fill('备注（改）')
  await remark.locator('input[data-column-prop="name"]').fill('note')
  const renamed = fieldRow(page, 'note')
  await renamed.waitFor()
  assert.equal(await renamed.locator('.db-inline-badge.is-edit').count(), 1, '已有字段改名后标记为修改')
  assert.equal(await page.locator('.db-inline-grid tbody tr[data-column-name="remark"]').count(), 0)
  const rowActions = await renamed.locator('td.db-inline-actions').evaluate(cell => {
    const bounds = cell.getBoundingClientRect()
    return [...cell.querySelectorAll('button')].map(button => {
      const rect = button.getBoundingClientRect()
      return { right: rect.right, width: rect.width, cellRight: bounds.right }
    })
  })
  assert.equal(rowActions.length, 2, '修改行同时展示撤销和删除按钮')
  assert.ok(rowActions.every(item => item.width > 0 && item.right <= item.cellRight + 1), '操作列两个按钮不被右侧裁切')
  await page.getByRole('button', { name: '新增字段' }).click()
  const newRow = page.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last()
  await newRow.locator('input[data-column-prop="name"]').fill('status')
  await newRow.locator('td').nth(1).locator('select').selectOption('varchar(16)')
  await page.getByRole('button', { name: '删除字段 status' }).click()
  assert.equal(await page.locator('.db-inline-grid tbody tr').count(), 4, '删除新增字段后恢复 4 行')
  await page.getByRole('button', { name: '新增字段' }).click()
  const newRow2 = page.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last()
  await newRow2.locator('input[data-column-prop="name"]').fill('status')
  await newRow2.locator('td').nth(1).locator('select').selectOption('varchar(16)')
  assert.equal(await newRow2.locator('.db-inline-badge.is-new').count(), 1)
  checks.push('字段页支持已有字段类型/NULL/默认值/注释/名称行内修改，新增字段可删除并重新新增')

  // 3. 索引：改类型、字段选择器排序、改名（drop + add）
  await page.getByRole('tab', { name: /^索引/ }).click()
  const indexRows = page.locator('.db-inline-index-grid tbody tr')
  await indexRows.first().waitFor()
  assert.equal(await indexRows.count(), 1, '主键索引归约束页，索引列表只展示二级索引')
  const idxRow = indexRows.first()
  await idxRow.locator('select').selectOption('normal')
  await idxRow.locator('.db-inline-picker-trigger').click()
  await page.locator('.db-inline-picker-pop .db-inline-picker-option').filter({ hasText: 'note' }).click()
  assert.equal(await page.locator('.db-inline-picker-pop .db-inline-picker-chip').count(), 2)
  await page.locator('.db-inline-picker-pop .db-inline-picker-chip').nth(1).locator('button[title="前移"]').click()
  await page.keyboard.press('Escape')
  await page.locator('.db-inline-picker-pop').waitFor({ state: 'detached' })
  const idxNameInput = idxRow.locator('input[data-index-key]')
  await idxNameInput.fill('idx_full')
  const chips = await idxRow.locator('.db-inline-field-chip').allTextContents()
  assert.deepEqual(chips.map(text => text.replace(/\d+/g, '')), ['note', 'name'])
  checks.push('索引页可改类型、字段选择器可加字段并前移调整顺序、索引名可改')

  // 4. 约束：新增唯一约束，字段选择器选 name
  await page.getByRole('tab', { name: /^约束/ }).click()
  await page.locator('.db-inline-constraint-grid tbody tr').first().waitFor()
  await page.getByRole('button', { name: '新增约束' }).click()
  const newConstraint = page.locator('.db-inline-constraint-grid tbody tr').last()
  await newConstraint.locator('input[data-constraint-key]').fill('uni_name')
  await newConstraint.locator('.db-inline-picker-trigger').click()
  const constraintPicker = page.locator('.db-inline-picker-pop')
  await constraintPicker.waitFor()
  const reserved = constraintPicker.locator('.db-inline-picker-selected')
  assert.equal(await reserved.count(), 1, '未选字段时也保留已选区')
  assert.equal(await reserved.locator('.db-inline-picker-chip').count(), 0)
  const reservedBox = await reserved.boundingBox()
  const listBefore = await constraintPicker.locator('.db-inline-picker-list').boundingBox()
  assert.ok(reservedBox && reservedBox.height >= 65 && reservedBox.height <= 67, `已选区默认保留两行高度，实际 ${reservedBox?.height}`)
  await constraintPicker.locator('.db-inline-picker-option').filter({ hasText: 'name' }).click()
  await constraintPicker.locator('.db-inline-picker-chip').first().waitFor()
  const filledBox = await reserved.boundingBox()
  const listAfter = await constraintPicker.locator('.db-inline-picker-list').boundingBox()
  assert.ok(filledBox && Math.abs(filledBox.height - reservedBox.height) < 0.5, '选中字段后已选区高度不变化')
  assert.ok(listBefore && listAfter && Math.abs(listAfter.y - listBefore.y) < 0.5, '选中字段后选项列表不下移')
  await page.keyboard.press('Escape')
  await constraintPicker.waitFor({ state: 'detached' })
  assert.match(await newConstraint.textContent(), /name/)
  checks.push('约束页可新增约束并选择字段，已有主键约束行展示编辑控件')

  // 5. 表注释：编辑并展示原注释/新注释对照
  await page.getByRole('tab', { name: /^表注释/ }).click()
  const textarea = page.locator('.db-inline-textarea')
  await textarea.fill('用户表（改）')
  assert.match(await page.locator('.db-inline-comment-head').textContent(), /表注释[\s\S]*6 \/ \d+/)
  assert.match(await page.locator('.db-inline-comment-diff').textContent(), /修改[\s\S]*原注释[\s\S]*用户表[\s\S]*→[\s\S]*用户表（改）/)
  checks.push('表注释页只读时可直接进入编辑，展示原注释→新注释对照与字数计数')

  // 6. 变更预览：宿主生成全部 SQL，每条带分号可直接执行，不安全合并时自动拆分并静默复制
  await page.getByRole('tab', { name: /^变更预览/ }).click()
  await page.locator('.db-inline-preview-panel').waitFor()
  await page.waitForFunction(() => {
    const sql = document.querySelector('.db-inline-sql-code')?.textContent || ''
    return sql.includes('RENAME COLUMN `remark` TO `note`')
      && sql.includes('MODIFY COLUMN `note` varchar(128) NOT NULL')
      && sql.includes('ADD COLUMN `status` varchar(16)')
      && sql.includes('DROP INDEX `idx_name`')
      && sql.includes('ADD CONSTRAINT `uni_name` UNIQUE (`name`)')
      && sql.includes("COMMENT = '用户表（改）'")
  })
  const previewSql = await page.locator('.db-inline-sql-code').textContent()
  assert.match(previewSql, /CREATE INDEX `idx_full` ON `users` \(`note`, `name`\)/)
  const previewStatements = previewSql.split('\n').filter(Boolean)
  assert.ok(previewStatements.length > 1 && previewStatements.every(line => line.trim().endsWith(';')), '混合 DDL 自动拆分且每条语句均以分号结尾')
  assert.equal(await page.getByRole('button', { name: '合并一句' }).count(), 0, '不可安全合并时不展示合并切换')
  assert.match(await page.locator('.db-inline-preview-panel').textContent(), /类型 varchar\(255\) → varchar\(128\)/)
  assert.match(await page.locator('.db-inline-preview-panel').textContent(), /字段 \(name\) → \(note, name\)/)
  assert.equal(await page.locator('.db-inline-sql-code').evaluate(el => getComputedStyle(el).userSelect), 'text', '执行语句可直接选中文本')
  assert.equal(await page.getByLabel('输入表名确认').count(), 0, '不再展示输入表名确认框')
  assert.equal(await page.getByText('需确认表名', { exact: true }).count(), 0)
  await page.getByRole('button', { name: '复制执行语句' }).click()
  await page.waitForFunction(text => window.__copiedText === text, previewSql)
  assert.equal(await page.locator('.db-info-note').filter({ hasText: '已复制' }).count(), 0, '复制后不出现已复制提示')
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('.db-inline-commit-bar button')].find(item => item.textContent?.includes('执行变更'))
    return button && !button.disabled
  })
  await page.getByRole('button', { name: '执行变更' }).click()
  await page.waitForFunction(() => document.querySelector('.db-inline-preview-status')?.textContent?.includes('已执行'))
  assert.equal(await page.locator('.db-inline-outcome').count(), 0, '成功执行后不弹出提示横幅')
  assert.equal(await page.locator('.db-info-note').count(), 0, '成功后不出现结构变更已执行提示')
  assert.equal((await calls(page)).execute.length, 1)
  assert.equal(await page.getByRole('button', { name: '编辑结构' }).count(), 1, '执行后自动退出编辑态')
  assert.match(await page.locator('.db-inline-sql-code').textContent(), /ADD COLUMN `status`/, '执行后保留已执行 SQL')
  await page.getByRole('button', { name: '复制已执行 SQL' }).click()
  await page.waitForFunction(() => /ADD COLUMN `status`/.test(window.__copiedText || ''))
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    document.execCommand = command => {
      window.__fallbackCopied = document.querySelector('textarea')?.value || ''
      return command === 'copy'
    }
  })
  await page.getByRole('button', { name: '复制已执行 SQL' }).click()
  await page.waitForFunction(() => /ADD COLUMN `status`/.test(window.__fallbackCopied || ''))
  assert.equal(await page.locator('.db-inline-commit-bar').count(), 0, '执行后不再显示提交栏')
  checks.push('变更预览独立页签：混合 DDL 自动拆分且每条带分号可复制（静默无提示），无输入表名确认与无分号语句，执行成功后仅显示已执行状态并保留已执行结果')

  // 7. 完成编辑：有未执行变更时弹是否提交确认；可直接提交，变更预览作为弹窗按钮按需展开，不强制切页签
  const guard = await browser.newPage({ viewport: { width: 1180, height: 820 } })
  await stubClipboard(guard)
  guard.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await guard.goto(`http://127.0.0.1:${server.address().port}/`)
  await guard.locator('.db-object-subnav').waitFor()
  await guard.getByRole('button', { name: '编辑结构' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  await guard.getByRole('button', { name: '新增字段' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('submit_col')
  await guard.getByRole('button', { name: '新增字段' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('submit_col2')
  await guard.getByRole('button', { name: '完成编辑' }).click()
  const submitDialog = guard.getByRole('dialog', { name: '是否提交表结构变更？' })
  await submitDialog.waitFor()
  assert.equal(await guard.locator('#active-sub').textContent(), 'columns', '完成编辑不强制切到变更预览页签')
  assert.equal(await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').count(), 1, '弹窗期间仍停留在字段编辑页')
  assert.equal(await guard.getByText('是否放弃修改？').count(), 0, '完成编辑不弹放弃修改')
  assert.equal(await submitDialog.getByRole('button', { name: '放弃修改' }).count(), 0)
  await guard.waitForFunction(() => {
    const button = [...document.querySelectorAll('.db-inline-submit-dialog .db-dialog-footer button')].find(item => item.textContent?.includes('提交变更'))
    return button && !button.disabled
  })
  assert.match(await submitDialog.textContent(), /2 项表结构变更/)
  assert.match(await submitDialog.textContent(), /新增 2[\s\S]*submit_col[\s\S]*submit_col2/)
  assert.equal(await submitDialog.getByLabel('输入表名确认').count(), 0, '提交弹窗不再要求输入表名')
  assert.equal(await submitDialog.getByRole('button', { name: '取消', exact: true }).isDisabled(), false)
  assert.equal(await guard.locator('.db-inline-submit-preview').count(), 0, '变更预览默认收起')
  await submitDialog.getByRole('button', { name: '变更预览' }).click()
  await guard.waitForFunction(() => document.querySelector('.db-inline-submit-preview .db-inline-sql-code')?.textContent?.includes('ADD COLUMN `submit_col`'))
  const dialogCombined = await guard.locator('.db-inline-submit-preview .db-inline-sql-code').textContent()
  assert.ok(dialogCombined.includes('ADD COLUMN `submit_col2`') && dialogCombined.trim().endsWith(';'), '弹窗 SQL 默认合并并可执行')
  assert.equal((dialogCombined.match(/^ALTER TABLE /gm) || []).length, 1)
  assert.equal(await submitDialog.locator('.db-inline-sql-mode').count(), 0, '合并/拆分切换只在变更预览页签，不放进提交弹窗')
  assert.equal(await submitDialog.getByRole('button', { name: '拆分多条' }).count(), 0)
  assert.equal(await submitDialog.getByRole('button', { name: '合并一句' }).count(), 0)
  await submitDialog.getByRole('button', { name: '复制执行语句' }).click()
  await guard.waitForFunction(text => window.__copiedText === text, dialogCombined)
  await submitDialog.getByRole('button', { name: '取消', exact: true }).click()
  await submitDialog.waitFor({ state: 'detached' })
  assert.equal(await guard.getByRole('button', { name: '完成编辑' }).count(), 1, '取消提交后仍在编辑态')
  assert.equal(await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').count(), 1, '取消提交后保留草稿行内编辑')
  assert.equal(await guard.locator('#active-sub').textContent(), 'columns', '取消提交后仍在字段页签')
  const executeBefore = (await calls(guard)).execute.length
  await guard.getByRole('button', { name: '完成编辑' }).click()
  await guard.getByRole('dialog', { name: '是否提交表结构变更？' }).waitFor()
  await guard.waitForFunction(() => {
    const button = [...document.querySelectorAll('.db-inline-submit-dialog .db-dialog-footer button')].find(item => item.textContent?.includes('提交变更'))
    return button && !button.disabled
  })
  await guard.getByRole('dialog', { name: '是否提交表结构变更？' }).getByRole('button', { name: '提交变更' }).click()
  await guard.waitForFunction(before => (window.__calls.execute || []).length > before, executeBefore)
  await guard.getByRole('button', { name: '编辑结构' }).waitFor()
  await guard.getByRole('dialog', { name: '是否提交表结构变更？' }).waitFor({ state: 'detached' })
  assert.equal(await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').count(), 0)
  assert.equal(await guard.locator('.db-info-note').count(), 0, '提交成功后不出现结构变更已执行提示')
  const submitted = (await calls(guard)).execute.at(-1)
  assert.equal(submitted.confirmed, true)
  assert.equal('targetName' in submitted, false, '表结构内联编辑提交不带表名确认参数')
  checks.push('有未执行变更时点击完成编辑弹出是否提交确认（无输入表名）：变更预览按需展开并可复制 SQL，直接点提交变更即执行，不再弹放弃修改或成功提示')

  // 8. 预览离开即 reject 未执行计划
  const rejectBefore = (await calls(guard)).reject
  await guard.getByRole('button', { name: '编辑结构' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  await guard.getByRole('button', { name: '新增字段' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('temp2')
  await guard.getByRole('button', { name: '新增字段' }).click()
  await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('temp3')
  await guard.getByRole('tab', { name: /^变更预览/ }).click()
  await guard.waitForFunction(() => (window.__calls.preview || []).length > 0)
  await guard.waitForFunction(() => {
    const sql = document.querySelector('.db-inline-sql-code')?.textContent || ''
    return sql.includes('ADD COLUMN `temp2`') && sql.includes('ADD COLUMN `temp3`') && sql.trim().endsWith(';')
  })
  const mergeableCombined = await guard.locator('.db-inline-sql-code').textContent()
  assert.equal((mergeableCombined.match(/^ALTER TABLE /gm) || []).length, 1, '同表不同字段变更默认合并为一条')
  const previewSqlTools = guard.locator('.db-inline-preview-sql .db-inline-preview-col-label')
  assert.deepEqual(await previewSqlTools.locator('.db-inline-sql-mode button').allTextContents(), ['合并一句', '拆分多条'], '合并/拆分切换位于变更预览页签 SQL 工具条')
  await guard.getByRole('button', { name: '拆分多条' }).click()
  await guard.waitForFunction(() => (document.querySelector('.db-inline-sql-code')?.textContent?.match(/^ALTER TABLE /gm) || []).length === 2)
  const mergeableSplit = await guard.locator('.db-inline-sql-code').textContent()
  assert.ok(mergeableSplit.split('\n').every(line => line.trim().endsWith(';')), '拆分后每条语句都带分号')
  await guard.getByRole('button', { name: '复制执行语句' }).click()
  await guard.waitForFunction(text => window.__copiedText === text, mergeableSplit)
  await guard.getByRole('button', { name: '合并一句' }).click()
  await guard.waitForFunction(text => document.querySelector('.db-inline-sql-code')?.textContent === text, mergeableCombined)
  await guard.getByRole('tab', { name: /^字段/ }).click()
  await guard.waitForFunction(count => window.__calls.reject > count, rejectBefore)
  assert.equal(await guard.locator('.db-inline-grid:not(.db-inline-readonly-grid)').count(), 1, '离开预览回到编辑草稿仍在')
  checks.push('离开变更预览自动 reject 未执行计划，回到字段页草稿仍保留')

  // 8b. 删除字段不再要求输入表名：提交弹窗直接可提交
  await fieldRow(guard, 'remark').getByRole('button', { name: '删除字段 remark' }).click()
  await guard.getByRole('button', { name: '完成编辑' }).click()
  const destructiveDialog = guard.getByRole('dialog', { name: '是否提交表结构变更？' })
  await destructiveDialog.waitFor()
  await guard.waitForFunction(() => {
    const button = [...document.querySelectorAll('.db-inline-submit-dialog .db-dialog-footer button')].find(item => item.textContent?.includes('提交变更'))
    return button && !button.disabled
  })
  assert.equal(await destructiveDialog.locator('.db-inline-submit-destructive').count(), 0, '删除字段不再展示红色输入确认块')
  assert.equal(await destructiveDialog.getByLabel('输入表名确认').count(), 0, '删除字段不再要求输入表名')
  assert.equal(await destructiveDialog.getByRole('button', { name: '提交变更' }).isEnabled(), true, '删除字段可直接提交')
  await destructiveDialog.getByRole('button', { name: '变更预览' }).click()
  await guard.waitForFunction(() => document.querySelector('.db-inline-submit-preview .db-inline-sql-code')?.textContent?.includes('DROP COLUMN `remark`'))
  assert.match(await guard.locator('.db-inline-submit-preview .db-inline-sql-code').textContent(), /DROP COLUMN `remark`[\s\S]*;\s*$/, '删除字段 SQL 合并后仍以分号结尾可直接执行')
  await destructiveDialog.getByRole('button', { name: '取消', exact: true }).click()
  await destructiveDialog.waitFor({ state: 'detached' })
  assert.equal(await guard.getByRole('button', { name: '完成编辑' }).count(), 1, '取消删除字段提交后仍留在编辑态')
  checks.push('提交弹窗遇到删除字段等破坏性变更时不再展示输入表名确认，SQL 带分号可直接提交')
  await guard.close()

  // 9. 窄屏不横向溢出
  for (const width of [980, 640]) {
    await page.setViewportSize({ width, height: 760 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `${width}px 页面横向溢出`)
  }
  checks.push('980/640 窄屏无页面横向溢出')

  // 10. 放弃修改：完成编辑旁入口与关闭页签确认都必须真正生效
  const closer = await browser.newPage({ viewport: { width: 1180, height: 820 } })
  closer.on('pageerror', error => pageErrors.push(error.stack || error.message))
  await closer.goto(`http://127.0.0.1:${server.address().port}/?close=1`)
  await closer.locator('.db-object-subnav').waitFor()
  await closer.getByRole('button', { name: '编辑结构' }).click()
  await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  assert.deepEqual(await closer.locator('.db-inline-edit-actions>button').allTextContents(), ['放弃修改', '完成编辑'])
  await closer.getByRole('button', { name: '放弃修改' }).click()
  await closer.getByRole('button', { name: '编辑结构' }).waitFor()
  assert.equal(await closer.getByRole('dialog', { name: '是否放弃修改？' }).count(), 0, '没有修改时直接退出编辑')
  await closer.getByRole('button', { name: '编辑结构' }).click()
  await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  await closer.getByRole('button', { name: '新增字段' }).click()
  await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('discard_me')
  await closer.getByRole('button', { name: '放弃修改' }).click()
  const discardDialog = closer.getByRole('dialog', { name: '是否放弃修改？' })
  await discardDialog.waitFor()
  await discardDialog.getByRole('button', { name: '放弃修改' }).click()
  await discardDialog.waitFor({ state: 'detached' })
  await closer.getByRole('button', { name: '编辑结构' }).waitFor()
  assert.equal(await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid)').count(), 0, '头部放弃修改确认后退出编辑')
  await closer.getByRole('button', { name: '编辑结构' }).click()
  await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid)').waitFor()
  await closer.getByRole('button', { name: '新增字段' }).click()
  await closer.locator('.db-inline-grid:not(.db-inline-readonly-grid) tbody tr').last().locator('input[data-column-prop="name"]').fill('close_me')
  await closer.locator('#fixture-close-tab').click()
  const closeDialog = closer.getByRole('dialog', { name: '放弃对象修改' })
  await closeDialog.waitFor()
  await closeDialog.getByRole('button', { name: '放弃修改' }).click()
  await closer.locator('#fixture-closed').waitFor()
  await closer.close()
  checks.push('表结构有未提交修改时：完成编辑旁放弃修改可确认退出编辑；关闭页签确认放弃修改后页签真正关闭')

  assert.deepEqual(pageErrors, [])
  console.log(JSON.stringify({ status: 'PASS', evidence: 'actual ObjectWorkspace inline structure editing with fixture catalog/maintenance bridge', checks, pageErrors }))
} catch (error) {
  if (pageErrors.length) console.error('pageErrors:', pageErrors)
  throw error
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
  await rm(outdir, { recursive: true, force: true })
}