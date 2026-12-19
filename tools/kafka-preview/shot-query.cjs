const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:2});
  const errs=[]; page.on('console',m=>{if(m.type()==='error')errs.push(m.text())}); page.on('pageerror',e=>errs.push(String(e)));
  await page.goto('http://127.0.0.1:8765/?view=query',{waitUntil:'networkidle'});
  await page.screenshot({path:'tools/kafka-preview/out/query.png'});
  await page.getByRole('tab',{name:'构建'}).click();
  await page.waitForTimeout(200);
  await page.screenshot({path:'tools/kafka-preview/out/query-build.png'});
  console.log('errors',JSON.stringify(errs));
  console.log('height',await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sh:document.documentElement.scrollHeight,ch:document.documentElement.clientHeight})));
  await browser.close();
})();
