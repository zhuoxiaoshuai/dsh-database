/**
 * GA-01/02/03 区域验收入口。
 *
 * 用法：
 *   node scripts/region-ga01-03/index.mjs                     # 三个区全跑
 *   node scripts/region-ga01-03/index.mjs --region GA-02      # 只跑一个区（红则非 0 退出）
 */
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createRecorder, regionExitCode, writeCard } from './report.mjs'
import { shotElement, shotPage, waitStable } from './measure.mjs'
import { measureGa01 } from './ga01.mjs'
import { measureGa02, prepareTree } from './ga02.mjs'
import { measureGa03 } from './ga03.mjs'

const ROOT = resolve('.')
const BUILD = resolve(ROOT, 'node_modules/.cache/region-ga01-03')
const OUT = resolve(ROOT, '.trae/documents/ui-verification/regions')
const VIEWPORTS = [1440, 1024, 640]
const THEMES = ['light', 'dark']
const BG = { light: '#F6F8FA', dark: '#171C24' }
const REGIONS = {
  'GA-01': { title: '应用外框', measure: measureGa01 },
  'GA-02': { title: '左树', measure: measureGa02 },
  'GA-03': { title: '页签条', measure: measureGa03 },
}

function parseRegions() {
  const args = process.argv.slice(2)
  const picked = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--region' && args[index + 1]) picked.push(args[index + 1])
  }
  if (!picked.length) return Object.keys(REGIONS)
  for (const region of picked) if (!REGIONS[region]) throw new Error(`未知区域：${region}（可选 ${Object.keys(REGIONS).join('/')}）`)
  return [...new Set(picked)]
}

/** 虚拟模块：把真实 theme.css + style.css 原样注入夹具。 */
function sourceCssPlugin(css) {
  return {
    name: 'source-css',
    setup(builder) {
      builder.onResolve({ filter: /^virtual:source-css$/ }, () => ({ path: 'virtual:source-css', namespace: 'source-css' }))
      builder.onLoad({ filter: /.*/, namespace: 'source-css' }, () => ({ contents: `export default ${JSON.stringify(css)}`, loader: 'js' }))
    },
  }
}

async function bundle() {
  await mkdir(BUILD, { recursive: true })
  const css = `${await readFile(resolve(ROOT, 'src/client/theme.css'), 'utf8')}\n${await readFile(resolve(ROOT, 'src/client/style.css'), 'utf8')}`
  await build({
    entryPoints: [resolve(ROOT, 'scripts/region-ga01-03/fixture.tsx')],
    bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic', outfile: join(BUILD, 'fixture.js'),
    loader: { '.tsx': 'tsx', '.ts': 'ts' }, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [sourceCssPlugin(css)], logLevel: 'silent',
  })
  await writeFile(join(BUILD, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>html,body,#app{height:100%;margin:0;overflow:hidden}</style></head><body><div id="app"></div><script type="module" src="./fixture.js"></script></body></html>', 'utf8')
}

function createFixtureServer() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
  return createServer((request, response) => {
    const name = request.url === '/' ? 'index.html' : decodeURIComponent((request.url || '/').split('?')[0].slice(1))
    const file = join(BUILD, name)
    response.setHeader('Content-Type', types[name.endsWith('.js') ? '.js' : '.html'])
    createReadStream(file).on('error', () => { response.statusCode = 404; response.end('missing') }).pipe(response)
  })
}

function serve(server) {
  return new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error',reject)
      resolve({ url: `http://127.0.0.1:${server.address().port}/` })
    })
  })
}

async function main() {
  const regions = parseRegions()
  let server
  let browser
  let context
  let page
  let url
  const pageErrors = []

  const recorders = Object.fromEntries(regions.map(region => [region, createRecorder({
    region, title: REGIONS[region].title, viewports: VIEWPORTS, themes: THEMES,
    entry: `node scripts/region-ga01-03/index.mjs --region ${region}`,
  })]))
  const evidence = Object.fromEntries(regions.map(region => [region, []]))

  const makeShot = (region, viewport, theme) => async (name, target = 'page') => {
    const rel = `regions/${region}/${viewport}-${theme}-${name}.png`
    const file = resolve(OUT, region, `${viewport}-${theme}-${name}.png`)
    try {
      if (target === 'page') await shotPage(page, file)
      else await shotElement(page, file, target)
      evidence[region].push(rel)
      return rel
    } catch (error) {
      console.warn(`[${region}] 截图失败 ${name}：${error.message}`)
      return ''
    }
  }

  try {
    await bundle()
    server = createFixtureServer()
    const served = await serve(server)
    url = served.url
    browser = await chromium.launch({ headless: true })
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    page = await context.newPage()
    page.on('pageerror', error => { if (pageErrors.length < 8) pageErrors.push(String(error.message || error)) })
    await page.goto(url, { waitUntil: 'load' })
    await page.waitForSelector('.db-workbench')
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport, height: 900 })
      for (const theme of THEMES) {
        await page.evaluate(({ mode }) => { window.fixture.setTheme(mode); window.fixture.mount({ tabs: 'few' }) }, { mode: theme })
        await page.waitForFunction(expected => {
          const node = document.querySelector('.db-workbench')
          return !!node && getComputedStyle(node).getPropertyValue('--db-bg').trim().toUpperCase() === expected
        }, BG[theme], { timeout: 6000 })
        await waitStable(page)

        for (const region of regions) {
          // 每区独立根容器：GA-02 会把 #app 换成树夹具，进入下一区前必须重新挂载页签夹具，
          // 否则 GA-03 量到的是被替换后的空根（.db-task-strip 宽 0）。区域之间不共享被替换的 #app。
          if (region !== 'GA-02') {
            await page.evaluate(({ mode }) => { window.fixture.setTheme(mode); window.fixture.mount({ tabs: 'few' }) }, { mode: theme })
            await waitStable(page)
          }
          const ctx = { page, viewport, theme, record: recorders[region], shot: makeShot(region, viewport, theme) }
          if (region === 'GA-02') await prepareTree(page)
          await REGIONS[region].measure(ctx)
          console.info(`完成 ${region} ${viewport} ${theme}`)
        }
      }
    }
  } finally {
    if (page) await page.close()
    if (context) await context.close()
    if (browser) await browser.close()
    if (server) await new Promise(done => server.close(done))
  }

  const summary = []
  for (const region of regions) {
    const report = recorders[region].result()
    report.evidence = evidence[region]
    await mkdir(resolve(OUT, region), { recursive: true })
    await writeFile(resolve(OUT, `${region}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    await writeCard(resolve(OUT, `${region}.md`), report, evidence[region])
    summary.push({ region, verdict: report.regionVerdict, dims: Object.fromEntries(Object.entries(report.dimensions).map(([name, block]) => [name, block.verdict])) })
  }

  console.table(summary.map(row => ({ 区域: row.region, 结论: row.verdict, 布局: row.dims.layout, 颜色: row.dims.color, 功能: row.dims.function, 交互: row.dims.interaction })))
  if (pageErrors.length) console.warn(`页面运行时错误 ${pageErrors.length} 条：\n${pageErrors.join('\n')}`)
  process.exitCode = regionExitCode(summary.map(row => row.verdict))
}

main().catch(error => {
  console.error(error)
  process.exitCode = 2
})
