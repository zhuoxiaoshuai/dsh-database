import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// Nacos 工作区 UI 验收：左树只留命名空间 + 右侧配置/服务发现双页签；服务发现实例数列与上下线一次生效、不跳动；
// 历史行内与当前比对、当前配置缺失提示；操作区无新增配置（服务发现）/无三点菜单/无操作记录页签。
const out = resolve('artifacts/ui/nacos')
await mkdir(out, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {WorkbenchFixture} from './test/fixtures/workbench-fixture.tsx';
  import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
  import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';
  import './src/client/style.css';
  const calls=[],data={content:'password: keep-secret\\nport: 80\\n',md5:'m1',type:'yaml'};
  let configRows=[{dataId:'app.yaml',group:'G'}];
  let serviceRows=[{name:'app',groupName:'G',ipCount:2,healthyInstanceCount:1}];
  let missingConfig=false,lagReads=3,instanceLag=0,pendingInstance=null,previewDelay=0,previewCount=0;
  const instanceList=[{ip:'127.0.0.1',port:8080,clusterName:'ALT',healthy:true,enabled:true,weight:1,metadata:{}}];
  const connection={id:'nacos',generation:'g1',name:'nacos',dialect:'nacos',environment:'sit',database:'',live:true,health:'ready'};
  const bridge={tables:()=>[],execute:async()=>({}),executeText:async()=>({result:{type:'string',value:'PONG'}}),
    explorer:async()=>({nodes:[],complete:true}),redis:async()=>({result:{type:'string',value:'OK'}}),executions:async()=>({revision:0,items:[],events:[]}),
    sourceRequest:async(c,action,input)=>{
      calls.push({connection:c.id,generation:c.generation,...input});
      switch(input.operation){
        case 'nacos-namespaces':return {items:[{namespace:'',namespaceShowName:'public'},{namespace:'other',namespaceShowName:'Other'}]};
        case 'nacos-configs':return {items:configRows,total:configRows.length};
        case 'nacos-config':if(missingConfig)throw Error('配置不存在或缺少完整版本信息。');return {...data};
        case 'nacos-preview':{
          previewCount++;
          const content=input.content;
          if(previewDelay>0)await new Promise(resolve=>setTimeout(resolve,previewDelay));
          return {kind:input.kind,before:data.content,after:content,previewToken:'fixture-'+previewCount,concurrencyProtection:input.kind==='update'?'cas':'best-effort',warning:'仅在执行前核对目标和版本；新增、删除不具备原子条件保护，检查后其他客户端仍可能修改配置。'};
        }
        case 'nacos-write':data.content=input.content;data.md5='m2';return {saved:true,executionStatus:'succeeded'};
        case 'nacos-history':return input.historyId?{content:'port: 79',type:'yaml'}:{items:[{id:'1',md5:'old',lastModifiedTime:'2026'}],total:1};
        case 'nacos-listeners':return {listeners:{collectStatus:200,lisentersGroupkeyStatus:{'127.0.0.1':'md5'}}};
        case 'nacos-services':return {items:serviceRows,total:serviceRows.length};
        case 'nacos-service':return {clusters:[{name:'ALT'}]};
        case 'nacos-instances':
          if(pendingInstance){if(instanceLag>0){instanceLag--;if(instanceLag===0){Object.assign(instanceList[0],pendingInstance);pendingInstance=null}}else{Object.assign(instanceList[0],pendingInstance);pendingInstance=null}}
          return {list:instanceList.map(x=>({...x})),count:instanceList.length};
        case 'nacos-instance-write':pendingInstance={enabled:input.enabled};instanceLag=lagReads;return {serviceName:input.serviceName,group:input.group,clusterName:input.clusterName,ip:input.ip,port:input.port,enabled:input.enabled,executionStatus:'succeeded'};
        default:throw Error('unexpected '+input.operation);
      }
    }};
  function App(){const theme=useWorkbenchTheme();return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={{...theme.style,height:'100%'}}><WorkbenchFixture connection={connection} bridge={bridge} label="Nacos 工作区"/></div>}
  window.fixture={calls,data,setTheme:mode=>setWorkbenchTheme({paletteId:'mist-green',mode}),setConfigRows:rows=>{configRows=rows},setServiceRows:rows=>{serviceRows=rows},setMissingConfig:value=>{missingConfig=value},setInstanceLag:value=>{lagReads=value},setPreviewDelay:value=>{previewDelay=value}};
  createRoot(document.getElementById('app')).render(<App/>);
` }, bundle: true, format: 'esm', outfile: resolve(out, 'fixture.js') })

const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'
await writeFile(resolve(out, 'index.html'), html)
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname
  const file = path === '/fixture.js' ? 'fixture.js' : path === '/fixture.css' ? 'fixture.css' : 'index.html'
  res.setHeader('content-type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  res.end(await readFile(resolve(out, file)))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 850 } })
const errors = [], checks = []
page.on('pageerror', error => errors.push(error.message))

try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const main = page.locator('[aria-label="Nacos 工作区"]')
  const expand = main.getByRole('button', { name: '展开 nacos', exact: true })
  if (await expand.count()) await expand.click()
  const tree = main.locator('.db-nacos-tree')
  await tree.waitFor()
  const namespaceButton = name => tree.getByRole('button', { name, exact: true })
  await namespaceButton('public').waitFor()
  await namespaceButton('Other').waitFor()
  // 左树只标识命名空间：没有「配置管理/服务发现」子节点，也没有旧树节点。
  assert.equal(await tree.getByText('配置管理', { exact: true }).count(), 0)
  assert.equal(await tree.getByText('服务发现', { exact: true }).count(), 0)
  assert.equal(await main.locator('.db-schema-node').count(), 0)
  checks.push('left tree lists namespaces only')

  // 默认打开配置管理页签：有 Data ID/Group/操作 列与新增配置。
  const configTab = main.getByRole('tab', { name: '配置管理', exact: true })
  const namingTab = main.getByRole('tab', { name: '服务发现', exact: true })
  await configTab.waitFor()
  assert.equal(await configTab.getAttribute('aria-selected'), 'true')
  await main.getByRole('columnheader', { name: 'Data ID', exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: '新增配置', exact: true }).count(), 1)
  assert.equal(await main.getByRole('button', { name: '操作记录', exact: true }).count(), 0)
  assert.equal(await main.getByRole('tab', { name: '操作记录', exact: true }).count(), 0)
  await main.getByRole('cell', { name: 'app.yaml', exact: true }).waitFor()
  checks.push('config feature has config list and create action, no activity tab')

  // 切命名空间 Other：标题随命名空间变化，页签保持。
  await namespaceButton('Other').click()
  const otherHeading = main.getByRole('heading', { name: 'Other', exact: true, level: 3 })
  await otherHeading.waitFor()
  assert.equal(await otherHeading.locator('xpath=ancestor::header[contains(@class,"db-resource-heading")]').locator('.db-resource-summary').count(), 0)
  assert.equal(await main.getByRole('combobox', { name: 'Namespace', exact: true }).count(), 0)
  assert.equal(await main.getByRole('combobox', { name: '功能', exact: true }).count(), 0)

  // 服务发现页签：列为 服务名/Group/实例数/健康实例/操作；无新增配置、无三点菜单、无操作记录。
  await namingTab.click()
  await main.getByRole('columnheader', { name: '实例数', exact: true }).waitFor()
  assert.deepEqual(await main.locator('.db-nacos-overview .db-grid thead th').allTextContents(), ['服务名', 'Group', '实例数', '健康实例', '操作'])
  assert.equal(await main.getByRole('button', { name: '新增配置', exact: true }).count(), 0)
  assert.equal(await main.getByRole('button', { name: '操作记录', exact: true }).count(), 0)
  assert.equal(await main.getByRole('button', { name: '更多操作', exact: true }).count(), 0)
  assert.equal(await main.locator('.db-nacos-overview .db-resource-heading .db-icon-button').count(), 0)
  await main.getByRole('cell', { name: 'app', exact: true }).waitFor()
  const serviceRow = main.locator('.db-nacos-overview .db-grid tbody tr').filter({ hasText: 'app' }).first()
  assert.deepEqual((await serviceRow.locator('td').allTextContents()).slice(0, 4), ['app', 'G', '2', '1'])
  // 缺失实例数字段时显示 —，不显示 undefined/0。
  await page.evaluate(() => window.fixture.setServiceRows([{ name: 'app', groupName: 'G' }]))
  await main.getByRole('button', { name: '搜索', exact: true }).click()
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.db-nacos-overview .db-grid tbody tr')].find(tr => tr.textContent.includes('app'))
    return row && [...row.querySelectorAll('td')].slice(2, 4).every(td => td.textContent.trim() === '—')
  })
  await page.evaluate(() => window.fixture.setServiceRows([{ name: 'app', groupName: 'G', ipCount: 2, healthyInstanceCount: 1 }]))
  await main.getByRole('textbox', { name: '资源名称', exact: true }).press('Enter')
  await main.getByRole('cell', { name: 'app', exact: true }).waitFor()
  checks.push('naming feature columns + missing counts fallback + no create/overflow/activity')

  // 切换命名空间保留当前功能页签。
  await namespaceButton('public').click()
  await main.getByRole('heading', { name: 'public', exact: true, level: 3 }).waitFor()
  assert.equal(await namingTab.getAttribute('aria-selected'), 'true')
  await namespaceButton('Other').click()
  await main.getByRole('heading', { name: 'Other', exact: true, level: 3 }).waitFor()
  await configTab.click()
  await main.getByRole('columnheader', { name: 'Data ID', exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: '新增配置', exact: true }).count(), 1)
  checks.push('namespace switch preserves feature tab')

  // 历史记录：列表行内直接「与当前比对」；详情按钮二态切换；当前配置缺失时就地提示且历史内容仍可读。
  await main.getByRole('button', { name: '历史', exact: true }).click()
  await main.getByRole('button', { name: '与当前比对', exact: true }).click()
  await main.locator('.db-nacos-diff').waitFor()
  const compareToggle = main.getByRole('button', { name: '查看内容', exact: true })
  assert.equal(await compareToggle.getAttribute('aria-pressed'), 'true')
  await compareToggle.click()
  const compareButton = main.getByRole('button', { name: '与当前配置比对', exact: true })
  assert.equal(await compareButton.getAttribute('aria-pressed'), 'false')
  assert.match(await main.locator('.db-nacos-config-resource .db-nacos-editor .cm-content:visible').innerText(), /port: 79/)
  await page.evaluate(() => window.fixture.setMissingConfig(true))
  await compareButton.click()
  await main.getByText('当前配置不存在或缺少完整版本信息，无法与当前比对。历史版本内容仍可查看。', { exact: true }).waitFor()
  assert.match(await main.locator('.db-nacos-config-resource .db-nacos-editor .cm-content:visible').innerText(), /port: 79/)
  await page.evaluate(() => window.fixture.setMissingConfig(false))
  await main.getByRole('button', { name: '查看内容', exact: true }).click()
  await main.getByRole('button', { name: '与当前配置比对', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.db-nacos-diff'))
  assert.equal(await main.getByRole('button', { name: '查看内容', exact: true }).getAttribute('aria-pressed'), 'true')
  checks.push('history row compare, two-state toggle, missing current config note')

  // 服务详情：概览统计 + 集群分段 + 实例表；上下线无确认弹窗，点击即写一次；服务端列表延迟翻转时先改行再静默对账，行不消失不跳动。
  await main.getByRole('tab', { name: '对象', exact: true }).click()
  await main.getByRole('tab', { name: '服务发现', exact: true }).click()
  await main.getByRole('cell', { name: 'app', exact: true }).waitFor()
  await main.getByRole('button', { name: '详情', exact: true }).click()
  const pane = main.locator('.db-tab-slot:not([hidden])')
  const serviceHeading = pane.locator('.db-resource-heading').first()
  await serviceHeading.waitFor()
  assert.equal(await pane.locator('.db-resource-metadata').count(), 0)
  const serviceSummary = await serviceHeading.locator('.db-resource-summary').innerText()
  assert.match(serviceSummary, /Namespace/)
  assert.match(serviceSummary, /Group\s+G/)
  assert.ok(!serviceSummary.includes('服务详情'), 'detail heading no decorative view label')
  const stats = pane.locator('.db-nacos-instance-stats')
  await stats.waitFor()
  const statTexts = await stats.locator('.db-nacos-stat').allInnerTexts()
  assert.equal(statTexts.length, 3)
  assert.match(statTexts[0], /服务实例[\s\S]*1\s*个/)
  assert.match(statTexts[1], /健康实例[\s\S]*100%[\s\S]*1 \/ 1/)
  assert.match(statTexts[2], /已停用[\s\S]*0\s*个/)
  const clusterButton = pane.getByRole('group', { name: '集群', exact: true }).getByRole('button', { name: 'ALT', exact: true })
  assert.equal(await clusterButton.getAttribute('aria-pressed'), 'true')
  assert.equal(await pane.locator('.db-nacos-instance-tools .db-icon-button').count(), 1)
  assert.deepEqual(await pane.locator('.db-nacos-instance-table thead th').allTextContents(), ['实例地址', '集群', '健康', '启用', '权重', '元数据', '操作'])
  const instanceRow = pane.locator('.db-nacos-instance-table tbody tr').filter({ hasText: '127.0.0.1' })
  await instanceRow.getByText('已启用', { exact: true }).waitFor()
  const instanceText = await instanceRow.innerText()
  assert.match(instanceText, /127\.0\.0\.1:8080/)
  assert.match(instanceText, /ALT/)
  assert.match(instanceText, /健康/)
  assert.match(instanceText, /—/, 'empty metadata renders as dash')
  const offButton = instanceRow.getByRole('button', { name: '下线', exact: true })
  const offBox = await offButton.boundingBox()
  assert.ok(offBox && offBox.height >= 31.5 && offBox.width >= 84, 'offline action must be large and prominent')
  const offStyle = await offButton.evaluate(el => { const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight) } })
  assert.ok(offStyle.size >= 13 && offStyle.weight >= 600, 'offline button typography is prominent')
  checks.push('service detail overview, cluster segment, merged address/health/disabled/meta cells, large toggle button')

  const readsBefore = await page.evaluate(() => window.fixture.calls.filter(c => c.operation === 'nacos-instances').length)
  const boxBefore = await instanceRow.boundingBox()
  await offButton.click()
  assert.equal(await page.getByRole('dialog', { name: '下线实例' }).count(), 0, 'offline must not open confirm dialog')
  await page.waitForFunction(() => window.fixture.calls.filter(c => c.operation === 'nacos-instance-write').length === 1)
  await instanceRow.getByRole('button', { name: '处理中', exact: true }).waitFor()
  await instanceRow.getByText('已停用', { exact: true }).waitFor()
  assert.match(await stats.locator('.db-nacos-stat').nth(2).innerText(), /已停用[\s\S]*1\s*个/)
  assert.equal(await pane.getByText('正在读取…', { exact: true }).count(), 0)
  const boxAfter = await instanceRow.boundingBox()
  assert.ok(boxBefore && boxAfter && Math.abs(boxAfter.y - boxBefore.y) <= 0.5, 'instance row must not jump while reconciling')
  await instanceRow.getByRole('button', { name: '上线', exact: true }).waitFor({ timeout: 6000 })
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.operation === 'nacos-instance-write').length), 1)
  assert.ok((await page.evaluate(() => window.fixture.calls.filter(c => c.operation === 'nacos-instances').length)) >= readsBefore + 3, 'reconcile polls silently until server reflects change')
  assert.equal(await instanceRow.getByText('已停用', { exact: true }).count(), 1)
  assert.equal(await pane.getByText(/服务端实例列表尚未反映本次变更/).count(), 0)
  checks.push('instance offline writes immediately without dialog, applies locally, reconciles without jumping')

  // 对账超时：保留本地状态并提示，不自动重发写请求。
  await page.evaluate(() => window.fixture.setInstanceLag(999))
  await instanceRow.getByRole('button', { name: '上线', exact: true }).click()
  assert.equal(await page.getByRole('dialog', { name: '上线实例' }).count(), 0, 'online must not open confirm dialog')
  await instanceRow.getByText('已启用', { exact: true }).waitFor()
  await pane.getByText('服务端实例列表尚未反映本次变更，请稍后刷新核对。', { exact: true }).waitFor({ timeout: 9000 })
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.operation === 'nacos-instance-write').length), 2)
  assert.equal(await instanceRow.getByText('已启用', { exact: true }).count(), 1)
  await instanceRow.getByRole('button', { name: '下线', exact: true }).waitFor();
  checks.push('reconcile timeout keeps local state and shows note without resending')

  // 配置编辑页：标题与命名空间/Group 合并单行、删除装饰小字；格式工具栏+编辑器收成一张卡片。
  await main.getByRole('tab', { name: '对象', exact: true }).click()
  await main.getByRole('tab', { name: '配置管理', exact: true }).click()
  await main.getByRole('cell', { name: 'app.yaml', exact: true }).waitFor()
  await main.getByRole('button', { name: '编辑', exact: true }).first().click()
  const configPane = main.locator('.db-tab-slot:not([hidden])')
  const configHeading = configPane.locator('.db-resource-heading').first()
  await configHeading.waitFor()
  assert.equal(await configPane.locator('.db-resource-metadata').count(), 0)
  const titleSummary = configHeading.locator('.db-resource-title .db-resource-summary')
  const summaryText = await titleSummary.innerText()
  assert.match(summaryText, /已同步|未保存/)
  assert.match(summaryText, /Namespace/)
  assert.match(summaryText, /Group\s+G/)
  assert.ok(!summaryText.includes('命名空间'), 'decorative namespace summary removed')
  assert.equal(await titleSummary.locator('.db-nacos-inline-meta').count(), 1)
  const titleBox = await configHeading.locator('h3').boundingBox(), summaryBox = await titleSummary.boundingBox()
  assert.ok(titleBox && summaryBox && summaryBox.y < titleBox.y + titleBox.height && Math.abs((summaryBox.y + summaryBox.height / 2) - (titleBox.y + titleBox.height / 2)) < 10, 'status and meta stay on the title row')
  assert.equal(await configPane.locator('.db-resource-filters').count(), 1)
  const editorCard = configPane.locator('.db-nacos-editor-card')
  assert.equal(await editorCard.count(), 1)
  assert.equal(await editorCard.locator(':scope > .db-resource-filters').count(), 1)
  assert.equal(await editorCard.locator(':scope > .db-nacos-editor').count(), 1)
  const headingBox = await configHeading.boundingBox(), cardBox = await editorCard.boundingBox()
  assert.ok(headingBox && cardBox && cardBox.y >= headingBox.y + headingBox.height - 1 && cardBox.y - (headingBox.y + headingBox.height) < 24)
  checks.push('config header single line with inline meta, no decorative small text, toolbar+editor card')

  // 预览比对弹窗：右侧可直接编辑并防抖重新核对；左列点击只选中、中间按钮确认覆盖；取消保留草稿；确认发布最新内容。
  const outer = editorCard.locator('.db-nacos-editor')
  await outer.locator('.cm-line').filter({ hasText: 'port: 80' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('80')
  await outer.locator('.cm-line').filter({ hasText: 'port: 8080' }).waitFor()
  await configPane.getByRole('button', { name: '预览发布', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '确认配置变更' })
  await dialog.waitFor()
  const confirmEnabled = () => page.waitForFunction(() => {
    const target = [...document.querySelectorAll('[role=dialog]')].find(el => el.textContent.includes('确认配置变更'))
    const button = target && [...target.querySelectorAll('button')].find(el => el.textContent === '确认发布')
    return !!button && !button.disabled
  })
  await confirmEnabled()
  assert.equal(await dialog.locator('.db-diff-a .cm-content').getAttribute('contenteditable'), 'false')
  assert.equal(await dialog.locator('.db-diff-b .cm-content').getAttribute('contenteditable'), 'true')
  await page.evaluate(() => window.fixture.setPreviewDelay(300))
  const previewBefore = await page.evaluate(() => window.fixture.calls.filter(c => c.operation === 'nacos-preview').length)
  const dialogConfirm = dialog.getByRole('button', { name: '确认发布', exact: true })
  await dialog.locator('.db-diff-b .cm-line').filter({ hasText: 'port: 8080' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('90')
  await dialog.getByText('正在核对修改后的内容…', { exact: true }).waitFor()
  assert.equal(await dialogConfirm.isDisabled(), true, 'confirm disabled while rechecking edited preview')
  await confirmEnabled()
  const latestPreview = () => page.evaluate(() => {
    const list = window.fixture.calls.filter(c => c.operation === 'nacos-preview')
    return { count: list.length, content: list[list.length - 1]?.content }
  })
  const editedPreview = await latestPreview()
  assert.ok(editedPreview.count > previewBefore)
  assert.equal(editedPreview.content, 'password: keep-secret\nport: 8090\n')
  // 改成非法 YAML：本地格式检查立即拦截并禁用确认，不发出远端预览；撤销后恢复重新核对。
  const callsBeforeInvalid = (await latestPreview()).count
  await dialog.locator('.db-diff-b .cm-line').filter({ hasText: 'port: 8090' }).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.type('port: [')
  await dialog.getByText('草稿格式检查；尚未核对远端版本。', { exact: true }).waitFor()
  assert.equal(await dialogConfirm.isDisabled(), true, 'confirm disabled for invalid preview edit')
  assert.ok(await dialog.locator('.db-config-issues').isVisible())
  assert.equal((await latestPreview()).count, callsBeforeInvalid, 'invalid draft does not request remote preview')
  await page.keyboard.press('Control+z')
  await page.waitForFunction((countBefore) => {
    const list = window.fixture.calls.filter(c => c.operation === 'nacos-preview')
    return list.length > countBefore && list[list.length - 1].content === 'password: keep-secret\nport: 8090\n'
  }, callsBeforeInvalid)
  await confirmEnabled()
  // 点击左列对应变更块只选中，不直接改写右列；点击两列中间的覆盖按钮才把该块恢复成 port: 80。
  const callsBeforeOverwrite = (await latestPreview()).count
  await dialog.locator('.db-diff-a .cm-line').filter({ hasText: 'port: 80' }).click()
  await dialog.locator('.db-diff-b .cm-line').filter({ hasText: 'port: 8090' }).waitFor()
  await page.waitForTimeout(400)
  assert.equal((await latestPreview()).count, callsBeforeOverwrite, 'left click only selects the block')
  const overwrite = dialog.getByRole('button', { name: '用左侧覆盖右侧', exact: true })
  await overwrite.waitFor({ state: 'visible' })
  await overwrite.click()
  await page.waitForFunction((countBefore) => {
    const list = window.fixture.calls.filter(c => c.operation === 'nacos-preview')
    return list.length > countBefore && list[list.length - 1].content === 'password: keep-secret\nport: 80\n'
  }, callsBeforeOverwrite)
  await confirmEnabled()
  assert.equal(await dialog.getByText('无内容变更', { exact: true }).count(), 1)
  // 再改一次后取消：草稿保留在编辑页，不丢失。
  await dialog.locator('.db-diff-b .cm-line').filter({ hasText: 'port: 80' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('90')
  await page.waitForFunction(() => {
    const list = window.fixture.calls.filter(c => c.operation === 'nacos-preview')
    return list.length >= 4 && list[list.length - 1].content === 'password: keep-secret\nport: 8090\n'
  })
  await confirmEnabled()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await outer.locator('.cm-line').filter({ hasText: 'port: 8090' }).waitFor()
  await configPane.getByText('未保存', { exact: true }).waitFor()
  // 重新预览并确认发布：提交右列最新修改后的内容，发布后回到已同步。
  await page.evaluate(() => window.fixture.setPreviewDelay(0))
  await configPane.getByRole('button', { name: '预览发布', exact: true }).click()
  const dialog2 = page.getByRole('dialog', { name: '确认配置变更' })
  await dialog2.waitFor()
  await confirmEnabled()
  await dialog2.getByRole('button', { name: '确认发布', exact: true }).click()
  await dialog2.waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.fixture.data.content === 'password: keep-secret\nport: 8090\n')
  const writeCall = await page.evaluate(() => {
    const list = window.fixture.calls.filter(c => c.operation === 'nacos-write')
    return list[list.length - 1]?.content
  })
  assert.equal(writeCall, 'password: keep-secret\nport: 8090\n')
  await configPane.getByText('已同步', { exact: true }).waitFor()
  checks.push('preview diff edits right column with debounce recheck, blocks invalid edits, middle button restores block, cancel keeps draft, publish uses latest content')

  assert.deepEqual(errors, [])
  console.log('Nacos UI acceptance passed:\n- ' + checks.join('\n- '))
} finally {
  await browser.close()
  server.close()
}