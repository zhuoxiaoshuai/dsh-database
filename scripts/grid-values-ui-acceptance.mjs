import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
const outdir = resolve('artifacts/ui/grid-values')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { QueryResultGrid } from './src/client/query-result-grid.tsx'
import './src/client/style.css'
const kind = new URLSearchParams(location.search).get('kind')
const canDelete = new URLSearchParams(location.search).get('canDelete') === '1'
const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
const rows = [['1','one'],['2','two']], previews = new Map()
let count = 0
const capability = { source: 'query', id: 'cap', schema: 'app', table: 'demo', canEnable: true, canUpdate: true, canInsert: true, canDelete, reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [], insertColumns: ['id', 'value'], updateColumns: ['value'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'value', sourceColumn: 'value', editable: true }] }
const bridge = { mode: 'host', tables: () => [],
  catalog: async () => ({ columns: [{ name: 'id', key: 'PRI', primaryKey: true, type: 'INT' }, { name: 'value', type: 'VARCHAR' }], indexes: { values: [] } }),
  // 对象页数据读取走 browse 通道，SQL 页人工执行走 execute 通道。
  browse: async (connection, input) => {
    (window.reads ||= []).push({ target: connection.database, sql: 'SELECT id,value FROM ' + input.schema + '.' + input.table })
    if (window.failRead) { window.failRead = false; throw new Error('fresh read failed') }
    return { columns: ['id','value'], rows: rows.map(row => [...row]), elapsedMs: 1, truncated: false, generatedSql: 'SELECT id,value FROM demo', warning: '' }
  },
  execute: async (connection, sql) => {
    (window.reads ||= []).push({ target: connection.database, sql })
    if (window.failRead) { window.failRead = false; throw new Error('fresh read failed') }
    return { columns: ['id','value'], rows: rows.map(row => [...row]), elapsedMs: 1, truncated: false }
  },
  maintenance: async (_connection, input) => {
    (window.maintenanceCalls ||= []).push(input.kind)
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') return { enabled: input.enabled }
    if (input.kind === 'preview') { const ops = input.operation?.kind === 'batch' ? input.operation.operations : [input.operation]; (window.operations ||= []).push(...ops); return { id: 'insert-preview', sql: 'INSERT bounded fixture', params: [] } }
    if (input.kind === 'execute') return { status: 'success' }
    return {}
  }
}
const cache = new SchemaCache(bridge.catalog, { prewarmTableLimit: 0 })
const props = { bridge, connection, schema: 'app', cache, onStatus() {} }
function BinaryGrid() {
  const [selected, select] = useState()
  const result = { columns: ['id', 'text', 'data', 'hex', 'json'], binaryColumns: [2, 3], rows: [['1', '[BLOB 4 bytes]', '中文 abcd', '0xff00', '{"id":9007199254740993}'], ['2', '[BLOB 4 bytes]', '中文 abcd', '0xff00', '{"id":9007199254740993}']], elapsedMs: 1, truncated: false }
  return <div className="db-workbench" style={{height:800}}><QueryResultGrid result={result} readOnly={false} allowInsert={false} primaryKeys={['id']} changed={{}} draftRows={[]} selected={selected}
    onSelect={select} onEditStart={() => {}} onEditCommit={() => {}} onEditCancel={() => {}} onRowSelect={() => {}}
    detailColumn={selected && result.columns[selected.col]} detailValue={selected && result.rows[selected.row]?.[selected.col]} detailEditable={true} onDetailApply={value => { window.appliedDetail = { row: selected?.row, col: selected?.col, value } }} /></div>
}
createRoot(document.getElementById('app')).render(kind === 'binary' ? <BinaryGrid /> : kind === 'object'
  ? <ObjectWorkspace {...props} cache={undefined} table="demo" isView={false} sub="data" onSub={() => {}} />
  : <SqlWorkspaceTab {...props} schemas={['app']} initialSql="SELECT id,value FROM demo" onSql={() => {}} onSavedExperience={() => {}} onSchemaChange={() => {}} />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>:root{--dsw-alias-interactive-bg-hover-solid:#F1F3F5;--dsw-alias-interactive-bg-hover:#F1F3F5}html,body,#app{height:100%;margin:0}</style></head><body><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const errors = [], checks = []
try {
  const binary = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  binary.on('pageerror', error => errors.push(error.message))
  try {
    await binary.goto(`http://127.0.0.1:${server.address().port}/?kind=binary`)
    await binary.locator('td[data-row="0"][data-col="2"]').click()
    await binary.getByRole('button', { name: '展开字段详情' }).click()
    await binary.locator('.db-cell-detail').getByText('中文 abcd', { exact: true }).waitFor()
    assert.equal(await binary.getByRole('button', { name: '应用到单元格' }).count(), 0)
      await binary.locator('td[data-row="0"][data-col="4"]').click()
      assert.ok((await binary.getByLabel('编辑 json', { exact: true }).inputValue()).includes('9007199254740993'))
    await binary.locator('td[data-row="0"][data-col="1"]').click()
    await binary.getByLabel('编辑 text', { exact: true }).waitFor()
    await binary.waitForFunction(() => document.querySelector('[aria-label="编辑 text"]')?.value === '[BLOB 4 bytes]')
    assert.equal(await binary.getByLabel('编辑 text', { exact: true }).inputValue(), '[BLOB 4 bytes]')
    await binary.locator('td[data-row="0"][data-col="3"]').click()
    await binary.locator('.db-cell-detail').getByText('0xff00', { exact: true }).waitFor()
    assert.equal(await binary.getByRole('button', { name: '应用到单元格' }).count(), 0)
    checks.push('binary UTF-8 and hex details are readable and read-only; ordinary placeholder text stays editable')
    await binary.locator('td[data-row="0"][data-col="1"]').click()
    await binary.getByLabel('编辑 text', { exact: true }).fill('row A draft')
    await binary.locator('td[data-row="1"][data-col="1"]').click()
    await binary.waitForFunction(() => document.querySelector('[aria-label="编辑 text"]')?.value === '[BLOB 4 bytes]')
    await binary.getByRole('button', { name: '应用到单元格', exact: true }).click()
    assert.deepEqual(await binary.evaluate(() => window.appliedDetail), { row: 1, col: 1, value: '[BLOB 4 bytes]' })
    checks.push('same-valued cells reset detail draft on row change and apply only the current original value')
  } finally { await binary.close() }
  // 「保存修改」在 SQL 结果页脚已直出为 row-save（定位只用冻结锚点）；对象页仍是直出「保存」。
  const clickSave = async (target, kind) => {
    if (kind === 'object') { await target.getByRole('button', { name: '保存', exact: true }).click(); return }
    await target.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-save"]').click()
  }
  for (const kind of ['object', 'sql']) for (const assignment of ['empty', 'null', 'default']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto('http://127.0.0.1:' + server.address().port + '/?kind=' + kind)
      if (kind === 'sql') await page.getByRole('button', { name: '运行', exact: true }).first().click()
      if (kind === 'sql') {
        // 结果页脚：「新增」已直出为 row-add（定位只用冻结锚点）。
        await page.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-add"]').click()
      } else {
        // 对象页维护条仍是直出按钮，取法不变。
        await page.getByRole('button', { name: '新增', exact: true }).click()
      }
      await clickSave(page, kind)
      await page.getByText('新增行没有可提交字段', { exact: false }).first().waitFor()
      assert.equal(await page.evaluate(() => window.operations?.length || 0), 0)
      const cell = page.locator('td[data-row="-1"][data-col="1"]')
      await cell.click({ button: 'right' })
      await page.getByRole('button', { name: '设置为 NULL', exact: true }).click()
      if (assignment !== 'null') {
        await cell.click({ button: 'right' })
        await page.getByRole('button', { name: '使用默认值', exact: true }).click()
        assert.match(await cell.innerText(), /默认值/)
        if (assignment === 'empty') {
          await cell.click({ button: 'right' })
          await page.getByRole('button', { name: '设置为空字符串', exact: true }).click()
        } else {
          await page.locator('td[data-row="-1"][data-col="0"]').dblclick()
          await page.getByLabel('编辑 id', { exact: true }).fill('77')
          await page.getByLabel('编辑 id', { exact: true }).press('Enter')
        }
      }
      await clickSave(page, kind)
      if (kind === 'object') await page.getByRole('dialog', { name: '确认提交' }).getByRole('button', { name: '提交修改', exact: true }).click()
      await page.waitForFunction(() => window.operations?.length === 1)
      const operation = await page.evaluate(() => window.operations[0])
      assert.equal(operation.kind, 'insert')
      assert.deepEqual(operation.values, assignment === 'empty' ? { value: '' } : assignment === 'null' ? { value: null } : { id: '77' })
      checks.push(kind + ': ' + assignment + ' preserved; unassigned fields omitted, all-unassigned never previews')
    } catch (error) { console.log(JSON.stringify({ kind, assignment, errors, body: await page.locator('body').innerText() })); throw error }
    finally { await page.close() }
  }
  const interaction = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  interaction.on('pageerror', error => errors.push(error.message))
  try {
    await interaction.goto('http://127.0.0.1:' + server.address().port + '/?kind=sql')
    await interaction.getByRole('button', { name: '运行', exact: true }).first().click()
    const cell = (row, col) => interaction.locator(`td[data-row="${row}"][data-col="${col}"]`)
    const background = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor)
    const footer = interaction.locator('.db-query-result-foot')
    const clickFooterBlank = () => footer.click({ position: { x: 10, y: 10 } })
    const drag = async (from, to) => {
      const a = await from.boundingBox(), b = await to.boundingBox()
      await interaction.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
      await interaction.mouse.down()
      await interaction.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
      await interaction.mouse.up()
    }
    await cell(0, 1).waitFor()
    // 当前行中性灰，单元格/行/列选区统一浅蓝；活动格深蓝且无边框。
    await cell(0, 1).click()
    // 宿主亮色主题把 hover-solid 定为中性灰；表格选区必须坚持插件蓝，不能被宿主灰色吞掉。
    assert.equal(await cell(0, 1).evaluate(el => getComputedStyle(el).getPropertyValue('--dsw-alias-interactive-bg-hover-solid').trim()), '#F1F3F5')
    assert.equal(await cell(0, 1).evaluate(el => getComputedStyle(el).getPropertyValue('--db-row-sel').trim()), '#E1EBFB')
    assert.equal(await background(cell(0, 1)), 'rgb(225, 235, 251)')
    // 完整列头/未截断可编辑格不再挂原生 title（提示会遮住选区与数据）。
    assert.equal(await cell(0, 1).getAttribute('title'), null)
    assert.equal(await interaction.locator('thead .db-grid-column-label').nth(1).getAttribute('title'), null)
    assert.equal(await background(cell(0, 0)), 'rgb(238, 241, 245)')
    assert.equal(await background(interaction.locator('td.db-row-number[data-row="0"]')), 'rgb(238, 241, 245)')
    assert.equal(await cell(0, 1).evaluate(el => getComputedStyle(el).boxShadow), 'none')
    await drag(cell(0, 1), cell(1, 1))
    assert.equal(await interaction.locator('td.is-cell-range, td.is-cell-selected').count(), 2)
    // 首格与其余选区同色，不再用深浅区分活动格。
    assert.equal(await background(cell(0, 1)), 'rgb(225, 235, 251)')
    assert.equal(await background(cell(1, 1)), 'rgb(225, 235, 251)')
    const saveButton = interaction.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-save"]')
    assert.equal(await saveButton.isDisabled(), true)
    // 直接键入走无边框编辑；点空白提交，批量选区两格都保留修改。
    await interaction.keyboard.press('b')
    const bulk = interaction.getByLabel('批量填入', { exact: true })
    await bulk.waitFor()
    // 批量输入一开始就点亮底栏「确认修改」，不能等输入框失焦/提交后才可点。
    assert.equal(await saveButton.isEnabled(), true)
    await interaction.waitForFunction(() => document.querySelector('input.is-bulk-editor')?.className.includes('is-bulk-editor'))
    assert.equal(await bulk.evaluate(el => getComputedStyle(el).borderTopWidth), '0px')
    assert.equal(await bulk.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    await bulk.fill('bulk!')
    assert.equal(await saveButton.isEnabled(), true)
    // 输入过程中所有可写目标格立即同步预览，不等失焦才全部改。
    assert.equal(await cell(1, 1).innerText(), 'bulk!')
    await clickFooterBlank()
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    assert.equal(await cell(1, 1).innerText(), 'bulk!')
    // 底栏撤销/重做按钮与快捷键共享同一份草稿历史。
    const undo = interaction.locator('[data-db-action="row-undo"]')
    const redo = interaction.locator('[data-db-action="row-redo"]')
    assert.equal(await undo.isEnabled(), true)
    await undo.click()
    assert.equal(await cell(0, 1).innerText(), 'one')
    assert.equal(await cell(1, 1).innerText(), 'two')
    assert.equal(await redo.isEnabled(), true)
    await redo.click()
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    await interaction.keyboard.press('Control+z')
    assert.equal(await cell(0, 1).innerText(), 'one')
    await interaction.keyboard.press('Control+y')
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    await interaction.keyboard.press('Control+z')
    await interaction.keyboard.press('Control+Shift+z')
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    // 单格直接键入：无蓝框；点空白提交后按钮撤销回上一步草稿，而不是回滚到数据库原值。
    await cell(0, 1).click()
    await interaction.keyboard.press('s')
    const single = interaction.getByLabel('编辑 value', { exact: true })
    await single.waitFor()
    assert.equal(await single.evaluate(el => el.className.includes('is-type-editor')), true)
    assert.equal(await single.evaluate(el => getComputedStyle(el).borderTopWidth), '0px')
    await single.fill('single')
    await clickFooterBlank()
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    assert.equal(await cell(0, 1).innerText(), 'single')
    assert.equal(await cell(1, 1).innerText(), 'bulk!')
    await undo.click()
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    // 双击才出现蓝框的光标编辑；未提交按 Esc 丢弃。
    await cell(0, 1).dblclick()
    const caret = interaction.getByLabel('编辑 value', { exact: true })
    await caret.waitFor()
    assert.equal(await caret.evaluate(el => el.className.includes('is-caret-editor')), true)
    const gridCaretBorder = await caret.evaluate(el => getComputedStyle(el).borderTopWidth)
    assert.notEqual(gridCaretBorder, '0px')
    assert.equal(await caret.evaluate(el => getComputedStyle(el).borderTopStyle), 'solid')
    assert.equal(await caret.evaluate(el => getComputedStyle(el).borderTopColor), 'rgb(37, 99, 235)')
    await interaction.keyboard.press('Escape')
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    assert.equal(await cell(0, 1).innerText(), 'bulk!')
    // 行选、列选与单元格选区统一浅蓝；列选区不把行号刷蓝。
    await interaction.locator('td.db-row-number[data-row="0"]').click()
    assert.equal(await background(interaction.locator('td.db-row-number[data-row="0"]')), 'rgb(225, 235, 251)')
    assert.equal(await background(cell(0, 0)), 'rgb(225, 235, 251)')
    assert.equal(await background(cell(0, 1)), 'rgb(225, 235, 251)')
    await interaction.getByRole('button', { name: '选中列 value', exact: true }).click()
    assert.equal(await background(interaction.locator('th[data-col="1"]')), 'rgb(225, 235, 251)')
    assert.equal(await background(cell(0, 1)), 'rgb(225, 235, 251)')
    assert.equal(await background(interaction.locator('td.db-row-number[data-row="0"]')), 'rgb(238, 241, 245)')
    // —— 保存前变更对比：大弹窗表格、原文删除线 + 新值、弹窗内改值与部分还原 ——
    await interaction.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-add"]').click()
    const draftCell = cell(-1, 1)
    await draftCell.waitFor()
    await draftCell.dblclick()
    const draftEditor = interaction.getByLabel('编辑 value', { exact: true })
    await draftEditor.waitFor()
    await draftEditor.fill('draft-new')
    await draftEditor.press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    await interaction.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-preview"]').click()
    const dialog = interaction.getByRole('dialog', { name: '变更预览' })
    await dialog.waitFor()
    // 弹窗挂在 body 上并由 fixed 遮罩盖住整个视口，是居中大弹窗而不是嵌在结果区的小面板。
    const layer = interaction.locator('.db-save-review-layer')
    const layerBox = await layer.boundingBox()
    assert.ok(layerBox && layerBox.width >= 1190 && layerBox.height >= 890, 'review layer should cover viewport')
    assert.equal(await layer.evaluate(el => getComputedStyle(el).position), 'fixed')
    const dialogBox = await dialog.boundingBox()
    assert.ok(dialogBox && dialogBox.width >= 1100, 'review dialog should be wide')
    // 表头沿用结果集列，修改格上行划掉原文、下行新值。
    assert.deepEqual(await dialog.locator('thead th').allInnerTexts(), ['', '状态', 'id', 'value', '操作'])
    const updateRows = dialog.locator('.db-review-row.is-update')
    assert.equal(await updateRows.count(), 2)
    const firstUpdate = updateRows.first()
    assert.equal(await firstUpdate.locator('.db-review-old').innerText(), 'one')
    assert.equal(await firstUpdate.locator('.db-review-new').innerText(), 'bulk!')
    assert.match(await firstUpdate.locator('.db-review-old').evaluate(el => getComputedStyle(el).textDecorationLine), /line-through/)
    assert.equal(await firstUpdate.locator('.db-review-new').evaluate(el => getComputedStyle(el).textDecorationLine), 'none')
    const insertRows = dialog.locator('.db-review-row.is-insert')
    assert.equal(await insertRows.count(), 1)
    assert.match(await insertRows.first().innerText(), /新增[\s\S]*默认值[\s\S]*draft-new/)
    // 新增行原本走默认值的列也可点击编辑：输入框以「默认值」作占位提示，填入后成为新值。
    const insertIdCell = insertRows.first().locator('td.db-review-cell.is-insert').first()
    const geomBefore = { row: await insertRows.first().boundingBox(), cell: await insertIdCell.boundingBox() }
    await insertIdCell.click()
    const insertIdEditor = dialog.getByLabel('修改 id', { exact: true })
    await insertIdEditor.waitFor()
    assert.equal(await insertIdEditor.getAttribute('placeholder'), '默认值')
    // 对比弹窗编辑框直接复用结果表格的编辑器（db-cell-editor is-caret-editor）：蓝框 1.5px / 圆角 2px；进入编辑行列尺寸不抖动。
    const insertEditorClass = await insertIdEditor.evaluate(el => el.className)
    assert.ok(insertEditorClass.includes('db-cell-editor') && insertEditorClass.includes('is-caret-editor'), insertEditorClass)
    assert.equal(await insertIdEditor.evaluate(el => getComputedStyle(el).borderTopWidth), gridCaretBorder)
    assert.equal(await insertIdEditor.evaluate(el => getComputedStyle(el).borderTopColor), 'rgb(37, 99, 235)')
    assert.equal(await insertIdEditor.evaluate(el => getComputedStyle(el).borderTopLeftRadius), '2px')
    const geomEditing = { row: await insertRows.first().boundingBox(), cell: await insertIdCell.boundingBox() }
    assert.ok(Math.abs(geomBefore.row.height - geomEditing.row.height) < 0.6 && Math.abs(geomBefore.cell.width - geomEditing.cell.width) < 0.6, JSON.stringify({ geomBefore, geomEditing }))
    await insertIdEditor.fill('77')
    await insertIdEditor.press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('.db-review-editor'))
    assert.match(await insertRows.first().innerText(), /77[\s\S]*draft-new/)
    // 弹窗内直接改新值：Esc 只取消本格编辑、不关闭弹窗；Enter 提交并同步待保存操作。
    const firstValueCell = firstUpdate.locator('td.db-review-cell.is-changed')
    const changedBefore = { row: await firstUpdate.boundingBox(), cell: await firstValueCell.boundingBox() }
    await firstValueCell.click()
    await dialog.getByLabel('修改 value', { exact: true }).waitFor()
    const changedEditing = { row: await firstUpdate.boundingBox(), cell: await firstValueCell.boundingBox() }
    assert.ok(Math.abs(changedBefore.row.height - changedEditing.row.height) < 0.6 && Math.abs(changedBefore.cell.width - changedEditing.cell.width) < 0.6, JSON.stringify({ changedBefore, changedEditing }))
    assert.equal(await dialog.getByLabel('修改 value', { exact: true }).inputValue(), 'bulk!')
    await dialog.getByLabel('修改 value', { exact: true }).fill('cancel-me')
    await dialog.getByLabel('修改 value', { exact: true }).press('Escape')
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await firstUpdate.locator('.db-review-new').innerText(), 'bulk!')
    await firstValueCell.click()
    await dialog.getByLabel('修改 value', { exact: true }).fill('review-edit')
    await dialog.getByLabel('修改 value', { exact: true }).press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('.db-review-editor'))
    assert.equal(await firstUpdate.locator('.db-review-new').innerText(), 'review-edit')
    // 新增行可改已填值。
    const insertValueCell = insertRows.first().locator('td.db-review-cell.is-insert').last()
    await insertValueCell.click()
    await dialog.getByLabel('修改 value', { exact: true }).fill('draft-edited')
    await dialog.getByLabel('修改 value', { exact: true }).press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('.db-review-editor'))
    assert.match(await insertRows.first().innerText(), /draft-edited/)
    // 还原全部是纯图标按钮（没有「还原」文字）：行 / 单元格 / 批量共用 Undo 图标。
    assert.equal(await dialog.locator('button', { hasText: '还原' }).count(), 0)
    assert.equal((await firstUpdate.getByRole('button', { name: '还原该行' }).innerText()).trim(), '')
    assert.equal((await insertRows.first().getByRole('button', { name: '还原 value', exact: true }).innerText()).trim(), '')
    // 单元格级还原：新增行只把 value 清回「默认值」，id=77 与整行仍保留。
    await insertRows.first().getByRole('button', { name: '还原 value', exact: true }).click()
    assert.match(await insertRows.first().innerText(), /77[\s\S]*默认值/)
    assert.doesNotMatch(await insertRows.first().innerText(), /draft-edited/)
    // 再改回一个值，后面继续验证整行 / 批量还原。
    await insertValueCell.click()
    await dialog.getByLabel('修改 value', { exact: true }).fill('draft-keep')
    await dialog.getByLabel('修改 value', { exact: true }).press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('.db-review-editor'))
    // 把一行改回原值 → 该项从对比表消失，分类计数同步。
    await updateRows.nth(1).locator('td.db-review-cell.is-changed').click()
    await dialog.getByLabel('修改 value', { exact: true }).fill('two')
    await dialog.getByLabel('修改 value', { exact: true }).press('Enter')
    await interaction.waitForFunction(() => document.querySelectorAll('.db-review-row.is-update').length === 1)
    assert.match(await dialog.getByRole('tab', { name: /修改/ }).innerText(), /1/)
    // 分类页签只筛选展示，不改变待保存范围。
    await dialog.getByRole('tab', { name: /新增/ }).click()
    assert.equal(await dialog.locator('.db-review-row.is-insert').count(), 1)
    assert.equal(await dialog.locator('.db-review-row.is-update').count(), 0)
    await dialog.getByRole('tab', { name: /修改/ }).click()
    assert.equal(await dialog.locator('.db-review-row.is-update').count(), 1)
    await dialog.getByRole('tab', { name: /全部/ }).click()
    assert.equal(await dialog.locator('.db-review-row.is-insert').count(), 1)
    // 勾选新增行 → 批量还原所选；再点修改行自己的还原按钮，全部还原后自动关闭弹窗。
    await dialog.getByLabel('选择 id=77').check()
    await dialog.getByRole('button', { name: /还原所选 1/ }).click()
    assert.equal(await dialog.locator('.db-review-row.is-insert').count(), 0)
    assert.equal(await dialog.isVisible(), true)
    assert.match(await dialog.getByRole('button', { name: /保存/ }).innerText(), /保存 1 项/)
    await dialog.getByRole('button', { name: '还原该行', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await cell(0, 1).innerText(), 'one')
    assert.equal(await cell(1, 1).innerText(), 'two')
    assert.equal(await interaction.locator('td[data-row="-1"]').count(), 0)
    // 修改行的单元格级还原：只回退该列，最后一项改值被还原时弹窗自动关闭、网格回原值。
    await cell(0, 1).dblclick()
    const revertGridEditor = interaction.getByLabel('编辑 value', { exact: true })
    await revertGridEditor.waitFor()
    await revertGridEditor.fill('cell-revert')
    await revertGridEditor.press('Enter')
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    await interaction.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-preview"]').click()
    await dialog.waitFor()
    await dialog.locator('.db-review-row.is-update td.db-review-cell.is-changed').getByRole('button', { name: '还原 value', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await cell(0, 1).innerText(), 'one')
    // 底栏已不再显示「N 项未保存」计数提示；编辑按钮文案/结构保持精简。
    assert.equal(await interaction.locator('.db-foot-edit-status').count(), 0)
    // 编辑中不失焦直接点「变更预览」：正在输入的草稿要立即进入预览弹窗；弹窗里编辑新值后不按 Enter 直接保存也要生效。
    await cell(0, 1).dblclick()
    const finalGridEditor = interaction.getByLabel('编辑 value', { exact: true })
    await finalGridEditor.waitFor()
    await finalGridEditor.fill('final-edit')
    assert.equal(await saveButton.isEnabled(), true)
    assert.equal(await interaction.locator('.db-foot-edit-status').count(), 0)
    await interaction.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-preview"]').click()
    await dialog.waitFor()
    assert.equal(await dialog.locator('.db-review-row.is-update .db-review-old').innerText(), 'one')
    assert.equal(await dialog.locator('.db-review-row.is-update .db-review-new').innerText(), 'final-edit')
    const finalReviewCell = dialog.locator('.db-review-row.is-update td.db-review-cell.is-changed')
    await finalReviewCell.click()
    const finalReviewEditor = dialog.getByLabel('修改 value', { exact: true })
    await finalReviewEditor.fill('review-direct')
    // 不按 Enter、不失焦，直接点保存：确认按钮先把当前编辑值提交到快照再提交。
    await dialog.getByRole('button', { name: /保存 1 项/ }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await cell(0, 1).innerText(), 'review-direct')
    // 批量输入中按 Esc：取消未提交的批量值并熄灭「确认修改」，不留残影。
    assert.equal(await saveButton.isDisabled(), true)
    await drag(cell(0, 1), cell(1, 1))
    await interaction.keyboard.press('q')
    await interaction.getByLabel('批量填入', { exact: true }).waitFor()
    assert.equal(await saveButton.isEnabled(), true)
    await interaction.keyboard.press('Escape')
    await interaction.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    assert.equal(await cell(0, 1).innerText(), 'review-direct')
    assert.equal(await cell(1, 1).innerText(), 'two')
    assert.equal(await saveButton.isDisabled(), true)
    checks.push('grid interaction: selection colors, borderless type edit, caret blue frame, blank-click commit, row/col unified selection, undo/redo buttons and shortcuts')
    checks.push('review modal: viewport-fixed big dialog with result columns, struck old + new stacked diff, grid editor styles without row/col jitter, inline edit, filter, icon-only per-row/per-cell/bulk restore, Esc cancel, direct confirm while editing')
    checks.push('footer: unsaved-count pill removed; clicking save while a cell edit is still focused commits the pending draft immediately')
  } finally { await interaction.close() }
  // 对象页同一套 DataGrid 脏态：批量键入即时点亮「保存」，且「撤销」同步取消编辑中的输入并清空改值。
  const objectPage = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  objectPage.on('pageerror', error => errors.push(error.message))
  try {
    await objectPage.goto('http://127.0.0.1:' + server.address().port + '/?kind=object')
    const cell = (row, col) => objectPage.locator(`td[data-row="${row}"][data-col="${col}"]`)
    const saveButton = objectPage.locator('.db-object-save')
    await cell(0, 1).waitFor()
    assert.equal(await saveButton.isDisabled(), true)
    const a = await cell(0, 1).boundingBox(), b = await cell(1, 1).boundingBox()
    await objectPage.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await objectPage.mouse.down()
    await objectPage.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
    await objectPage.mouse.up()
    await objectPage.keyboard.press('q')
    await objectPage.getByLabel('批量填入', { exact: true }).waitFor()
    assert.equal(await saveButton.isEnabled(), true)
    await objectPage.getByRole('button', { name: '撤销', exact: true }).click()
    await objectPage.waitForFunction(() => !document.querySelector('input.db-cell-editor'))
    assert.equal(await cell(0, 1).innerText(), 'one')
    assert.equal(await cell(1, 1).innerText(), 'two')
    assert.equal(await saveButton.isDisabled(), true)
    checks.push('object workspace: bulk typing enables save before blur; discard cancels pending input and clears changed cells')
  } finally { await objectPage.close() }
  // 网格右键菜单顺序：复制组（含主键）→ 分隔符菜单 → 改值动作 → 删除（红字最后）。
  const menuPage = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  menuPage.on('pageerror', error => errors.push(error.message))
  try {
    await menuPage.goto('http://127.0.0.1:' + server.address().port + '/?kind=object&canDelete=1')
    await menuPage.locator('td[data-row="0"][data-col="1"]').waitFor()
    await menuPage.locator('td[data-row="0"][data-col="1"]').click({ button: 'right' })
    const menu = await menuPage.locator('.db-grid-copy-menu').evaluate(node => [...node.querySelectorAll(':scope > button, :scope > .db-grid-copy-sub > button, :scope > [role=separator], :scope > .db-grid-copy-extra button')].map(item => item.getAttribute('role') === 'separator'
      ? '|'
      : { text: (item.textContent || '').replace(/\s+/g, ' ').trim(), danger: item.classList.contains('db-menu-danger') }))
    assert.deepEqual(menu, [
      { text: '复制', danger: false }, { text: '复制字段名', danger: false }, { text: '复制主键值', danger: false },
      { text: '复制整行内容', danger: false }, { text: '整行复制为 INSERT', danger: false }, { text: '整行复制为 UPDATE', danger: false },
      '|',
      { text: '制表符分隔', danger: false }, { text: '逗号分隔', danger: false },
      '|',
      { text: '设置为 NULL', danger: false }, { text: '设置为空字符串', danger: false },
      '|',
      { text: '删除行', danger: true },
    ], '对象网格右键菜单应统一为 复制 → 分隔符 → 改值 → 删除')
    checks.push('grid context menu: copy group includes primary key, value actions precede danger-group row delete')
  } finally { await menuPage.close() }
  assert.deepEqual(errors, [])
  const report = { status: 'PASS', evidence: 'actual grid components, controlled bridge', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report))
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }
