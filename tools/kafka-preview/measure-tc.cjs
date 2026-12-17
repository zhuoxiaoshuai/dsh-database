const { chromium } = require('playwright')
;(async () => {
  const b = await chromium.launch({ headless: true })
  const p = await b.newPage({ viewport: { width: 720, height: 800 } })
  await p.goto('http://127.0.0.1:8765/?view=topic', { waitUntil: 'networkidle' })
  await p.getByRole('button', { name: /^消费概览/ }).click()
  await p.waitForTimeout(400)
  console.log(await p.evaluate(() => {
    const panel = [...document.querySelectorAll('.db-kafka-panel')].find(el => el.getBoundingClientRect().width)
    const table = panel?.querySelector('table.db-grid')
    const tds = [...(table?.querySelectorAll('tbody tr:first-child td') || [])]
    return { panel: panel?.getBoundingClientRect().toJSON(), table: table?.getBoundingClientRect().toJSON(), cells: tds.map(td => { const r=document.createRange(); r.selectNodeContents(td); const cs=getComputedStyle(td); return { text: td.textContent, w: td.getBoundingClientRect().width, cw: td.clientWidth, content: r.getBoundingClientRect().width, pad: cs.paddingLeft + '/' + cs.paddingRight, font: cs.fontSize } }) }
  }))
  await b.close()
})()
