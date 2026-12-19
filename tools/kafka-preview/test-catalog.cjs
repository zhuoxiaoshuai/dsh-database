const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=catalog',{waitUntil:'networkidle'});
  await page.getByLabel('有积压').check(); await page.waitForTimeout(100);
  console.log('lag rows', await page.locator('.db-grid tbody tr').count(), await page.locator('.db-kafka-catalog-list .db-resource-summary').innerText());
  await page.getByLabel('有积压').uncheck(); await page.getByLabel('内部主题').check(); await page.waitForTimeout(100);
  console.log('internal rows', await page.locator('.db-grid tbody tr').count(), await page.locator('.db-kafka-catalog-list .db-resource-summary').innerText());
  await browser.close();
})();

