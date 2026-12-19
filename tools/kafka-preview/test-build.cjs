const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:2});
  const errs=[]; page.on('console',m=>{if(m.type()==='error')errs.push(m.text())}); page.on('pageerror',e=>errs.push(String(e)));
  await page.goto('http://127.0.0.1:8765/?view=query',{waitUntil:'networkidle'});
  await page.getByRole('tab',{name:'构建'}).click();
  const input=page.locator('.db-kfk-build-form input').first();
  await input.fill('prod.audit.trail');
  await input.press('Enter');
  await page.waitForTimeout(200);
  await page.getByRole('button',{name:'生成草稿'}).click();
  await page.waitForTimeout(300);
  console.log('draft:', await page.locator('.db-kfk-draft').innerText());
  console.log('errors',JSON.stringify(errs));
  await page.screenshot({path:'tools/kafka-preview/out/query-build-filled.png'});
  await browser.close();
})();
