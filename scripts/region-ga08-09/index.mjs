/**
 * GA-08 网格查找条 / GA-09 结果页脚 区域验收入口。
 *
 * 用法：
 *   node scripts/region-ga08-09/index.mjs                  # 两个区全跑
 *   node scripts/region-ga08-09/index.mjs --region GA-08   # 只跑一个区（任一维红则非 0 退出）
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from '../lib/browser.mjs'
import { renderMarkdown, VIEWPORTS, THEMES } from './shared.mjs'
import { verifyGa08 } from './measure-ga08.mjs'
import { verifyGa09 } from './measure-ga09.mjs'

const ROOT = resolve('.')
const BUILD = resolve(ROOT, 'node_modules/.cache/region-ga08-09')
const OUT = resolve(ROOT, '.trae/documents/ui-verification/regions')
const REGIONS = {
  'GA-08': { title: '网格查找条', verify: verifyGa08 },
  'GA-09': { title: '结果页脚', verify: verifyGa09 },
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

/** 真实组件 + 真实 style.css：esbuild 一并产出 fixture.js 与 fixture.css。 */
async function bundle() {
  await mkdir(BUILD, { recursive: true })
  await build({
    entryPoints: [resolve(ROOT, 'scripts/region-ga08-09/fixture.tsx')],
    bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic',
    outfile: join(BUILD, 'fixture.js'),
    loader: { '.tsx': 'tsx', '.ts': 'ts' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  })
  await writeFile(join(BUILD, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./fixture.css"><style>html,body,#app{height:100%;margin:0;overflow:hidden}</style></head><body><div id="app"></div><script type="module" src="./fixture.js"></script></body></html>', 'utf8')
}

function serve() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
  const server = createServer((request, response) => {
    // 夹具用 ?theme=&cap= 传参，静态路径必须先去查询串再判定入口。
    const pathname = decodeURIComponent((request.url || '/').split('?')[0])
    const name = pathname === '/' ? 'index.html' : pathname.slice(1)
    const file = join(BUILD, name)
    const ext = name.endsWith('.js') ? '.js' : name.endsWith('.css') ? '.css' : '.html'
    response.setHeader('Content-Type', types[ext])
    createReadStream(file).on('error', () => { response.statusCode = 404; response.end('missing') }).pipe(response)
  })
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, port: server.address().port })))
}

async function main() {
  const regions = parseRegions()
  await bundle()
  const { server, port } = await serve()
  const browser = await launchBrowser()
  const summary = []
  try {
    for (const region of regions) {
      const report = await REGIONS[region].verify({ browser, port })
      await mkdir(resolve(OUT, region), { recursive: true })
      await writeFile(resolve(OUT, `${region}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
      await writeFile(resolve(OUT, `${region}.md`), renderMarkdown(report), 'utf8')
      if (report.pageErrors?.length) console.warn(`[${region}] 页面运行时错误 ${report.pageErrors.length} 条：\n${report.pageErrors.join('\n')}`)
      summary.push({ region, verdict: report.regionVerdict, dims: Object.fromEntries(Object.entries(report.dimensions).map(([name, block]) => [name, block.verdict])), pageErrorCount: report.pageErrors?.length ?? 0 })
    }
  } finally {
    await browser.close()
    server.close()
  }

  console.table(summary.map(row => ({ 区域: row.region, 结论: row.verdict, 布局: row.dims.layout, 颜色: row.dims.color, 功能: row.dims.function, 交互: row.dims.interaction })))
  // 只有明确的 PASS 才退出 0：N/A（零检查 / 全 N/A）与 FAIL 都必须阻断。
  // 页面运行时异常同样决定退出码，不允许「报告里有错误但退出 0」。
  const regionFailed = summary.some(row => row.verdict !== 'PASS')
  const runtimeFailed = summary.some(row => row.pageErrorCount > 0)
  if (runtimeFailed) console.warn('[region-ga08-09] 页面运行时错误存在，验收不通过。')
  process.exitCode = regionFailed || runtimeFailed ? 1 : 0
}

main().catch(error => {
  console.error(error)
  process.exitCode = 2
})
