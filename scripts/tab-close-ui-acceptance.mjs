import assert from 'node:assert/strict'
import { launchBrowser } from './lib/browser.mjs'
import { createWorkbenchFixture, fixtureConnection } from './lib/acceptance-shared.mjs'

const binding = { entryId: 'entry', title: '保存测试', version: 1 }
const fixture = await createWorkbenchFixture({
  connections: [
    fixtureConnection({ id: 'a', name: 'A', queryTabs: [
      { id: 'q1', name: '草稿', sql: 'SELECT 1' },
      { id: 'q2', name: '空白', sql: '   ' },
      { id: 'q3', name: binding.title, sql: 'SELECT 3', binding },
    ] }),
    fixtureConnection({ id: 'b', name: 'B' }),
  ],
  result: {
    columns: ['id', 'name'], rows: [['1', 'original']], editable: true,
    sqlSource: {
      dialect: 'mysql', singleTable: { schema: 'app', table: 'orders' },
      columns: ['id', 'name'].map(column => ({ schema: 'app', table: 'orders', column })),
    },
  },
  boundQueries: true,
  queries: [{ id: binding.entryId, title: binding.title, version: 1, originalSql: 'SELECT 3' }],
})
let browser
try {
  browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  fixture.attach(page)
  const tab = id => page.locator('.db-query-tabs [data-tab-id="' + id + '"]')
  const close = async id => {
    await tab(id).hover()
    await tab(id).getByLabel('关闭页签', { exact: true }).click()
  }
  const dialog = page.getByRole('dialog', { name: '未保存的修改' })
  const button = name => dialog.getByRole('button', { name, exact: true })
  const editBound = async () => {
    await tab('a:q3').getByRole('tab').click()
    await page.locator('.db-tab-slot:not([hidden]) .cm-content').first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' /* edited */')
    await tab('a:q3').locator('.db-unsaved-dot').waitFor()
  }

  await page.goto(fixture.url)
  await close('a:q3')
  await tab('a:q3').waitFor({ state: 'detached' })
  assert.equal(await dialog.count(), 0)
  await page.reload()
  await tab('a:q1').waitFor()
  await page.evaluate(() => window.__fixture.data.queryItems.unshift({
    id: 'next', lineageId: 'entry', title: '新版', version: 2, originalSql: 'SELECT 4',
  }))
  await tab('a:q3').getByRole('tab').click()
  await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .cm-content')?.textContent === 'SELECT 4')
  await close('a:q3')
  await tab('a:q3').waitFor({ state: 'detached' })

  await page.reload()
  await tab('a:q1').waitFor()
  await page.evaluate(() => { window.__fixture.data.queryItems[0].archived = true })
  await close('a:q3')
  await button('放弃并关闭').waitFor()
  assert.equal(await button('保存并关闭').count(), 0)
  await button('取消').click()
  await tab('a:q3').getByRole('tab').click()
  const missing = page.locator('.db-tab-slot:not([hidden]) .db-knowledge-banner').filter({ hasText: '只读' })
  await missing.getByRole('button', { name: '关闭页签' }).click()
  await button('取消').click()
  await missing.getByRole('button', { name: '另存为新条目' }).click()
  await missing.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.__fixture.data.queryItems.length), 2)
  assert.equal(await page.evaluate(() => window.__fixture.data.queryItems[0].originalSql), 'SELECT 3')
  await close('a:q3')
  await tab('a:q3').waitFor({ state: 'detached' })
  console.log('PASS clean restore follows head, archived draft close and save as new')

  await page.reload()
  await close('a:q2')
  await tab('a:q2').waitFor({ state: 'detached' })
  await close('a:q1')
  await dialog.waitFor()
  assert.equal(await button('保存并关闭').count(), 0)
  await button('取消').click()
  assert.equal(await page.locator('.db-tab-slot:not([hidden]) .cm-content').first().textContent(), 'SELECT 1')
  await tab('a:q1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '关闭全部', exact: true }).click()
  await button('取消').click()
  assert.equal(await page.locator('.db-query-tabs [data-tab-kind=sql]').count(), 3)
  await close('a:q1')
  await button('放弃并关闭').click()
  await tab('a:q1').waitFor({ state: 'detached' })

  await editBound()
  await close('a:q3')
  await page.evaluate(() => window.__fixture.failTemplatesOnce())
  await button('保存并关闭').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await tab('a:q3').count(), 1)
  await close('a:q3')
  await button('保存并关闭').click()
  await tab('a:q3').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.__fixture.data.queryItems[0].originalSql), 'SELECT 3 /* edited */')

  await page.reload()
  await tab('a:q3').getByRole('tab').click()
  const body = page.locator('.db-tab-slot:not([hidden])')
  await body.getByRole('button', { name: '运行', exact: true }).first().click()
  const cell = body.locator('td[data-editable="true"]').filter({ hasText: 'original' })
  await cell.dblclick()
  await body.locator('td input, td textarea').first().fill('edited cell')
  await page.keyboard.press('Enter')
  await tab('a:q3').locator('.db-unsaved-dot').waitFor()
  await body.getByRole('button', { name: '运行', exact: true }).first().click()
  await body.getByText(/请先保存或撤销/).first().waitFor()
  await body.getByText('edited cell', { exact: true }).first().waitFor()
  await tab('a:q1').getByRole('tab').click()
  await close('a:q3')
  await dialog.getByText(/结果表格/).waitFor()
  assert.equal(await button('保存并关闭').count(), 0)
  await button('取消').click()
  await tab('a:q3').getByRole('tab').click()
  await body.getByText('edited cell', { exact: true }).first().waitFor()

  await page.reload()
  await editBound()
  await close('a:q3')
  await button('保存并关闭').waitFor()
  await page.evaluate(() => window.__fixture.removeConnection('a'))
  await page.locator('.db-tab-slot:not([hidden])').getByText('页签的目标连接已删除', { exact: false }).first().waitFor()
  await button('保存并关闭').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await tab('a:q3').count(), 1)
  await close('a:q3')
  await dialog.waitFor()
  assert.equal(await button('保存并关闭').count(), 0)
  await button('取消').click()
  assert.match(await page.locator('.db-tab-slot:not([hidden]) pre').innerText(), /edited/)
  assert.deepEqual(errors, [])
  console.log('PASS tab close: blank, draft, cancel batch, discard, failed save, retry, hidden grid, deleted target')
} finally {
  await browser?.close()
  await fixture.cleanup()
}

