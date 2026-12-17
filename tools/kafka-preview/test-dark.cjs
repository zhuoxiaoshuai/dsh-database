const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  for (const view of ['catalog','query','topic']) {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.goto(`http://127.0.0.1:8765/?view=${view}`,{waitUntil:'networkidle'});
    await page.evaluate(()=>document.body.dataset.dsDarkTheme='true');
    if(view==='query') await page.getByRole('tab',{name:'构建模式'}).click();
    await page.waitForTimeout(100);
    await page.screenshot({path:`tools/kafka-preview/out/${view}-dark.png`});
    console.log(view, await page.evaluate(()=>({bg:getComputedStyle(document.body).backgroundColor, sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})));
    await page.close();
  }
  await browser.close();
})();
