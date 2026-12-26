/** Open the database workbench through the host right-sidebar guide entry. */
export async function openDatabaseWorkbench(page) {
  const home = page.locator('.db-object-home').first()
  if (await home.isVisible().catch(() => false)) return
  const expand = page.getByRole('button', { name: '打开右侧边栏', exact: true })
  if (await expand.isVisible().catch(() => false)) await expand.first().click()
  const guideEntry = page.locator('[data-sidebar-right-guide-entry="database"]')
  if (!await guideEntry.isVisible().catch(() => false)) {
    const databaseTab = page.getByRole('tab', { name: '数据库', exact: true })
    if (await databaseTab.count() > 0) await databaseTab.first().click()
    else {
      const addTab = page.getByRole('button', { name: '新标签页', exact: true })
      if (await addTab.isVisible().catch(() => false)) await addTab.first().click()
    }
  }
  await guideEntry.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
  if (await guideEntry.first().isVisible().catch(() => false)) await guideEntry.first().click()
}