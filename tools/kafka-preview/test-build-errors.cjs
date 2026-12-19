const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=query',{waitUntil:'networkidle'});
  await page.getByRole('tab',{name:'构建模式'}).click();
  await page.getByRole('button',{name:'生成草稿'}).click(); await page.waitForTimeout(100);
  console.log('errors', await page.locator('.db-kfk-build-form .db-error').allInnerTexts());
  console.log('focus', await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')||document.activeElement?.tagName));
  console.log('draft', await page.locator('.db-kfk-draft').innerText());
  await browser.close();
})();
