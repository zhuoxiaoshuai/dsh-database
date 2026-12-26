const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=catalog',{waitUntil:'networkidle'});
  for (const sel of ['body','#app','.db-workbench','.db-kafka-overview-detail']) {
    console.log(sel, await page.locator(sel).evaluate(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return {h:r.height,y:r.y,flex:s.flex,display:s.display,minHeight:s.minHeight,maxHeight:s.maxHeight,overflow:s.overflow}}));
  }
  await browser.close();
})();
