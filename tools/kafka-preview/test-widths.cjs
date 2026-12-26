const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  for (const width of [1180,1024,900]) {
    for (const view of ['catalog','query']) {
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.goto(`http://127.0.0.1:8765/?view=${view}`,{waitUntil:'networkidle'});
      if(view==='query') await page.getByRole('tab',{name:'构建模式'}).click();
      const m=await page.evaluate(()=>({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth}));
      console.log(width,view,m);
      await page.screenshot({path:`tools/kafka-preview/out/${view}-${width}.png`});
      await page.close();
    }
  }
  await browser.close();
})();
