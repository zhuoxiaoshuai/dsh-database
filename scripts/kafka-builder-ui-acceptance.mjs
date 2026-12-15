import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { parseKafkaCommand } from '../src/shared/kafka-command.mjs'

/**
 * Kafka 查询工作台验收：
 * 1) 「查询 / 构建」是同一页两个模式，切换不丢表单与草稿；
 * 2) 构建器不再是弹窗，草稿在右栏实时生成，错误在表单内聚焦；
 * 3) 查询模式的执行、写确认、结果页签仍按原口径工作；
 * 4) 420 / 768 / 1200 三档宽度与明暗主题无横向溢出。
 */
const outdir = resolve('artifacts/kafka-command-builder/ui')
await mkdir(outdir, { recursive: true })
await build({ entryPoints: ['test/fixtures/kafka-builder-ui.tsx'], bundle: true, format: 'esm', outdir, entryNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const file = resolve(outdir, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(outdir + '\\') && !file.startsWith(outdir + '/')) { response.writeHead(404); response.end(); return }
  try { const body = await readFile(file); response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html' }); response.end(body) } catch { response.writeHead(404); response.end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await launchBrowser({ headless: true })
const checks = [], errors = []
const url = `http://127.0.0.1:${server.address().port}/`

async function openWorkspace(width = 1200, theme = 'light') {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme })
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
  const workspace = page.getByLabel('Kafka 工作区', { exact: true })
  // 对象分类里的「查询」是已保存查询列表；从它点「新建查询」才进入查询工作台。
  await workspace.getByRole('tab', { name: '查询', exact: true }).click()
  await workspace.getByRole('button', { name: '新建查询', exact: true }).click()
  const editor = workspace.getByLabel('Kafka 命令', { exact: true })
  await editor.waitFor()
  return { page, workspace, editor }
}
async function openBuilder(workspace) {
  await workspace.getByRole('tab', { name: '构建模式', exact: true }).click()
  const panel = workspace.locator('.db-kfk-build')
  await panel.waitFor()
  return {
    panel,
    draft: panel.locator('pre.db-kfk-draft'),
    kind: panel.getByLabel('Kafka 命令操作', { exact: true }),
  }
}

try {
  // 1. 两种模式共用页头；切换保留查询草稿与构建参数；生成草稿不弹窗、错误就地聚焦。
  for (const width of [420, 768, 1200]) for (const theme of ['light', 'dark']) {
    const { page, workspace, editor } = await openWorkspace(width, theme)
    try {
      await editor.fill('TOPICS')
      const builder = await openBuilder(workspace)
      await builder.kind.selectOption('peek')
      await builder.panel.getByLabel('Topic', { exact: true }).fill('orders')
      await builder.panel.getByLabel('Topic', { exact: true }).press('Escape')
      await builder.panel.getByLabel('读取起点', { exact: true }).selectOption('offset')
      await builder.panel.getByLabel('起始 Offset', { exact: true }).fill('9007199254740993')
      await builder.panel.getByLabel('最多读取条数', { exact: true }).fill('20')
      assert.equal((await builder.draft.innerText()).trimEnd(), 'PEEK "orders" PARTITION 0 FROM OFFSET 9007199254740993 LIMIT 20')
      await page.keyboard.press('Escape') // 候选浮层点外只关闭、吞掉这一次点击；先收起再点按钮。
      await builder.panel.getByRole('button', { name: '生成草稿', exact: true }).click()
      assert.equal(await workspace.getByRole('dialog').count(), 0, '构建器不应再以弹窗出现')
      await page.screenshot({ path: resolve(outdir, `composer-${width}-${theme}.png`) })

      // 切回查询再回来：查询正文与构建表单都保留。
      await workspace.getByRole('tab', { name: '查询模式', exact: true }).click()
      assert.equal((await editor.innerText()).trim(), 'TOPICS')
      await workspace.getByRole('tab', { name: '构建模式', exact: true }).click()
      assert.equal(await builder.panel.getByLabel('Topic', { exact: true }).inputValue(), 'orders')
      assert.equal(await builder.panel.getByLabel('起始 Offset', { exact: true }).inputValue(), '9007199254740993')

      // 清空必填项后生成：错误出现在表单内，焦点落到 Topic，且不产生执行。
      await builder.panel.getByLabel('Topic', { exact: true }).fill('')
      await page.waitForTimeout(120)
      await page.keyboard.press('Escape')
      await builder.panel.getByRole('button', { name: '生成草稿', exact: true }).click()
      await builder.panel.getByText('Topic 名称无效', { exact: true }).waitFor()
      assert.equal(await builder.panel.getByLabel('Topic', { exact: true }).evaluate(el => el === document.activeElement), true)
      assert.equal(await page.evaluate(() => window.kafkaBuilderFixture.state.runs.length), 0)

      const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }))
      assert.ok(overflow.sw <= overflow.cw + 1, `横向溢出 ${overflow.sw} > ${overflow.cw}`)
      checks.push({ width, theme, singleShell: true, modeStateKept: true, inlineError: true })
    } finally { await page.close() }
  }

  // 2. 构建器的操作类型切换、草稿解析、写操作环境门禁。
  {
    const { page, workspace } = await openWorkspace()
    try {
      const builder = await openBuilder(workspace)
      await builder.panel.getByLabel('Topic', { exact: true }).fill('orders')
      for (const kind of ['topics', 'describe', 'topic-groups', 'groups', 'group', 'group-topics', 'peek', 'scan']) {
        await builder.kind.selectOption(kind)
        if (await builder.panel.getByLabel('Topic', { exact: true }).count()) await builder.panel.getByLabel('Topic', { exact: true }).fill('orders')
        if (await builder.panel.getByLabel('消费组', { exact: true }).count()) await builder.panel.getByLabel('消费组', { exact: true }).fill('billing')
        if (['scan'].includes(kind)) await builder.panel.getByLabel('位置类型', { exact: true }).selectOption('time')
        if (['scan'].includes(kind)) await builder.panel.getByLabel('日期时间', { exact: true }).fill('2026-10-16T12:00')
        const command = await builder.draft.innerText()
        assert.equal(parseKafkaCommand(command).kind, kind, `${kind} 草稿解析失败：${command}`)
      }
      await builder.kind.selectOption('produce-batch')
      await builder.panel.getByLabel('Topic', { exact: true }).fill('orders')
      await builder.panel.getByLabel('Topic', { exact: true }).press('Escape')
      await builder.panel.getByLabel('消息 1 Value', { exact: true }).fill('first\nsecond; {"a":1}')
      await builder.panel.getByRole('button', { name: '添加消息', exact: true }).click()
      await builder.panel.getByLabel('消息 2 Value格式', { exact: true }).selectOption('base64')
      await builder.panel.getByLabel('消息 2 Value', { exact: true }).fill('AP8=')
      assert.match(await builder.draft.innerText(), /"base64":"AP8="/)

      // 切换环境到 UAT：写操作选项禁用，按钮提示只读。
      await page.evaluate(() => window.kafkaBuilderFixture.setEnvironment('uat'))
      assert.equal(await builder.panel.locator('option[value="produce"]').isDisabled(), true)
      assert.equal(await builder.panel.getByRole('button', { name: '生成草稿', exact: true }).isDisabled(), true)
      assert.match(await builder.panel.innerText(), /写操作仅 SIT 开放|只读/)
      checks.push({ operationKinds: 8, binaryCards: true, uatWriteGate: true })
    } finally { await page.close() }
  }

  // 3. 查询模式原有执行链：批量执行、结果页签、写确认、失败即停。
  {
    const { page, workspace, editor } = await openWorkspace()
    try {
      await editor.fill('TOPICS\nGROUPS')
      await editor.press('ControlOrMeta+Enter')
      await workspace.getByText('2/2 成功', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.kafkaBuilderFixture.state.runs.map(item => item.text)), ['TOPICS', 'GROUPS'])
      await workspace.getByRole('tab', { name: '结果 2 · GROUPS · 成功', exact: true }).click()
      await workspace.getByText('billing', { exact: true }).first().waitFor()

      await page.evaluate(() => window.kafkaBuilderFixture.resetRuns())
      await editor.fill('PRODUCE {"topic":"orders","value":"hello"}\nTOPICS')
      await editor.press('ControlOrMeta+Enter')
      const confirm = page.getByRole('dialog', { name: '确认 Kafka 写操作' })
      await confirm.waitFor()
      assert.match(await confirm.innerText(), /orders/)
      assert.equal(await page.evaluate(() => window.kafkaBuilderFixture.state.runs.length), 0)
      await confirm.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(await page.evaluate(() => window.kafkaBuilderFixture.state.runs.length), 0)
      checks.push({ batchRun: true, resultTabs: true, writeConfirmation: true })
    } finally { await page.close() }
  }

  assert.deepEqual(errors, [])
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify({ status: 'PASS', checks, errors }, null, 2))
  console.log(JSON.stringify({ status: 'PASS', cases: checks.length, output: outdir }))
} catch (error) {
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify({ status: 'FAIL', checks, errors, error: String(error), stack: error.stack }, null, 2))
  throw error
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