const queries = Array.from({ length: 24 }, (_, i) => ({
  id: 'entry' + i, title: 'test' + i, originalSql: 'SELECT ' + i, version: 1,
}))
const many = await createWorkbenchFixture({
  connections: [fixtureConnection({ id: 'a', name: 'A', queryTabs: queries.map(({ id, title, version, originalSql }, i) => ({
    id: 'q' + i, name: title, sql: i === 0 ? 'SELECT 99' : originalSql, binding: { entryId: id, title, version },
  })) })],
  queries, boundQueries: true,
})
try {
  browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } })
  page.setDefaultTimeout(4000)
  many.attach(page)
  await page.goto(many.url)
  const tab = i => page.locator('.db-query-tabs [data-tab-id="a:q' + i + '"]')
  await tab(0).hover()
  await tab(0).getByLabel('关闭页签', { exact: true }).click()
  await page.getByRole('dialog', { name: '未保存的修改' }).getByRole('button', { name: '取消', exact: true }).click()
  await tab(0).getByRole('tab').click()
  await tab(0).locator('.db-unsaved-dot').waitFor()
  for (let i = 1; i < queries.length; i++) await tab(i).getByRole('tab').click()
  await page.waitForFunction(() => document.querySelectorAll('.db-tab-slot').length <= 20
    && document.querySelectorAll('.db-query-tabs .db-unsaved-dot').length === 1)
  const mountedSql = await page.locator('.db-tab-slot .cm-content').allTextContents()
  const cold = queries.findIndex((query, index) => index > 0 && !mountedSql.includes(query.originalSql))
  assert.ok(cold > 0)
  await tab(cold).getByRole('tab').click()
  assert.equal(await page.locator('.db-tab-slot:not([hidden]) .cm-content').first().innerText(), queries[cold].originalSql)
  assert.equal(await tab(cold).locator('.db-unsaved-dot').count(), 0)
  await tab(0).getByRole('tab').click()
  assert.equal(await page.locator('.db-tab-slot:not([hidden]) .cm-content').first().innerText(), 'SELECT 99')
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await page.getByText(/最多打开 24 个 SQL/).first().waitFor()
  assert.equal(await page.locator('.db-query-tabs [data-tab-kind=sql]').count(), 24)
  console.log('PASS restored draft, eviction and SQL tab limit')
} finally {
  await browser?.close()
  await many.cleanup()
}
