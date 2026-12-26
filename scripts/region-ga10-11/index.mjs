/**
 * GA-10 / GA-11 独立验收入口。
 * 用法：
 *   node scripts/region-ga10-11/index.mjs --region GA-10
 *   node scripts/region-ga10-11/index.mjs            # 两区都跑
 * 退出码：0 = 选中区域全部 PASS；1 = 存在 FAIL。
 */
import { launchBrowser } from '../lib/browser.mjs'
import { startFixture } from './fixture.mjs'
import { writeRegionReport } from './report.mjs'

const REGIONS = ['GA-10', 'GA-11']

function parseRegions(argv) {
  const index = argv.indexOf('--region')
  if (index < 0) return REGIONS
  const value = argv[index + 1]
  if (!REGIONS.includes(value)) throw new Error(`未知区域：${value}，可选 ${REGIONS.join(' / ')}`)
  return [value]
}

async function runRegion(region, context) {
  if (region === 'GA-10') {
    const { runGA10 } = await import('./ga10.mjs')
    return runGA10(context)
  }
  const { runGA11 } = await import('./ga11.mjs')
  return runGA11(context)
}

const selected = parseRegions(process.argv.slice(2))
const fixture = await startFixture()
const browser = await launchBrowser()
let failed = false
try {
  for (const region of selected) {
    const result = await runRegion(region, { browser, baseUrl: fixture.baseUrl })
    await writeRegionReport(result)
    const dims = Object.entries(result.dimensions).map(([name, dimension]) => `${name}:${dimension.verdict}`).join(' ')
    console.log(`${region} ${result.regionVerdict} (${dims})`)
    if (result.regionVerdict !== 'PASS') failed = true
  }
} finally {
  await browser.close()
  await fixture.close()
}
process.exit(failed ? 1 : 0)
