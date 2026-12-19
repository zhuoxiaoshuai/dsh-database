const { chromium } = require('playwright');
(async()=>{const b=await chromium.launch({headless:true});const p=await b.newPage({viewport:{width:1440,height:900}});await p.goto('http://127.0.0.1:8765/?view=group',{waitUntil:'networkidle'});await p.waitForTimeout(300);
console.log(await p.evaluate(()=>[...document.querySelectorAll('.db-kafka-table-toolbar')].map(e=>({text:e.innerText,rect:e.getBoundingClientRect().toJSON(),display:getComputedStyle(e).display,height:getComputedStyle(e).height,border:getComputedStyle(e).borderBottom}))));
await b.close()})();
