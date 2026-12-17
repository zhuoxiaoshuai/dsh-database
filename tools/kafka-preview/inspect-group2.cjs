const { chromium } = require('playwright');
(async()=>{const b=await chromium.launch({headless:true});const p=await b.newPage({viewport:{width:1440,height:900}});await p.goto('http://127.0.0.1:8765/?view=group',{waitUntil:'networkidle'});await p.waitForTimeout(300);
console.log(await p.evaluate(()=>{const e=document.querySelector('.db-kafka-results'); let a=e; const out=[]; while(a&&out.length<5){out.push({tag:a.tagName,cls:a.className,flex:getComputedStyle(a).flex,dir:getComputedStyle(a).flexDirection});a=a.parentElement} return out}));
await b.close()})();
