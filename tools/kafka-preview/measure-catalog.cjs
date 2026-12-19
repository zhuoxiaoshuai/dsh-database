const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true}); const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:8765/?view=catalog',{waitUntil:'networkidle'});
  for (const sel of ['.db-object-list-shell','.db-object-list-body','.db-kafka-catalog-table','.db-kafka-catalog-table>.db-table','.db-kfk-catalog-status']) {
    console.log(sel, await page.locator(sel).evaluate(el=>{const s=getComputedStyle(el);const r=el.getBoundingClientRect();return {h:r.height,y:r.y,flex:s.flex,display:s.display,minHeight:s.minHeight,overflow:s.overflow}}));
  }
  await browser.close();
})();
