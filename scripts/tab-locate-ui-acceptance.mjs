import assert from 'node:assert/strict'
import { launchBrowser } from './lib/browser.mjs'
import { createWorkbenchFixture, fixtureConnection } from './lib/acceptance-shared.mjs'

const SCHEMAS = [
  'app', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota',
  'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau',
  'upsilon', 'phi', 'chi', 'psi', 'shop',
]
const fixture = await createWorkbenchFixture({
  schemas: SCHEMAS,
  drawerNarrow: 'closed',
  folders: [{ id: 'env', name: '生产环境' }, { id: 'nested', parentId: 'env', name: '核心库' }],
  connections: [
    fixtureConnection({ id: 'mysql-a', name: 'MySQL A', database: 'app', queryTabs: [{ id: 'q1', name: 'A 查询', sql: 'SELECT 1' }] }),
    fixtureConnection({ id: 'mysql-b', name: 'MySQL B', database: 'shop', folderId: 'nested', queryTabs: [{ id: 'q1', name: 'B 查询', sql: 'SELECT 2' }] }),
  ],
  tables: { app: ['orders'], shop: ['items'], alpha: ['customers'] },
})
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 720 } })
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
const activeSlot = () => page.locator('.db-tab-slot:not([hidden])')
const locateButton = () => activeSlot().getByRole('button', { name: '定位到左侧连接', exact: true })
const schemaRow = (connectionId, name) => page.locator(`.db-conn-tree .db-tree-row[data-tree-connection="${connectionId}"][data-tree-schema="${name}"]`)
const connectionRow = id => page.locator(`.db-conn-tree [data-tree-kind="connection"][data-tree-id="${id}"] > .db-tree-branch > .db-tree-row`)

async function waitRowSelected(row) {
  await page.waitForFunction(element => !!element && element.classList.contains('is-selected'), await row.elementHandle())
}

