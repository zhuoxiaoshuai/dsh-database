import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/kafka-readonly-ui')
await mkdir(outdir, { recursive: true })
await build({ entryPoints: ['test/fixtures/kafka-readonly-ui.tsx'], bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  try {
    const file = resolve(outdir, '.' + (path === '/' ? '/index.html' : path))
    if (!file.startsWith(outdir + '\\') && !file.startsWith(outdir + '/')) { response.writeHead(404); response.end(); return }
    const body = await readFile(file)
    response.writeHead(200, { 'Content-Type': path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'text/html' }); response.end(body)
  } catch { response.writeHead(404); response.end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await launchBrowser({ headless: true })
const checks = [], errors = []
try {
  const cancellationPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  cancellationPage.setDefaultTimeout(8000)
  cancellationPage.on('pageerror', error => errors.push(error.message))
  try {
    await cancellationPage.goto(`http://127.0.0.1:${server.address().port}/?b37=1`)
    const workspace = cancellationPage.getByLabel('Kafka 工作区', { exact: true })
    await workspace.waitFor()
    const choose = name => cancellationPage.getByRole('button', { name, exact: true }).click()
    await cancellationPage.evaluate(() => window.kafkaFixture.setBacklogTopics(['topic-1', 'topic-2', 'topic-3', 'topic-4', 'topic-5', 'topic-6', 'topic-7', 'topic-8']))
    await cancellationPage.evaluate(() => window.kafkaFixture.startBacklog())
    await choose('选择积压组')
    await cancellationPage.waitForFunction(() => window.kafkaFixture.state.started === 4)
    await cancellationPage.evaluate(() => window.kafkaFixture.stopHangingBacklog())
    await choose('选择 billing')
    await cancellationPage.getByTestId('current-group').filter({ hasText: /^billing$/ }).waitFor()
    await cancellationPage.evaluate(() => window.kafkaFixture.releaseBacklogTopics())
    await cancellationPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const cancellation = await cancellationPage.evaluate(() => ({ started: window.kafkaFixture.state.started, aborted: window.kafkaFixture.state.aborted }))
    assert.deepEqual(cancellation, { started: 4, aborted: 4 }, 'switching away must abort all four pending Topic reads and must not start the backlog')
    checks.push({ groupTopicBacklogCancelledOnGroupSwitch: true, ...cancellation })
    await writeFile(resolve(outdir, 'b37-report.json'), JSON.stringify({ status: 'PASS', checks: checks.at(-1), pageErrors: errors }, null, 2))
  } catch (error) {
    await writeFile(resolve(outdir, 'cancellation-failure.json'), JSON.stringify({ message: error.message, text: await cancellationPage.locator('body').innerText(), fixture: await cancellationPage.evaluate(() => window.kafkaFixture?.state) }, null, 2))
    throw error
  } finally { await cancellationPage.close() }
  if (process.env.DSH_KAFKA_B37_ONLY === '1') {
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ status: 'PASS', cases: 1, report: 'artifacts/kafka-readonly-ui/b37-report.json' }))
  } else {
  for (const width of [420, 768, 1200]) for (const colorScheme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme, acceptDownloads: true })
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/`)
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, colorScheme)
      const workspace = page.getByLabel('Kafka 工作区', { exact: true })
      await workspace.waitFor()
      // 对象列表在左侧连接树；fixture 用 header 按钮模拟左树点选。
      const choose = name => page.getByRole('button', { name, exact: true }).click()
      await choose('选择 orders')
      await workspace.getByRole('button', { name: '消费概览', exact: true }).waitFor()
      await workspace.getByText('积压合计', { exact: true }).waitFor()
      assert.equal(await workspace.getByRole('button', { name: '消费概览', exact: true }).getAttribute('aria-pressed'), 'true')
      // 查询页签不是常驻 tab（default-tabs.ts OPEN_QUERY_TAB_BY_DEFAULT=false），由「新建任务」菜单打开。
      await workspace.getByRole('button', { name: '新建任务', exact: true }).click()
      await page.getByRole('menuitem', { name: '查询', exact: true }).click()
      const editor = () => workspace.locator('.db-tab-body:not([hidden])').getByLabel('Kafka 命令')
      const fillEditor = async text => { const editView=workspace.getByRole('tablist',{name:'编辑与结果'}).getByRole('tab',{name:'编辑',exact:true}); if(width<480)await editView.waitFor(); if(await editView.isVisible())await editView.click(); await editor().fill(text) }
      const names = async () => {
        await fillEditor('DESCRIBE '); await editor().press('End'); await editor().press('Control+Shift+Space')
        await page.locator('.cm-tooltip-autocomplete').getByText('orders', { exact: true }).waitFor()
        const before = await page.evaluate(() => window.kafkaFixture.state.runs)
        await page.locator('.cm-tooltip-autocomplete').getByText('orders', { exact: true }).click()
        assert.equal(await editor().innerText(), 'DESCRIBE "orders"')
        assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), before)
      }
      await names()
      await fillEditor('PEE'); await editor().press('End'); await editor().press('Control+Shift+Space')
      await page.locator('.cm-tooltip-autocomplete').getByText('PEEK', { exact: true }).waitFor()
      await editor().press('ArrowDown'); await editor().press('Enter')
      assert.equal(await editor().innerText(), 'PEEK')
      assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 0)
      await editor().dispatchEvent('compositionstart', { data: '' })
      await editor().press('Enter')
      assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 0)
      await editor().dispatchEvent('compositionend', { data: '' })
      await fillEditor('PEEK "orders" PARTITION 0 FROM LATEST LIMIT 2'); await editor().press('ControlOrMeta+Enter')
      await workspace.getByRole('button', { name: '查看 JSON' }).click()
      await workspace.getByText('"a": 1', { exact: false }).waitFor()
      await workspace.getByRole('button', { name: '查看原文' }).click()
      const download = page.waitForEvent('download')
      // 结果操作默认收进摘要行末尾的“操作”折叠，先展开再导出。
      await workspace.locator('.db-kafka-result-actions > summary').click()
      await workspace.getByRole('button', { name: '导出当前结果 JSON' }).click()
      const file = await (await download).path()
      const exported = JSON.parse(await readFile(file, 'utf8'))
      assert.equal(exported.result.complete, false); assert.equal(exported.result.messages[1].value.length, 99999)
      assert.equal(exported.result.messages[1].value.base64, '/w==')
      await fillEditor('TOPICS SEARCH "order"'); await editor().press('ControlOrMeta+Enter')
      await workspace.getByRole('button', { name: '下一页草稿' }).click()
      assert.equal(await editor().innerText(), 'TOPICS SEARCH "order" CURSOR 100')
      assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 2)
      await workspace.getByRole('tab', { name: '总览', exact: true }).click()
      await choose('选择 orders')
      await workspace.getByRole('button', { name: '更多 Kafka 操作' }).click()
      await page.getByRole('menuitem', { name: '发布单条消息草稿' }).click()
      await workspace.getByRole('tab', { name: '查询', exact: true }).click()
      assert.equal(await editor().innerText(), 'PRODUCE {"topic":"orders","value":""}')
      let publishConfirmation = ''
      await fillEditor('PRODUCE {"topic":"orders","value":"hello"}')
      await editor().press('ControlOrMeta+Enter')
      const publishDialog=page.getByRole('dialog',{name:'确认 PRODUCE'});await publishDialog.waitFor();publishConfirmation=await publishDialog.innerText();await publishDialog.getByRole('button',{name:'执行 PRODUCE',exact:true}).click()
      await workspace.getByText('Broker 已确认发布到 orders', { exact: false }).waitFor()
      assert.match(publishConfirmation, /orders/)
      assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 3)
      await workspace.getByRole('tab', { name: 'AI 查询', exact: true }).click()
      await fillEditor('PRODUCE {"topic":"orders","value":"hello"}')
      let aiConfirmation = ''
      await workspace.getByRole('button', { name: '执行当前内容' }).click()
      const aiDialog=page.getByRole('dialog',{name:'确认 PRODUCE'});await aiDialog.waitFor();aiConfirmation=await aiDialog.innerText();await aiDialog.getByRole('button',{name:'取消',exact:true}).click()
      assert.match(aiConfirmation, /orders/)
      assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 3)
      for (const tab of ['AI 查询', '经验库']) { await workspace.getByRole('tab', { name: tab, exact: true }).click(); await names() }
      await workspace.getByRole('tab', { name: '总览', exact: true }).click()
      await choose('选择 billing')
      await workspace.getByRole('button', { name: 'Topic 汇总', exact: true }).click()
      // 刷新作用域：重读当前详情并保留页签，不残留上一次的子级数据。
      await page.getByRole('button', { name: '刷新作用域', exact: true }).click()
      await workspace.getByRole('button', { name: 'Topic 汇总', exact: true }).waitFor()
      assert.equal(await page.getByText('STALE_OLD_TOPIC').count(), 0)
      for (const tab of ['查询', 'AI 查询', '经验库']) {
        await workspace.getByRole('tab', { name: tab, exact: true }).click()
        await fillEditor('GROUP '); await editor().press('End'); await editor().press('Control+Shift+Space')
        await page.locator('.cm-tooltip-autocomplete').getByText('billing', { exact: true }).click()
        assert.equal(await editor().innerText(), 'GROUP "billing"')
        assert.equal(await page.evaluate(() => window.kafkaFixture.state.runs), 3)
      }
      await workspace.getByRole('tab', { name: '查询', exact: true }).click()
      const draftBeforeJump = await editor().innerText()
      await workspace.getByRole('tab', { name: '总览', exact: true }).click()
      await choose('选择 orders')
      await workspace.getByText('有积压', { exact: true }).first().waitFor()
      await workspace.getByRole('button', { name: '查看消费组 billing 的消费明细', exact: true }).first().click()
      await workspace.getByRole('cell', { name: '/10.10.1.11', exact: true }).first().waitFor()
      assert.equal(await workspace.getByRole('button', { name: '返回来源 Topic', exact: true }).count(), 0, 'same-page drilldown must not switch catalog roots')
      await workspace.locator('.db-kafka-drilldown').waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'consumption table must scroll within its own frame')
      // 截图前把指针移开，避免残留的 title 悬浮提示遮挡钻取标题。
      await page.mouse.move(1, 1); await page.waitForTimeout(120)
      await page.screenshot({path:resolve(outdir, `consumption-${width}-${colorScheme}.png`)})
      // 次级入口仍保留完整消费组，并验证返回后消费概览上下文未丢。
      await workspace.getByRole('row').filter({ hasText: 'billing' }).first().dblclick()
      await workspace.getByRole('button', { name: '返回来源 Topic', exact: true }).click()
      assert.equal(await workspace.getByRole('button', { name: '消费概览', exact: true }).getAttribute('aria-pressed'), 'true')
      // 零 Lag：直接展示无排队，IP 与分区仍可查看，且不再默认只看积压。
      await page.evaluate(()=>window.kafkaFixture.setLag('clear'))
      await workspace.getByTitle('刷新消费概览').click()
      // 零积压行会被默认筛选隐藏；取消「有积压」后仍能打开钻取。
      await workspace.getByRole('checkbox', { name: '有积压', exact: true }).uncheck()
      await workspace.locator('.db-kafka-lag-zero:visible').first().waitFor()
      await workspace.getByRole('button', { name: '查看消费组 billing 的消费明细', exact: true }).first().click()
      await workspace.locator('.db-kafka-drilldown').waitFor()
      await page.evaluate(()=>window.kafkaFixture.setLag('queued'))
      await workspace.getByRole('tab', { name: '查询', exact: true }).click()
      assert.equal(await editor().innerText(), draftBeforeJump)
      await page.getByRole('button', { name: '模拟重连', exact: true }).click()
      await workspace.getByRole('tab', { name: '查询', exact: true }).click()
      await fillEditor('DESCRIBE "ord'); await editor().press('End'); await editor().press('Control+Shift+Space')
      await page.waitForTimeout(150)
      assert.equal(await page.locator('.cm-tooltip-autocomplete').count(), 0)
      await page.screenshot({ path: resolve(outdir, `${width}-${colorScheme}.png`) })
      checks.push({ width, colorScheme, cachedNames: true, groupNamesInThreeEditors: true, keyboard: true, composition: true, acceptDoesNotRun: true, json: true, export: true, nextPageDraft: true, publishDraftAndReceipt: true, objectSelection: true, reconnect: true, associationJumpAndReturn:true, partitionHost:true, draftPreserved:true })
    } catch (error) {
      await page.screenshot({ path: resolve(outdir, 'failure.png') })
      await writeFile(resolve(outdir, 'failure.json'), JSON.stringify({ width, colorScheme, message: error.message, text: await page.locator('body').innerText(), fixture: await page.evaluate(() => window.kafkaFixture?.state), html: await page.locator('.db-workbench').innerHTML().catch(() => ''), errors }, null, 2))
      throw error
    } finally { await page.close() }
  }
  const repairPage = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  repairPage.setDefaultTimeout(8000)
  repairPage.on('pageerror', error => errors.push(error.message))
  try {
    await repairPage.goto(`http://127.0.0.1:${server.address().port}/`)
    const workspace = repairPage.getByLabel('Kafka 工作区', { exact: true })
    await workspace.waitFor()
    const editor = workspace.getByLabel('Kafka 命令')
    const choose = name => repairPage.getByRole('button', { name, exact: true }).click()
    await workspace.getByRole('button', { name: '创建 Topic', exact: true }).first().click()
    await repairPage.getByLabel('名称', { exact: true }).fill('dsh-test-ui')
    await repairPage.getByRole('button', { name: '填入创建草稿' }).click()
    await workspace.getByRole('tab', { name: '查询', exact: true }).click()
    assert.match(await editor.innerText(), /^CREATE_TOPIC /)
    await workspace.getByRole('tab', { name: '总览', exact: true }).click()
    await choose('选择 orders')
    await workspace.locator('.db-kafka-tools > summary').click()
    await workspace.getByLabel('Kafka 操作类型').selectOption('produce')
    await workspace.getByLabel('Value 格式').selectOption('base64')
    await workspace.getByLabel('Value', { exact: true }).fill('AAE=')
    await workspace.getByRole('button', { name: '填入发布草稿' }).click()
    await workspace.getByRole('tab', { name: '查询', exact: true }).click()
    assert.match(await editor.innerText(), /"base64":"AAE="/)
    await workspace.getByRole('tab', { name: '总览', exact: true }).click()
    await choose('选择 orders')
    if (!await workspace.locator('.db-kafka-tools').evaluate(el=>el.open)) await workspace.locator('.db-kafka-tools > summary').click()
    await workspace.getByLabel('Kafka 操作类型').selectOption('batch')
    await workspace.getByRole('button', { name: '填入批量草稿' }).click()
    await workspace.getByRole('tab', { name: '查询', exact: true }).click()
    assert.match(await editor.innerText(), /^PRODUCE_BATCH /)
    let confirmation = ''
    await editor.press('ControlOrMeta+Enter')
    const batchDialog=repairPage.getByRole('dialog',{name:'确认 PRODUCE_BATCH'});await batchDialog.waitFor();confirmation=await batchDialog.innerText();await batchDialog.getByRole('button',{name:'执行 PRODUCE_BATCH',exact:true}).click()
    await workspace.getByText('第 1 条 · 分区 0', { exact: false }).waitFor()
    assert.match(confirmation, /orders/)
    await workspace.getByRole('button', { name: '回读' }).click()
    assert.equal(await editor.innerText(), 'PEEK "orders" PARTITION 0 FROM OFFSET 43 LIMIT 1')
    await workspace.getByRole('tab',{name:'总览',exact:true}).click()
    await choose('选择 billing')
    await workspace.getByRole('button',{name:'Topic 汇总',exact:true}).click()
    await workspace.getByRole('heading',{name:'Topic 消费汇总',exact:true}).waitFor()
    const retainedMetrics=workspace.locator('.db-resource-metrics:visible')
    const retainedText=await retainedMetrics.innerText(),readCount=await repairPage.evaluate(()=>window.kafkaFixture.state.calls.length)
    await repairPage.evaluate(()=>window.kafkaFixture.setLive(false));await repairPage.waitForTimeout(80)
    assert.equal(await retainedMetrics.innerText(),retainedText)
    await repairPage.evaluate(()=>window.kafkaFixture.setLive(true));await repairPage.waitForTimeout(80)
    assert.equal(await retainedMetrics.innerText(),retainedText)
    assert.equal(await repairPage.evaluate(()=>window.kafkaFixture.state.calls.length),readCount+1,'same-generation reentry refreshes metadata while retaining its visible snapshot')
    checks.push({groupSummaryRecoveryRetention:true,noMetadataReplay:true})
    checks.push({ repairForms: true, binaryDraft: true, batchConfirmation: true, batchReceiptPeek: true })
  } finally { await repairPage.close() }
  assert.deepEqual(errors, [])
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify({ status: 'PASS', checks, pageErrors: errors }, null, 2))
  console.log(JSON.stringify({ status: 'PASS', cases: checks.length, report: 'artifacts/kafka-readonly-ui/report.json' }))
  }
} finally { await browser.close(); await new Promise(done => server.close(done)) }
