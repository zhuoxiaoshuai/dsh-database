const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=query',{waitUntil:'networkidle'});
  await page.getByRole('tab',{name:'构建模式'}).click();
  const input=page.locator('.db-kfk-build-form input').first(); await input.fill('prod.audit.trail'); await input.press('Enter');
  await page.getByRole('tab',{name:'查询模式'}).click(); await page.getByRole('tab',{name:'构建模式'}).click();
  console.log('topic retained', await page.locator('.db-kfk-build-form input').first().inputValue());
  console.log('draft retained', await page.locator('.db-kfk-draft').innerText());
  await browser.close();
})();
