const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=query',{waitUntil:'networkidle'}); await page.getByRole('tab',{name:'构建'}).click();
  console.log(await page.locator('.db-kfk-build-form').evaluate(el=>({width:getComputedStyle(el).width,max:getComputedStyle(el).maxWidth, box:el.getBoundingClientRect().toJSON()})));
  console.log(await page.locator('.db-kfk-build-form input').first().evaluate(el=>({width:getComputedStyle(el).width,max:getComputedStyle(el).maxWidth,box:el.getBoundingClientRect().toJSON()})));
  await browser.close();
})();
