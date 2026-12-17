const { chromium } = require('playwright');
(async()=>{const b=await chromium.launch({headless:true});const p=await b.newPage({viewport:{width:1440,height:900}});await p.goto('http://127.0.0.1:8765/?view=group',{waitUntil:'networkidle'});await p.waitForTimeout(300);
console.log(await p.evaluate(()=>['.db-kafka-overview-detail','.db-kafka-tab-body:not([hidden])','.db-kfk-card','.db-kafka-results','.db-resource-section','.db-kfk-status'].map(s=>{const e=document.querySelector(s); if(!e)return [s,null]; const c=getComputedStyle(e); const r=e.getBoundingClientRect(); return [s,r.height,{flex:c.flex,display:c.display,minHeight:c.minHeight,overflow:c.overflow,marginTop:c.marginTop}]})));
await b.close()})();
