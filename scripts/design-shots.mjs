import { mkdir, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { launchBrowser } from './lib/browser.mjs'

/** 设计稿导出：1440 视口整页截图，超长页面按纵向分段 */
const ROOT = resolve(import.meta.dirname, '..')
const OUT_DIR = join(ROOT, 'design', 'shots')
const VIEWPORT_WIDTH = 1440
const VIEWPORT_HEIGHT = 1000
const MAX_SEGMENT_HEIGHT = 6000
const MIN_SEGMENT_HEIGHT = 2500

const DOCS = [
  { name: 'hint-hierarchy', file: 'design/hint-hierarchy.html' },
  { name: 'object-drawer', file: 'design/object-drawer.html' },
]

async function captureSegment(cdp, { x, y, width, height }, target) {
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x, y, width, height, scale: 1 },
  })
  await writeFile(target, Buffer.from(shot.data, 'base64'))
}

async function readLayout(page) {
  return page.evaluate(() => {
    const topOf = (el) => Math.round(el.getBoundingClientRect().top + window.scrollY)
    const candidates = [
      ...document.querySelectorAll('.wrap > header, .wrap > section, .wrap > footer, .wrap article.page'),
    ]
      .map(topOf)
      .filter((v) => v > 0)
    return {
      pageHeight: Math.ceil(document.documentElement.scrollHeight),
      candidates: [...new Set(candidates)].sort((a, b) => a - b),
    }
  })
}

/** 优先在区块起始处切分，找不到合适落点时退回等分 */
function pickCuts(pageHeight, candidates) {
  const count = Math.max(1, Math.ceil(pageHeight / MAX_SEGMENT_HEIGHT))
  if (count === 1) return [0, pageHeight]
  const cuts = [0]
  for (let i = 1; i < count; i += 1) {
    const target = (pageHeight * i) / count
    const low = cuts[i - 1] + MIN_SEGMENT_HEIGHT
    const high = pageHeight - MIN_SEGMENT_HEIGHT * (count - i)
    const usable = candidates.filter((v) => v >= low && v <= high)
    const snapped = usable.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0]
    cuts.push(snapped ?? Math.round(target))
  }
  cuts.push(pageHeight)
  return [...new Set(cuts)]
}

async function exportDoc(browser, doc) {
  const context = await browser.newContext({
    viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()
  const url = pathToFileURL(join(ROOT, doc.file)).href
  await page.goto(url, { waitUntil: 'load' })
  await page.evaluate(async () => {
    await document.fonts.ready
    for (const el of document.querySelectorAll('img')) {
      if (!el.complete) await new Promise((r) => el.addEventListener('load', r, { once: true }))
    }
  })
  await page.waitForTimeout(600)

  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }))
  if (metrics.scrollWidth > metrics.clientWidth) {
    throw new Error(
      `${doc.file} 出现横向溢出：scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`,
    )
  }

  const cdp = await context.newCDPSession(page)
  const { cssContentSize } = await cdp.send('Page.getLayoutMetrics')
  const width = Math.ceil(cssContentSize.width)
  const layout = await readLayout(page)
  const totalHeight = Math.max(layout.pageHeight, Math.ceil(cssContentSize.height))
  const cuts = pickCuts(totalHeight, layout.candidates)

  const outputs = []
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const y = cuts[i]
    const height = cuts[i + 1] - y
    const suffix = cuts.length === 2 ? 'full' : String(i + 1).padStart(2, '0')
    const target = join(OUT_DIR, `${doc.name}-${suffix}.png`)
    await captureSegment(cdp, { x: 0, y, width, height }, target)
    outputs.push({ file: target, width, height, y })
  }

  await context.close()
  return { doc: doc.file, viewportWidth: VIEWPORT_WIDTH, pageWidth: width, totalHeight, segments: cuts.length - 1, outputs }
}

await mkdir(OUT_DIR, { recursive: true })
const browser = await launchBrowser()
try {
  const results = []
  for (const doc of DOCS) results.push(await exportDoc(browser, doc))
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser.close()
}
