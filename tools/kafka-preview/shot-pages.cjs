const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:2});
  const errs=[]; page.on('console',m=>{if(m.type()==='error')errs.push(m.text())}); page.on('pageerror',e=>errs.push(String(e)));
  for (const view of ['catalog','topic','group','relation']) {
    await page.goto(`http://127.0.0.1:8765/?view=${view}`,{waitUntil:'networkidle'});
    await page.waitForTimeout(300);
    await page.screenshot({path:`tools/kafka-preview/out/${view}.png`});
    console.log(view, await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,sh:document.documentElement.scrollHeight,ch:document.documentElement.clientHeight})));
  }
  console.log('errors',JSON.stringify(errs));
  await browser.close();
})();
