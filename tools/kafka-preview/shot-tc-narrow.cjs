const { chromium } = require('playwright')
;(async () => {
  const b = await chromium.launch({ headless: true })
  for (const w of [360, 520, 720]) {
    const p = await b.newPage({ viewport: { width: w, height: 800 }, deviceScaleFactor: 2 })
    await p.goto('http://127.0.0.1:8765/?view=topic', { waitUntil: 'networkidle' })
    await p.getByRole('button', { name: /^消费概览/ }).click()
    await p.waitForTimeout(500)
    await p.getByRole('button', { name: /查看消费组 .* 的消费明细/ }).first().click().catch(() => {})
    await p.waitForTimeout(500)
    console.log(w, await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })))
    await p.screenshot({ path: `tools/kafka-preview/out/tc-${w}.png` })
    await p.close()
  }
  await b.close()
})()
