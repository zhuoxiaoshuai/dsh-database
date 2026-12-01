import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'

const outdir = resolve('artifacts/ui/review-fix-b16-b19-b21-b45')
await mkdir(outdir, { recursive: true })

// BEFORE 验证只在临时目录覆盖源码，绝不写回工作树。
const overrideRoot = process.env.REVIEW_FIX_SOURCE_DIR?.trim()
const overriddenSources = new Set([
  'src/client/workspace/shell/connection-tree-draft.tsx',
  'src/client/kafka/catalog-list.tsx',
  'src/client/kafka/topic-partitions.tsx',
  'src/client/kafka/catalog-tree.tsx',
])
await build({
  entryPoints: [resolve('test/fixtures/review-fix-b16-b19-b21-b45-ui.tsx')],
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
  plugins: overrideRoot ? [{
    name: 'review-fix-source-override',
    setup(builder) {
      builder.onLoad({ filter: /\.tsx$/ }, async args => {
        const source = relative(resolve('.'), args.path).split(sep).join('/')
        if (!overriddenSources.has(source)) return undefined
        return {
          contents: await readFile(resolve(overrideRoot, source), 'utf8'),
          loader: 'tsx',
          resolveDir: dirname(args.path),
        }
      })
    },
  }] : [],
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
page.setDefaultTimeout(8000)
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
const checks = []
const failures = []

const folderRow = label => page.locator('[data-tree-kind="folder"]').filter({
  has: page.locator(':scope > .db-tree-folder > .db-tree-row > .db-tree-label', { hasText: new RegExp(`^${label}$`) }),
})
const openCase = async name => {
  await page.goto(`http://127.0.0.1:${server.address().port}/?case=${name}`)
  await page.locator(`[data-fixture-case="${name}"], .db-conn-tree`).first().waitFor()
}
const deepDraft = async () => {
  await page.evaluate(() => window.reviewFix.setDeepFolders())
  await page.getByRole('button', { name: '展开全部', exact: true }).click()
  await folderRow('L5').hover()
  await page.getByLabel('L5 文件夹操作', { exact: true }).click()
  await page.getByRole('menuitem', { name: '新建子文件夹', exact: true }).click()
  const input = page.getByLabel('文件夹名称', { exact: true })
  await input.fill('第六层')
  await input.press('Enter')
  await page.getByRole('alert').filter({ hasText: '文件夹层级不能超过 5 层' }).waitFor()
  return input
}

const cases = {
  async 'b16'() {
    for (const action of ['enter', 'escape', 'blur']) {
      await openCase('b16')
      const input = await deepDraft()
      if (action === 'enter') {
        await page.evaluate(() => window.reviewFix.allowDeepDraft())
        await input.press('Enter')
        await folderRow('第六层').locator(':scope > .db-tree-folder > .db-tree-row').waitFor()
        checks.push('B-16 校验失败后 Enter 可重试并成功')
      } else if (action === 'escape') {
        await input.press('Escape')
        await page.locator('[data-inline-edit]').waitFor({ state: 'detached' })
        checks.push('B-16 校验失败后 Escape 可取消')
      } else {
        await page.evaluate(() => window.reviewFix.allowDeepDraft())
        await page.locator('#outside').click()
        await folderRow('第六层').locator(':scope > .db-tree-folder > .db-tree-row').waitFor()
        checks.push('B-16 校验失败后 blur 可重试并成功')
      }
    }
  },
  async 'b19'() {
    await openCase('b19')
    await page.getByRole('alert').filter({ hasText: 'FIRST_LIST_FAILED' }).waitFor()
    assert.equal(await page.evaluate(() => window.reviewFix.probe.topicListCalls), 1)
    await page.evaluate(() => window.reviewFix.setActive(false))
    await page.locator('[data-fixture-case="b19"][data-active="false"]').waitFor()
    await page.evaluate(() => window.reviewFix.setActive(true))
    await page.locator('[data-fixture-case="b19"][data-active="true"]').waitFor()
    await page.getByRole('row').filter({ hasText: 'recovered-topic' }).waitFor()
    assert.equal(await page.evaluate(() => window.reviewFix.probe.topicListCalls), 2, 'active 恢复后应自动重试一次')
    checks.push('B-19 首次 list 失败后 active false/true 自动重试成功')

    await page.goto(`http://127.0.0.1:${server.address().port}/?case=b19&hold=1`)
    await page.locator('[data-fixture-case="b19"]').waitFor()
    await page.waitForFunction(() => window.reviewFix?.probe.topicListCalls === 1)
    await page.evaluate(() => window.reviewFix.setActive(false))
    await page.locator('[data-fixture-case="b19"][data-active="false"]').waitFor()
    await page.evaluate(() => window.reviewFix.setActive(true))
    await page.locator('[data-fixture-case="b19"][data-active="true"]').waitFor()
    await page.getByRole('row').filter({ hasText: 'recovered-topic' }).waitFor()
    assert.equal(await page.evaluate(() => window.reviewFix.probe.topicListCalls), 2, '隐藏中断后恢复应重试')
    checks.push('B-19 首次 list 未决时 active 恢复可中止旧请求并重试')
  },
  async 'b21'() {
    await openCase('b21')
    await page.getByText(/1 个关联组读取失败，分区积压与消费者信息不完整/).waitFor()
    assert.match(await page.locator('.db-warning-note').innerText(), /不完整/)
    await page.getByText('-/2 个分区', { exact: true }).waitFor()
    const lag = page.getByRole('checkbox', { name: '有积压分区', exact: true })
    const consumers = page.getByRole('checkbox', { name: '有消费者分区', exact: true })
    assert.equal(await lag.isDisabled(), true, '部分失败时“有积压”筛选必须禁用')
    assert.equal(await consumers.isDisabled(), true, '部分失败时“有消费者”筛选必须禁用')
    checks.push('B-21 混合成功/失败时消费筛选禁用并提示数据不完整')
  },
  async 'b45'() {
    await openCase('b45')
    for (const root of ['connection-a', 'connection-b']) {
      await page.locator(`[data-fixture-root="${root}"]`).getByRole('button', { name: '展开 Topics', exact: true }).click()
      await page.locator(`[data-fixture-root="${root}"] [data-object-ref="topic:orders"]`).waitFor()
    }
    await page.evaluate(() => {
      window.reviewFix.scrolls = []
      Element.prototype.scrollIntoView = function () {
        window.reviewFix.scrolls.push({
          root: this.closest('[data-fixture-root]')?.getAttribute('data-fixture-root'),
          ref: this.getAttribute('data-object-ref'),
          title: this.getAttribute('data-title'),
        })
      }
    })
    await page.locator('[data-fixture-root="connection-a"] [data-object-ref="topic:orders"]').click()
    await page.waitForFunction(() => window.reviewFix.scrolls.length === 1)
    await page.evaluate(() => { window.reviewFix.scrolls = [] })
    await page.locator('[data-fixture-root="connection-b"] [data-object-ref="topic:orders"]').click()
    await page.waitForFunction(() => window.reviewFix.scrolls.length === 1)
    assert.deepEqual(await page.evaluate(() => window.reviewFix.scrolls), [
      { root: 'connection-b', ref: 'topic:orders', title: 'orders' },
    ], '第二个连接必须只滚动自己的精确 Topic 节点，不得命中第一个连接的同名节点')
    checks.push('B-45 两个连接同名 Topic 仅滚动第二个根内精确节点')
  },
}

const requested = process.env.REVIEW_FIX_CASE?.trim()
const selected = requested ? [requested] : Object.keys(cases)
if (selected.some(name => !cases[name])) throw new Error(`unknown REVIEW_FIX_CASE: ${requested}`)
try {
  for (const name of selected) {
    try {
      await cases[name]()
    } catch (error) {
      const body = await page.locator('body').innerText().catch(() => '')
      failures.push({ case: name, message: error.message, body: body.slice(0, 1200) })
      console.error(`${name}: FAIL: ${error.message}`)
      if (body) console.error(body.slice(0, 1200))
    }
  }
  assert.deepEqual(pageErrors, [])
  if (failures.length) throw new Error(`${failures.length} regression case(s) failed`)
  const report = { status: 'PASS', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  const report = { status: 'FAIL', checks, failures, pageErrors, message: error.message }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.error(JSON.stringify(report, null, 2))
  throw error
} finally {
  await page.close()
  await browser.close()
  await new Promise(done => server.close(done))
}