try {
  fixture.attach(page)
  await page.goto(fixture.url, { waitUntil: 'load' })
  await page.waitForSelector('.db-tab-slot:not([hidden]) .db-tab-back')

  // 1) 返回按钮右侧相邻定位按钮：同尺寸、独立于返回可用性。
  const back = activeSlot().getByRole('button', { name: '返回上一页', exact: true })
  const locate = locateButton()
  await locate.waitFor()
  const backBox = await back.boundingBox()
  const locateBox = await locate.boundingBox()
  for (const [label, box] of [['返回', backBox], ['定位', locateBox]]) {
    assert.equal(Math.round(box.width), 24, `${label}按钮宽 24`)
    assert.equal(Math.round(box.height), 24, `${label}按钮高 24`)
  }
  assert.ok(locateBox.x >= backBox.x + backBox.width, '定位按钮位于返回按钮右侧')
  assert.ok(locateBox.x - (backBox.x + backBox.width) <= 4, '定位按钮紧邻返回按钮')
  assert.equal(await back.isDisabled(), true, '初始页签无返回历史')
  assert.equal(await locate.isDisabled(), false, '定位按钮可用性与返回历史无关')
  assert.equal(await locate.getAttribute('title'), '定位到 MySQL A / app')

  // 2) 左栏收起时点击定位：自动展开左栏、展开连接并选中数据库，不切走当前查询页签。
  await page.getByRole('button', { name: '收起连接栏', exact: true }).click()
  await page.waitForSelector('.db-object-sidebar.is-collapsed')
  await locate.click()
  await page.waitForSelector('.db-object-sidebar:not(.is-collapsed)')
  await schemaRow('mysql-a', 'app').waitFor()
  await waitRowSelected(schemaRow('mysql-a', 'app'))
  assert.equal(await schemaRow('mysql-a', 'app').locator('.db-tree-icon-schema.is-current').count(), 1, '数据库图标显示为当前库')
  assert.equal(await page.locator('.db-query-tabs [role="tab"][aria-selected="true"]').textContent(), 'MySQL A · app', '定位不切换当前活动页签')
  assert.equal(await activeSlot().locator('.db-sql-toolbar').count() > 0, true, '当前仍是查询页签内容')
  const pickCallsAfterA = await page.evaluate(() => window.__fixture.calls.pick)

  // 3) 跨连接页签：清理左树搜索、展开祖先文件夹、切换浏览连接并滚动到目标数据库。
  await page.locator('.db-query-tabs [role="tab"]').filter({ hasText: 'MySQL B' }).click()
  await page.waitForFunction(() => document.querySelector('.db-query-tabs [role="tab"][aria-selected="true"]')?.textContent === 'MySQL B · shop')
  assert.equal(await locateButton().getAttribute('title'), '定位到 MySQL B / shop')
  const searchInput = page.locator('.db-sidebar-search input')
  await searchInput.fill('MySQL A')
  await page.waitForFunction(() => !document.querySelector('[data-tree-id="mysql-b"]'))
  await locateButton().click()
  await page.waitForFunction(() => document.querySelector('.db-sidebar-search input')?.value === '')
  await page.locator('.db-tree-folder-row[data-tree-id="env"] > .db-tree-branch.is-open').waitFor()
  await page.locator('.db-tree-folder-row[data-tree-id="nested"] > .db-tree-branch.is-open').waitFor()
  await schemaRow('mysql-b', 'shop').waitFor()
  await waitRowSelected(schemaRow('mysql-b', 'shop'))
  assert.equal(await schemaRow('mysql-b', 'shop').locator('.db-tree-icon-schema.is-current').count(), 1, '目标数据库为当前库')
  assert.equal(await page.evaluate(() => window.__fixture.calls.pick), pickCallsAfterA + 1, '定位切换了左树浏览连接')
  assert.equal(await page.locator('.db-query-tabs [role="tab"][aria-selected="true"]').textContent(), 'MySQL B · shop', '定位后仍停留在原查询页签')
  assert.equal(await activeSlot().locator('.db-sql-toolbar').count() > 0, true, '定位后页面内容未跳走')
  await page.waitForFunction(() => document.querySelector('.db-conn-tree .db-tree-row[data-tree-connection="mysql-b"][data-tree-schema="shop"]')?.classList.contains('db-locate-flash'))
  const geometry = await page.evaluate(() => {
    const container = document.querySelector('.db-conn-tree')
    const row = document.querySelector('.db-conn-tree .db-tree-row[data-tree-connection="mysql-b"][data-tree-schema="shop"]')
    const frame = container.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    return { scrollTop: container.scrollTop, visible: rect.top >= frame.top - 1 && rect.bottom <= frame.bottom + 1, frameTop: frame.top, frameBottom: frame.bottom, rowTop: rect.top, rowBottom: rect.bottom }
  })
  assert.ok(geometry.scrollTop > 0, `目标数据库行应触发滚动（scrollTop=${geometry.scrollTop}）`)
  assert.equal(geometry.visible, true, `目标数据库行应滚动到可见区域（${JSON.stringify(geometry)}）`)
  assert.equal(await schemaRow('mysql-b', 'shop').evaluate(node => node.classList.contains('db-locate-flash')), true, '定位命中行有一次性反馈')

  // 4) 全局「对象」页签：跟随当前浏览连接与当前数据库定位。
  await page.locator('.db-query-tabs [role="tab"]').filter({ hasText: '对象' }).click()
  await schemaRow('mysql-b', 'alpha').click()
  await page.waitForFunction(() => [...document.querySelectorAll('.db-conn-tree .db-tree-row[data-tree-schema]')].some(node => node.dataset.treeConnection === 'mysql-b' && node.dataset.treeSchema === 'alpha' && node.classList.contains('is-selected')))
  await page.waitForFunction(() => document.querySelector('.db-tab-slot:not([hidden]) .db-tab-locate')?.getAttribute('title') === '定位到 MySQL B / alpha')
  await locateButton().click()
  await schemaRow('mysql-b', 'alpha').waitFor()
  assert.equal(await schemaRow('mysql-b', 'alpha').locator('.db-tree-icon-schema.is-current').count(), 1, '对象页签定位到当前数据库')
  assert.equal((await page.locator('.db-query-tabs [role="tab"][aria-selected="true"]').textContent())?.includes('对象'), true, '定位不切走全局对象页签')

  // 5) 多宽度下返回+定位成对出现且不产生横向溢出。
  await page.locator('.db-query-tabs [role="tab"]').filter({ hasText: 'MySQL B' }).click()
  for (const width of [1440, 1024, 640]) {
    await page.setViewportSize({ width, height: 720 })
    await page.waitForTimeout(80)
    assert.equal(await activeSlot().locator('.db-tab-back').count(), 1, `${width}px 仅一个返回按钮`)
    assert.equal(await activeSlot().locator('.db-tab-locate').count(), 1, `${width}px 仅一个定位按钮`)
    assert.equal(await locateButton().isVisible(), true, `${width}px 定位按钮可见`)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `${width}px 不应横向溢出`)
  }

  // 6) 定位请求一次性消费：切回其它连接后不被旧请求拉回，尺寸变化不重放展开/抽屉/高亮。
  await page.setViewportSize({ width: 1200, height: 720 })
  await page.waitForTimeout(80)
  const pickCallsBeforeSwitch = await page.evaluate(() => window.__fixture.calls.pick)
  await connectionRow('mysql-a').click()
  await waitRowSelected(connectionRow('mysql-a'))
  await page.waitForFunction(expected => window.__fixture.calls.pick === expected, pickCallsBeforeSwitch + 1)
  await page.waitForTimeout(250)
  assert.equal(await page.evaluate(() => window.__fixture.calls.pick), pickCallsBeforeSwitch + 1, '定位后切连接不应重放旧请求')
  assert.equal(await connectionRow('mysql-a').evaluate(node => node.classList.contains('is-selected')), true, '切到连接 A 后保持选中')
  await page.getByRole('button', { name: '收起连接栏', exact: true }).click()
  await page.waitForSelector('.db-object-sidebar.is-collapsed')
  await page.setViewportSize({ width: 640, height: 720 })
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.db-shell.is-connection-open').count(), 0, '窗口变窄不重放定位或自动打开抽屉')
  assert.equal(await page.locator('.db-conn-tree .db-locate-flash').count(), 0, '尺寸变化不重放定位高亮')
  await page.setViewportSize({ width: 1200, height: 720 })
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.db-object-sidebar.is-collapsed').count(), 1, '窗口变宽后左栏保持收起')
  assert.equal(await connectionRow('mysql-a').evaluate(node => node.classList.contains('is-selected')), true, '尺寸变化不切回旧定位目标连接')

  // 7) 刷新连接列表不重新展开用户已折叠的文件夹（定位露出只随点击触发一次）。
  await locateButton().click()
  await page.waitForSelector('.db-object-sidebar:not(.is-collapsed)')
  await schemaRow('mysql-b', 'shop').waitFor()
  await waitRowSelected(schemaRow('mysql-b', 'shop'))
  await page.locator('.db-tree-folder-row[data-tree-id="nested"] > .db-tree-branch > .db-tree-row').click()
  await page.waitForFunction(() => !document.querySelector('.db-tree-folder-row[data-tree-id="nested"] > .db-tree-branch')?.classList.contains('is-open'))
  await page.evaluate(() => window.__fixture.refreshConnections())
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.db-tree-folder-row[data-tree-id="nested"] > .db-tree-branch.is-open').count(), 0, '刷新连接列表不应重新展开已折叠文件夹')
  assert.equal(await schemaRow('mysql-b', 'shop').count(), 0, '折叠后目标数据库保持隐藏')

  // 保留 B 的活动 AI，切换浏览连接到 A。固定区顺序与原数组不同。
  const strip = page.locator('.db-query-tabs')
  const aiB = strip.locator('[data-tab-id="ai:mysql-b"] [role=tab]')
  await aiB.click()
  await connectionRow('mysql-a').click()
  await strip.locator('[data-tab-id="ai:mysql-a"]').waitFor()
  await aiB.focus()
  await page.keyboard.press('ArrowRight')
  const firstQuery = strip.locator('[data-tab-kind="sql"] [role=tab]').first()
  assert.equal(await firstQuery.evaluate(node => node === document.activeElement), true)
  assert.equal(await firstQuery.getAttribute('aria-selected'), 'true', '方向键应激活获得焦点的查询')

  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    status: 'PASS',
    checks: ['跨连接固定 AI 后方向键焦点与激活一致', '定位按钮相邻返回且 24×24', '左栏收起时自动展开并定位数据库', '跨连接定位清除搜索、展开祖先文件夹、切浏览连接，滚动可见且不切走页签', '全局对象页签定位当前数据库', '定位命中行反馈', '1440/1024/640 下返回与定位成对且无横向溢出', '定位请求一次性消费：切连接/改尺寸不重放', '刷新连接列表不重新展开已折叠文件夹'],
    pageErrors: errors,
  }))
} catch (error) {
  console.error(await page.locator('body').innerText().catch(() => ''), errors)
  throw error
} finally {
  await browser.close()
  await fixture.cleanup()
}