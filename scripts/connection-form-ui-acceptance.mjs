import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

/**
 * 连接表单规范验收（docs/connection-form-spec.md）。
 * 守的是可证伪的几何与存在性：单卡、字段成对、开关同排、高级设置收起、测试结果紧跟按钮。
 * 任何一条回退都会在这里失败，避免「再把说明写回正文、再让复选框各占一行」。
 */
const out = resolve('artifacts/ui/connection-form/after')
await mkdir(out, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    loader: 'tsx',
    contents: `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {ConnectionForm} from './src/client/workspace/connection/connection-form.tsx';
import {ImportSourceDialog} from './src/client/workspace/connection/import-source-dialog.tsx';
import {clientModules} from './src/client/data-sources/registry.ts';
import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';
import './src/client/style.css';
const versions={mysql:'8.0.36-0ubuntu0.22.04.1',oracle:'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production','oceanbase-oracle':'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production','oceanbase-mysql':'5.7.25-OceanBase_CE-v4.2.1.4',postgresql:'PostgreSQL 16.2 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.2.0, 64-bit',sqlserver:'Microsoft SQL Server 2022 (RTM-CU12) (KB5033663) - 16.0.4085.2 (X64)\\n\\tDec  4 2023 14:19:16\\n\\tCopyright (C) 2020 Microsoft Corporation\\n\\tStandard Edition (64-bit) on Linux',sqlite:'3.45.1',redis:'Redis 7.2.4',kafka:'Kafka',nacos:'2.4.3 API'};
const bridge={testConnection:async body=>{window.fixture.lastBody=body;if(body.host==='db-fail'){throw new Error("Access denied " + "x".repeat(150) + " for user 'app_ro'@'10.20.3.18'")}return {version:versions[body.dialect]??'1.0.0',elapsedMs:12}},startConnection:async()=>({kind:'starting',telemetry:[]}),connect:async()=>({id:'x'}),catalog:async()=>({items:[]}),browse:async()=>({columns:[],rows:[]}),pickSqliteFile:async({mode})=>({path:mode==='new'?'D:\\\\data\\\\created.db':'D:\\\\data\\\\picked.db'})};
const scanCalls={navicat:0,dbeaver:0};
const navicatScanResult={platform:'win32',supported:true,items:[{name:'dev-order-mysql',dialect:'mysql',host:'10.20.1.12',port:3306,username:'order_r',database:'order_r',status:'new',detail:''}],queries:[{name:'慢查询排行',connectionName:'dev-order-mysql',dialect:'mysql',schema:'order_r',sql:'SELECT * FROM orders',status:'new',detail:''}],groups:[],skipped:[],querySkipped:[],removed:[],message:'找到 1 条连接、1 条查询。'};
const dbeaverScanResult={platform:'win32',supported:true,items:[{name:'app-pg',dialect:'postgresql',host:'10.20.2.5',port:5432,username:'app',database:'app',status:'new',detail:''}],queries:[],groups:[],skipped:[],querySkipped:[],removed:[],message:'找到 1 条连接。'};
const nacosCandidate={candidateId:'cfg-orders',source:'nacos',dialect:'mysql',typeLabel:'MySQL',name:'orders',fields:{name:'orders',dialect:'mysql',host:'10.0.0.8',port:3306,database:'shop',username:'app'},evidence:{source:'nacos',sourceLabel:'application-demo.yml',namespaceId:'demo-ns',group:'DEFAULT_GROUP',dataId:'application-demo.yml',keyPath:'spring.datasource.url'},issues:[]};
const importBridge={...bridge,navicatScan:async()=>{scanCalls.navicat+=1;return navicatScanResult},dbeaverScan:async()=>{scanCalls.dbeaver+=1;return dbeaverScanResult},
  listWorkspace:async()=>({connections:[{id:'nacos-1',name:'prod-nacos-01',dialect:'nacos',database:'demo-ns',environment:'sit',live:true}],folders:[]}),
  importPreview:async items=>items.map((item,index)=>({index,status:item.name==='used'?'existing':'importable',...(item.name==='used'?{message:'已存在相同连接。'}:{})})),
  importConnections:async items=>{window.fixture.lastImport=items;return {created:items.map(item=>({id:'cfg-'+item.name,name:item.name,dialect:item.dialect,environment:item.environment,live:false})),skipped:[]}},
  sourceRequest:async (connection, action, input)=>{
    if(input.operation==='nacos-namespaces')return {items:[{namespace:'',namespaceShowName:'public'},{namespace:'demo-ns',namespaceShowName:'demo-ns'}]};
    if(input.operation==='nacos-configs')return {items:[{group:'DEFAULT_GROUP',dataId:'application-demo.yml',type:'yaml'},{group:'DEFAULT_GROUP',dataId:'reports.yml',type:'yaml'},{group:'ORDER_GROUP',dataId:'order.properties',type:'properties'}],total:3,pageNo:1};
    if(input.operation==='nacos-config-preview'){window.fixture.lastPreview=input;return {candidates:[{...nacosCandidate,evidence:{...nacosCandidate.evidence,namespaceId:input.namespaceId}}],scanned:1,truncated:false,skipped:{count:0,reasons:{}},documentIssues:[]}};
    if(input.operation==='nacos-datasource-discovery'){window.fixture.lastDiscovery=input;return {sources:[{id:'s1',engine:'mysql',host:'10.0.0.8',port:3306,database:'shop',username:'app',password:'from-config',oracleMode:'service',evidence:{dataId:'application-demo.yml',key:'spring.datasource.url'}}],skipped:{count:0,reasons:{}},truncated:false,scanned:1}};
    throw new Error('unexpected '+input.operation);
  }};
const editingConnection={id:'edit-1',name:'订单库',dialect:'sqlserver',environment:'sit',live:false,health:'idle',hasPassword:true,hasCa:false,settings:{dialect:'sqlserver',host:'10.0.0.8',port:1433,database:'app',username:'sa',encrypt:true,trustServerCertificate:true}};
function App(){
  const theme=useWorkbenchTheme();const [form,setForm]=useState(false);const [editing,setEditing]=useState(null);const [prefill,setPrefill]=useState(null);const [epoch,setEpoch]=useState(0);const [width,setWidth]=useState('100%');const [hostClicks,setHostClicks]=useState(0);const [importOpen,setImportOpen]=useState(false);const [importLegacy,setImportLegacy]=useState(false);
  const fixture=window.__cfgFixture??(window.__cfgFixture={lastBody:null,hostClicks:0,scanCalls,lastImport:null,lastPreview:null,lastDiscovery:null});window.fixture=fixture;fixture.hostClicks=hostClicks;
  Object.assign(fixture,{setWidth,open:()=>{setEditing(null);setPrefill(null);setEpoch(value=>value+1);setForm(true)},openEditing:()=>{setEditing(editingConnection);setPrefill(null);setEpoch(value=>value+1);setForm(true)},openImport:(legacy=false)=>{setPrefill(null);setForm(false);setImportLegacy(legacy);setImportOpen(true)},setTheme:setWorkbenchTheme,dialects:clientModules.ids().map(id=>({id,name:clientModules.get(id).connection.displayName,example:clientModules.get(id).connection.importText?.example??null}))});
  return <>
    <button id="host-probe" style={{position:'fixed',right:0,top:0,width:20,height:32,zIndex:1}} onClick={()=>setHostClicks(value=>value+1)}>宿主会话</button>
    <input id="host-chat-input" style={{position:'fixed',right:0,top:40,width:20,height:24,zIndex:1}} aria-label="宿主输入" />
    <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={{...theme.style,width}} data-instance="main">
      {form&&<ConnectionForm key={epoch} bridge={bridge} passwordStorage editing={editing??undefined} prefill={prefill??undefined} onImport={()=>{setForm(false);setImportLegacy(false);setImportOpen(true)}} onClose={()=>setForm(false)} onConnected={()=>{}}/>}
      {importOpen&&<ImportSourceDialog bridge={importLegacy?bridge:importBridge} onClose={()=>setImportOpen(false)} onImported={()=>{}} onPrefill={value=>{setImportOpen(false);setPrefill(value);setEditing(null);setEpoch(value=>value+1);setForm(true)}}/>}
    </div>
  </>;
}
createRoot(document.getElementById('app')).render(<App/>);
`,
  },
  bundle: true,
  format: 'esm',
  outfile: resolve(out, 'fixture.js'),
})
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
const page = await browser.newPage({ viewport: { width: 760, height: 780 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
const checks = []
const y = async locator => (await locator.boundingBox())?.y ?? NaN
const height = async locator => Math.round((await locator.boundingBox())?.height ?? 0)
const openForm = async () => {
  await page.evaluate(() => window.fixture.open())
  const dialog = page.getByRole('dialog', { name: '新建数据库连接' })
  await dialog.waitFor()
  return dialog
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const dialects = await page.evaluate(() => window.fixture.dialects)
  for (const { name, example } of dialects) {
    const dialog = await openForm()
    await dialog.getByRole('button', { name, exact: true }).first().click()
    await dialog.getByRole('button', { name: '连接', exact: true }).waitFor()
    assert.equal(await dialog.locator('.db-form-card').count(), 1, `${name}: 连接参数只占一张卡`)
    assert.ok((await dialog.boundingBox()).y >= 20, `${name}: 弹窗距视口顶部留出 22px（不改回 12px）`)
    assert.equal(await dialog.locator('.db-form-card p:not(.db-form-warn)').count(), 0, `${name}: 卡内不允许说明段落`)
    assert.equal(await dialog.locator('.db-form-card small').count(), 0, `${name}: 卡内不允许字段说明小字`)
    assert.equal(await dialog.locator('details').count(), 1, `${name}: 只保留一个折叠区`)
    assert.equal(await dialog.locator('details').getAttribute('open'), null, `${name}: 高级设置默认收起`)
    assert.equal(await dialog.locator('.db-form-details-summary').innerText(), '高级设置', `${name}: 折叠区标题不带实现说明`)
    // 只读由 SIT/UAT/PVT 环境分级承担，表单不再提供连接级只读开关。
    assert.equal(await dialog.getByText('只读连接', { exact: true }).count(), 0, `${name}: 不再出现只读连接开关`)
    const remember = dialog.locator('.db-form-check').filter({ hasText: '记住密码' })
    if (await remember.count()) {
      assert.equal(await remember.evaluate(node => !!node.closest('.db-form-checks-pair')), true, `${name}: 记住密码在开关组内`)
    }
    // 导入命令固定在头下通栏命令带：默认两行、常驻状态槽，高级设置里不再重复出现。
    const importBox = dialog.locator('.db-dialog-band .db-form-import')
    if (await importBox.count()) {
      assert.equal(await dialog.locator('.db-form-card .db-form-import').count(), 0, `${name}: 导入命令不再混进卡片字段流`)
      assert.ok((await y(importBox)) < (await y(dialog.getByLabel(/^连接名称/))), `${name}: 导入框位于表单最上方`)
      assert.equal(await dialog.locator('.db-form-import-label').count(), 0, `${name}: 导入命令不再渲染外置标签`)
      assert.equal(await dialog.getByLabel('导入命令', { exact: true }).count(), 1, `${name}: 导入命令以 aria-label 保留无障碍名称`)
      assert.equal(await dialog.getByText('连接串', { exact: true }).count(), 0, `${name}: 不再出现「连接串」字样`)
      assert.equal(await dialog.locator('.db-form-details .db-form-import').count(), 0, `${name}: 高级设置里不重复导入框`)
      const command = dialog.locator('.db-form-import textarea')
      assert.equal(await command.count(), 1, `${name}: 导入命令使用多行输入框`)
      assert.equal(await command.getAttribute('rows'), '2', `${name}: 导入命令默认两行`)
      assert.ok(example, `${name}: 有导入带就必须提供示例`)
      assert.equal(await command.getAttribute('placeholder'), `导入命令，例如 ${example}`, `${name}: 占位提示带「导入命令，例如 …」示例`)
      assert.ok(Math.abs(await height(command) - 36) <= 1, `${name}: 默认命令框高 36（两行 × 18）`)
      const flatStyle = await command.evaluate(node => { const s = getComputedStyle(node); return { border: s.borderTopWidth, radius: s.borderTopLeftRadius, background: s.backgroundColor, outline: s.outlineStyle, font: s.fontFamily } })
      assert.deepEqual(flatStyle, { border: '0px', radius: '0px', background: 'rgba(0, 0, 0, 0)', outline: 'none', font: '"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace' }, `${name}: 平铺输入无边框无底色，默认无 outline`)
      const status = dialog.locator('.db-form-import-status')
      assert.equal(await status.count(), 1, `${name}: 状态槽常驻`)
      assert.equal(await status.getAttribute('role'), 'status', `${name}: 状态槽可被读屏播报`)
      assert.ok(Math.abs(await height(status) - 18) <= 1, `${name}: 状态槽固定 18px`)
      assert.equal(await dialog.locator('.db-dialog-band').evaluate(node => getComputedStyle(node).overflow !== 'hidden'), true, `${name}: 命令带不裁剪焦点环`)
      const dialogBox = await dialog.boundingBox(), commandBox = await command.boundingBox(), submitBox = await dialog.locator('.db-form-import-submit').boundingBox(), statusBox = await status.boundingBox()
      assert.ok(Math.abs(commandBox.x - dialogBox.x - 17) <= 1, `${name}: 输入起点距弹窗左缘 17（1 边框 + 16 前移）`)
      assert.ok(Math.abs(commandBox.y - dialogBox.y - 55) <= 1, `${name}: 输入顶边距弹窗顶缘 55（1 边框 + 44 头 + 10 上内距）`)
      assert.ok(Math.abs(commandBox.width - 476) <= 1, `${name}: 600 宽下命令输入 476（去标签后占满）`)
      assert.ok(Math.abs(commandBox.y - submitBox.y) <= 1, `${name}: 解析按钮与输入第一行顶对齐`)
      assert.ok(Math.abs(statusBox.x - commandBox.x) <= 1, `${name}: 状态槽与命令输入左对齐`)
      assert.ok(Math.abs((statusBox.x + statusBox.width) - (submitBox.x + submitBox.width)) <= 1, `${name}: 状态槽右缘与解析按钮右缘对齐`)
    } else {
      assert.equal(name, 'SQLite', `${name}: 无导入命令的数据源不渲染空命令带`)
    }
    const bareSelects = await dialog.locator('select').evaluateAll(nodes => nodes.filter(node => !node.parentElement?.classList.contains('db-form-select-wrap')).length)
    assert.equal(bareSelects, 0, `${name}: 所有下拉都走 ConnectionSelect（统一自绘箭头与右内距）`)
    // 必填字段必须排在可选字段之前（通用头部「连接名称/权限」不参与排序）：必填就是完成连接的最短路径。
    const labelTexts = (await dialog.locator('.db-form-card .db-form-group:not(.db-form-credentials) > .db-form-label').evaluateAll(nodes => nodes.map(node => node.textContent || ''))).slice(2)
    assert.equal(labelTexts.some(text => text.includes('· 必填')), false, `${name}: 必填字段不再标注「· 必填」（${labelTexts.join(' | ')}）`)
    const optionalAt = labelTexts.map((text, index) => (text.includes('· 可选') ? index : -1)).filter(index => index >= 0)
    if (optionalAt.length) assert.ok(labelTexts.slice(optionalAt[0]).every(text => text.includes('· 可选')), `${name}: 可选字段都排在必填字段之后（${labelTexts.join(' | ')}）`)
    // 同一行的两个字段：标签文字基线、输入框顶边都必须对齐（带 ?/后缀 时也不能一高一低）。
    const columnTops = await dialog.locator('.db-form-group > .db-form-label').evaluateAll(nodes => nodes.slice(0, 2).map(node => {
      const label = node.getBoundingClientRect()
      const control = node.querySelector('input,select,textarea')?.getBoundingClientRect()
      return { labelTop: Math.round(label.top), controlTop: control ? Math.round(control.top) : null }
    }))
    if (columnTops.length === 2 && columnTops.every(item => item.controlTop !== null)) {
      assert.ok(Math.abs(columnTops[0].labelTop - columnTops[1].labelTop) < 2, `${name}: 首行两个标签顶边对齐（${columnTops[0].labelTop} vs ${columnTops[1].labelTop}）`)
      assert.ok(Math.abs(columnTops[0].controlTop - columnTops[1].controlTop) < 2, `${name}: 首行两个控件顶边对齐（${columnTops[0].controlTop} vs ${columnTops[1].controlTop}）`)
    }
    const endpoint = dialog.locator('.db-form-endpoint')
    const key = dialog.locator('.db-form-endpoint .db-form-key')
    const near = (a, b) => Math.abs(a - b) < 2
    if (await endpoint.count()) {
      const host = dialog.getByLabel(/^主机地址/)
      const port = dialog.getByLabel(/^端口/)
      assert.ok(near(await y(host), await y(port)), `${name}: 主机与端口同一行`)
      // 端点行只靠 12 列网格定列（主机 6 / 端口 2 / 关键信息 4），不允许再用 calc 拟合宽度。
      const nameBox = await dialog.getByLabel(/^连接名称/).boundingBox()
      const permBox = await dialog.getByLabel('权限', { exact: true }).boundingBox()
      const hostBox = await host.boundingBox()
      const portBox = await port.boundingBox()
      assert.ok(near(hostBox.x, nameBox.x), `${name}: 主机左缘与连接名称对齐`)
      assert.ok(portBox.width <= 120, `${name}: 端口列不抢空间（实际 ${Math.round(portBox.width)}）`)
      assert.ok(near(hostBox.x + hostBox.width, nameBox.x + nameBox.width), `${name}: 主机右缘与连接名称对齐`)
      assert.ok(near(portBox.x, permBox.x), `${name}: 端口左缘与权限对齐`)
      // 端点第三列是所有方言的固定位置（库/Service/DB/租户/命名空间），即使标「可选」也必须和地址并排。
      const hasKey = (await key.count()) > 0
      if (hasKey) {
        const keyInput = dialog.locator('.db-form-endpoint .db-form-key input')
        const keyBox = await keyInput.boundingBox()
        assert.ok(keyBox.x > portBox.x, `${name}: 关键信息排在端口之后`)
        assert.ok(near(await y(host), await y(keyInput)), `${name}: 关键信息与主机同一行`)
        assert.ok(near(keyBox.x + keyBox.width, permBox.x + permBox.width), `${name}: 关键信息右缘与权限对齐`)
      } else {
        assert.equal(name, 'Redis', `${name}: 端点第三列缺失（除 Redis 集群模式外都必须有定位字段）`)
      }
    } else {
      assert.ok(['SQLite', 'Kafka'].includes(name), `${name}: 只有文件型/多地址型没有端点行`)
    }
    if (name === 'SQLite') {
      // 文件型：路径可直接粘贴，也可由宿主弹系统文件框「选择」或「新建」。
      const pathInput = dialog.getByLabel(/^数据库文件/)
      const choose = dialog.getByRole('button', { name: '选择', exact: true })
      const create = dialog.getByRole('button', { name: '新建', exact: true })
      assert.equal(await choose.count(), 1, 'SQLite: 提供「选择」按钮')
      assert.equal(await create.count(), 1, 'SQLite: 提供「新建」按钮')
      const chooseBox = await choose.boundingBox()
      assert.ok(Math.abs((await pathInput.boundingBox()).y - chooseBox.y) < 14, 'SQLite: 选择/新建与路径输入同排')
      assert.ok(chooseBox.width >= 40 && chooseBox.width <= 90, 'SQLite: 选择按钮不抢路径宽度')
      await choose.click()
      await page.waitForTimeout(40)
      assert.equal(await pathInput.inputValue(), 'D:\\data\\picked.db', 'SQLite: 选择后回填路径')
      await create.click()
      await page.waitForTimeout(40)
      assert.equal(await pathInput.inputValue(), 'D:\\data\\created.db', 'SQLite: 新建后回填路径')
      assert.equal(await dialog.locator('.db-form-path > .db-form-warn').count(), 1, 'SQLite: 新建结果用一行小字回报')
      await pathInput.fill('')
    }
    if (await dialog.locator('.db-form-grid input[type=password]').count()) {
      assert.ok(Math.abs((await y(dialog.getByLabel(/^用户名/))) - (await y(dialog.locator('.db-form-grid input[type=password]')))) < 2, `${name}: 用户名与密码同一行`)
      const credentialTops = await dialog.locator('.db-form-credentials > .db-form-label').evaluateAll(nodes => nodes.map(node => {
        const label = node.getBoundingClientRect()
        const control = node.querySelector('input')?.getBoundingClientRect()
        return { labelTop: Math.round(label.top), controlTop: control ? Math.round(control.top) : null }
      }))
      if (credentialTops.length === 2 && credentialTops.every(item => item.controlTop !== null)) {
        assert.ok(Math.abs(credentialTops[0].controlTop - credentialTops[1].controlTop) < 2, `${name}: 用户名与密码控件顶边对齐`)
      }
      if (await remember.count()) {
        const rememberLabel = dialog.locator('.db-form-check').filter({ hasText: '记住密码' }).first()
        const box = await rememberLabel.boundingBox()
        assert.ok(box.height >= 24, `${name}: 记住密码命中区高 ≥24`)
        assert.equal(await rememberLabel.locator('input[type=checkbox]').count(), 1, `${name}: checkbox 保持 label 包裹`)
        if (!(await dialog.locator('.db-form-checks.has-flags').count())) {
          const passInput = dialog.locator('.db-form-grid input[type=password]')
          const passBox = await passInput.boundingBox()
          assert.ok(Math.abs(box.x - passBox.x) < 2, `${name}: 记住密码左缘落在密码列`)
          assert.ok(box.y >= passBox.y + passBox.height + 6, `${name}: 记住密码贴密码框下方 8px`)
        }
      }
    }
    // 基本信息首屏不出现滚动条：默认 780 高的弹窗里装得下全部主字段。
    const body = dialog.locator('.db-dialog-body')
    assert.ok(await body.evaluate(node => node.scrollHeight <= node.clientHeight + 1), `${name}: 首屏字段不需要滚动`)
    await page.screenshot({ path: resolve(out, `${name.replace(/[^\w-]+/g, '_')}-form.png`), animations: 'disabled' })
    await page.evaluate(() => window.fixture.setTheme({ paletteId: 'mist-green', mode: 'dark' }))
    await page.waitForTimeout(60)
    await page.screenshot({ path: resolve(out, `${name.replace(/[^\w-]+/g, '_')}-form-dark.png`), animations: 'disabled' })
    await page.evaluate(() => window.fixture.setTheme({ paletteId: 'mist-green', mode: 'light' }))
    await dialog.getByRole('button', { name: '返回选择连接类型' }).click()
  }
  checks.push(`${dialects.length} 个数据源的连接表单：单卡、端点行三列、字段成对、无只读开关、高级设置默认收起、首屏无滚动`)

  // 测试结果必须贴在「测试连接」右侧，且不能回落到表单末尾。
  let dialog = await openForm()
  await dialog.getByRole('button', { name: 'SQL Server', exact: true }).first().click()
  assert.equal(await dialog.getByText('连接信息', { exact: true }).count(), 0, '标题不再出现「连接信息」二级标题')
  const sqlHelp = dialog.getByRole('button', { name: 'SQL Server 连接说明' })
  assert.equal(await sqlHelp.count(), 1, '方言帮助迁到标题徽章旁')
  assert.ok((await sqlHelp.boundingBox()).height >= 24 && (await sqlHelp.boundingBox()).width >= 24, '标题帮助按钮命中区 ≥24×24')
  assert.equal(await dialog.locator('.db-dialog-band textarea').count(), 1, '连接表单命令带常驻')
  assert.deepEqual(
    await dialog.getByLabel('权限', { exact: true }).locator('option').allTextContents(),
    ['未设置 · 只读', 'SIT · 可编辑', 'UAT · 人工可写', 'PVT · 只读'],
    '权限下拉使用短标签',
  )
  const permHelp = dialog.getByRole('button', { name: '权限说明' })
  assert.ok((await permHelp.boundingBox()).width >= 24 && (await permHelp.boundingBox()).height >= 24, '字段 ? 命中区 ≥24×24')
  assert.ok(await permHelp.evaluate(node => node.tabIndex >= 0), '字段 ? 可 Tab 到达')
  await permHelp.focus()
  await page.keyboard.press('Enter')
  const helpDialog = page.getByRole('dialog', { name: '权限说明' })
  await helpDialog.waitFor()
  await page.keyboard.press('Escape')
  await helpDialog.waitFor({ state: 'detached' })
  assert.equal(await dialog.isVisible(), true, 'Esc 只关帮助浮层，不关主弹窗')
  await dialog.getByLabel('主机地址').fill('127.0.0.1')
  await dialog.getByLabel(/^数据库/).fill('master')
  await dialog.getByLabel(/^用户名/).fill('sa')
  await dialog.locator('.db-form-grid input[type=password]').fill('secret')
  const longHost = 'db-replica-very-long-hostname-zone-a.internal.example.company.cn'
  const longName = '订单核心库-只读分析-华东一区-财务对账专用连接名称很长很长'
  await dialog.getByLabel(/^主机地址/).fill(longHost)
  await dialog.getByLabel(/^连接名称/).fill(longName)
  assert.equal(await dialog.getByLabel(/^主机地址/).getAttribute('title'), longHost, '主机长值写入 title')
  assert.equal(await dialog.getByLabel(/^连接名称/).getAttribute('title'), longName, '连接名称长值写入 title')
  assert.equal(await dialog.locator('.db-form-grid input[type=password]').getAttribute('title'), null, '密码不写 title')
  await dialog.getByLabel(/^主机地址/).fill('127.0.0.1')
  await dialog.getByLabel(/^连接名称/).fill('')
  await dialog.getByRole('button', { name: '测试连接', exact: true }).click()
  await dialog.getByText(/^连接成功 · .+ · \d+ ms$/).waitFor()
  // 驱动原文（SQL Server 的四行 @@VERSION）必须被压成一行版本号：文案固定三段，总长 ≤ 40。
  const successText = (await dialog.locator('.db-connection-result').innerText()).trim()
  assert.equal(successText, '连接成功 · 16.0.4085.2 · 12 ms', `成功文案不含驱动原文（实际：${successText}）`)
  assert.ok(successText.length <= 40, `成功文案 ≤ 40 字符（实际 ${successText.length}）`)
  const test = dialog.getByRole('button', { name: '测试连接', exact: true })
  const result = dialog.locator('.db-connection-result')
  assert.equal(await dialog.locator('.db-dialog-body .db-connection-result').count(), 0, '测试结果不写在表单末尾')
  assert.equal(await dialog.locator('.db-dialog-foot .db-connection-result').count(), 1, '测试结果写在底栏')
  assert.ok((await result.boundingBox()).x > (await test.boundingBox()).x, '测试结果排在「测试连接」右侧')
  const mid = async locator => { const box = await locator.boundingBox(); return box ? box.y + box.height / 2 : NaN }
  assert.ok(Math.abs((await mid(test)) - (await mid(result))) < 2, '测试结果与按钮垂直居中同排')
  assert.equal(await result.getAttribute('title'), successText, '结果 title 保留全文')
  assert.ok(Math.abs(await height(dialog.locator('.db-connection-dot')) - 6) <= 1, '状态点 6px')
  assert.ok(Math.abs(await height(test) - 32) <= 1, '底栏测试键 32 高')
  assert.ok(Math.abs(await height(dialog.locator('.db-dialog-submit')) - 32) <= 1, '主按钮 32 高')
  await page.mouse.move(0, 0)
  assert.equal(await test.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', '测试键为安静文字键')
  const footerStyle = await dialog.locator('.db-dialog-footer').evaluate(node => { const s = getComputedStyle(node); return { h: s.height, pl: s.paddingLeft, pr: s.paddingRight } })
  assert.equal(footerStyle.h, '46px', '底栏固定 46 高')
  assert.equal(footerStyle.pl, '24px', '底栏左内距 24')
  assert.equal(footerStyle.pr, '24px', '底栏右内距 24')
  checks.push('测试连接结果紧跟按钮、位于底栏、同排不折行；版本归一为一行（SQL Server 四行 @@VERSION → 16.0.4085.2）')

  // 折叠区必须汇报已配置条数：收起也要看得见动过什么。展开只向下延伸，弹窗顶边不许跳。
  const topBefore = (await dialog.boundingBox()).y
  assert.ok(Math.abs(await height(dialog.locator('.db-form-details-summary')) - 38) <= 1, '高级设置翻折行 38 高')
  await dialog.locator('.db-form-details-summary').click()
  await page.waitForTimeout(80)
  assert.ok(Math.abs((await dialog.boundingBox()).y - topBefore) < 2, '展开高级设置时弹窗顶边固定不动')
  const expanded = await dialog.boundingBox()
  assert.ok(expanded.y >= 0 && expanded.y + expanded.height <= 781, '弹窗被视口高度约束，超出部分在正文内滚动')
  const emptyHint = dialog.locator('.db-form-empty').first()
  const addRedaction = dialog.getByRole('button', { name: '添加敏感列' })
  assert.ok(Math.abs(await mid(emptyHint) - await mid(addRedaction)) < 2, '空态说明与添加按钮同行居中')
  assert.ok((await addRedaction.boundingBox()).x > (await emptyHint.boundingBox()).x, '添加按钮在空态说明右侧')
  await addRedaction.click()
  await dialog.getByLabel(/^列名/).fill('amount')
  assert.equal(await dialog.locator('.db-form-rule select').count() >= 1, true, '敏感列规则行动作下拉走 ConnectionSelect')
  assert.equal(await dialog.locator('.db-form-rule > .db-form-grid select').evaluateAll(nodes => nodes.every(node => node.parentElement?.classList.contains('db-form-select-wrap'))), true, '高级设置内下拉同样使用 ConnectionSelect 外壳')
  await dialog.locator('.db-form-details-summary').click()
  assert.match(await dialog.locator('.db-form-details-summary').innerText(), /敏感列 1/, '折叠标题显示敏感列条数')
  assert.equal(await dialog.getByRole('button', { name: '移除第 1 条敏感列' }).first().isVisible(), false, '收起后规则行不可见')
  await dialog.locator('.db-form-details-summary').click()
  assert.equal(await dialog.getByRole('button', { name: '移除第 1 条敏感列' }).first().isVisible(), true, '展开后一条规则只占一行')
  assert.equal(await dialog.locator('.db-form-details-summary').evaluate(node => getComputedStyle(node).gap), '6px', '高级设置翻折行图标与文字间距 6')
  assert.equal(await dialog.locator('.db-form-rule .db-icon-button').first().evaluate(node => getComputedStyle(node).borderRadius), '6px', '规则行移除键圆角 6（非圆形）')
  await page.screenshot({ path: resolve(out, 'sqlserver-advanced.png'), animations: 'disabled' })
  assert.ok((await dialog.locator('.db-form-rule .db-icon-button').boundingBox()).x > (await dialog.locator('.db-form-rule>.db-form-grid').boundingBox()).x + 400, '规则行末尾的移除按钮与规则同排')
  checks.push('敏感列/数据锁/表释义收纳在高级设置内，标题回报已配置条数')

  // 窄栏：420 宽下按钮与开关行仍不溢出（收起高级设置，只看基本信息）。
  await dialog.locator('.db-form-details-summary').click()
  await page.setViewportSize({ width: 430, height: 780 })
  await page.waitForTimeout(80)
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, '窄栏不横向溢出')
  assert.ok(await dialog.locator('.db-dialog-body').evaluate(node => node.scrollHeight <= node.clientHeight + 1), '窄栏首屏仍不滚动')
  // 窄栏端点行：主机整行，端口 + 关键信息落到下一行，不与端口挤成三列。
  const narrowKeyBox = await dialog.locator('.db-form-endpoint > .db-form-key').boundingBox()
  const narrowHostBox = await dialog.locator('.db-form-endpoint > .db-form-label').first().boundingBox()
  const narrowPortBox = await dialog.locator('.db-form-endpoint > .db-port').boundingBox()
  assert.ok(narrowKeyBox.y > narrowHostBox.y, '窄栏里关键信息落到端点行下方')
  assert.ok(Math.abs(narrowKeyBox.y - narrowPortBox.y) < 2, '窄栏里关键信息与端口同一行')
  assert.ok(narrowKeyBox.x > narrowPortBox.x + narrowPortBox.width - 1, '窄栏里关键信息接在端口后面占满整行')
  await page.screenshot({ path: resolve(out, 'narrow-430.png'), animations: 'disabled' })
  checks.push('430 宽窄栏：无横向溢出、首屏仍不滚动、关键信息与端口同排占满整行')

  // 编辑态：只有改密码才重输密码；改主机等参数沿用已保存密码。
  await page.setViewportSize({ width: 760, height: 780 })
  await page.evaluate(() => window.fixture.openEditing())
  const edit = page.getByRole('dialog', { name: '编辑数据库连接' })
  await edit.waitFor()
  const editPassword = edit.locator('.db-form-grid input[type=password]')
  const editBox = await edit.boundingBox()
  const editTitleBox = await edit.locator('.db-dialog-heading h2').boundingBox()
  assert.ok(Math.abs(editTitleBox.x - editBox.x - 25) <= 1, '编辑态标题距弹窗左缘 25（1 边框 + 24 内距，无返回键）')
  assert.equal(await editPassword.getAttribute('required'), null, '编辑态密码不是必填：留空即沿用已保存密码')
  assert.equal(await editPassword.getAttribute('placeholder'), '留空使用已保存密码', '编辑态密码框提示沿用已保存密码')
  await edit.getByLabel(/^主机地址/).fill('10.0.0.9')
  await editPassword.fill('')
  await page.evaluate(() => { window.fixture.lastBody = null })
  await edit.getByRole('button', { name: '测试连接', exact: true }).click()
  await edit.getByText(/^连接成功/).waitFor()
  const editBody = await page.evaluate(() => window.fixture.lastBody)
  assert.equal(editBody.useSavedPassword, true, '改主机后仍标记复用已保存密码')
  assert.equal(editBody.password, '', '没有重输密码时请求里不带明文密码')
  assert.equal(editBody.host, '10.0.0.9', '改动的参数照常提交')
  await page.screenshot({ path: resolve(out, 'edit-reuse-password.png'), animations: 'disabled' })
  checks.push('编辑态只改主机：不要求重输密码，提交时复用已保存密码')

  // MySQL v5 专项：两行命令带自增（上限 6 行）、状态槽常驻、600 几何、容器查询、宿主隔离、失败优先保 user@host。
  await page.setViewportSize({ width: 760, height: 780 })
  await page.evaluate(() => window.fixture.setWidth('100%'))
  const mysql = await openForm()
  await mysql.getByRole('button', { name: 'MySQL', exact: true }).first().click()
  await mysql.getByLabel('导入命令', { exact: true }).waitFor()
  await page.screenshot({ path: resolve(out, 'mysql-v5-default-2line.png'), animations: 'disabled' })
  const mysqlBox = await mysql.boundingBox()
  assert.ok(Math.abs(mysqlBox.width - 600) <= 1, `连接弹窗宽 600（实际 ${mysqlBox.width}）`)
  assert.ok(Math.abs(mysqlBox.height - 475) <= 1, `默认弹窗高 475，对齐设计图（实际 ${mysqlBox.height}）`)
  assert.equal(await mysql.evaluate(node => getComputedStyle(node).borderTopLeftRadius), '12px', '连接弹窗圆角 12')
  assert.ok(Math.abs(await height(mysql.locator('.db-dialog-heading')) - 44) <= 1, '标题栏 44 高')
  assert.equal(await mysql.locator('.db-dialog-band textarea').getAttribute('placeholder'), '导入命令，例如 mysql -h dbhost -u app -p orders', 'MySQL 占位示例带「导入命令，例如 …」')
  assert.equal(await mysql.locator('.db-form-import-label').count(), 0, '导入命令不再有外置标签')
  const importLayout = await mysql.locator('.db-form-import').evaluate(node => { const s = getComputedStyle(node); return { cols: s.gridTemplateColumns, rows: s.gridTemplateRows, cg: s.columnGap, rg: s.rowGap, pt: s.paddingTop, pr: s.paddingRight, pb: s.paddingBottom, pl: s.paddingLeft } })
  assert.deepEqual(importLayout, { cols: '476px 70px', rows: '36px 18px', cg: '12px', rg: '4px', pt: '10px', pr: '24px', pb: '6px', pl: '16px' }, '命令带几何对齐设计图：476/70 两列、36/18 两行、间距 12/4、内距 10 24 6 16')
  const commandInput = mysql.locator('.db-form-import-input')
  const commandButton = mysql.locator('.db-form-import-submit')
  const defaultCommandBox = await commandInput.boundingBox()
  const defaultButtonBox = await commandButton.boundingBox()
  const defaultStatusBox = await mysql.locator('.db-form-import-status').boundingBox()
  assert.ok(Math.abs(defaultCommandBox.x - mysqlBox.x - 17) <= 1, '输入起点距弹窗左缘 17（1 边框 + 16，较原标签前移 8）')
  assert.ok(Math.abs(defaultCommandBox.y - mysqlBox.y - 55) <= 1, '输入顶边距弹窗顶缘 55')
  assert.ok(Math.abs(defaultCommandBox.width - 476) <= 1 && Math.abs(defaultCommandBox.height - 36) <= 1, '输入区 476×36（默认两行）')
  assert.ok(Math.abs(defaultButtonBox.y - defaultCommandBox.y) <= 1, '解析按钮顶边与输入区顶边对齐')
  assert.ok(Math.abs(defaultStatusBox.x - defaultCommandBox.x) <= 1 && Math.abs((defaultStatusBox.x + defaultStatusBox.width) - (defaultButtonBox.x + defaultButtonBox.width)) <= 1, '状态槽左缘与输入对齐、右缘与解析按钮对齐')
  const bandDefaultBorder = await mysql.locator('.db-dialog-band').evaluate(node => getComputedStyle(node).borderBottomColor)
  assert.equal(bandDefaultBorder, 'rgb(231, 237, 243)', '未选中：底部分割线为 1px 发丝线')
  await commandInput.focus()
  await page.waitForTimeout(40)
  const focusStyle = await mysql.evaluate(node => {
    const input = getComputedStyle(node.querySelector('.db-form-import-input'))
    const band = getComputedStyle(node.querySelector('.db-dialog-band'))
    return { outlineStyle: input.outlineStyle, borderWidth: input.borderTopWidth, bg: input.backgroundColor, radius: input.borderTopLeftRadius, bandBorder: band.borderBottomColor, bandShadow: band.boxShadow }
  })
  assert.deepEqual(focusStyle, { outlineStyle: 'none', borderWidth: '0px', bg: 'rgba(0, 0, 0, 0)', radius: '0px', bandBorder: 'rgb(37, 99, 235)', bandShadow: 'rgb(37, 99, 235) 0px -1px 0px 0px inset' }, '选中：无方框/outline，仅底部分割线变 2px 强调色')
  await page.screenshot({ path: resolve(out, 'mysql-v5-focus-flat.png'), animations: 'disabled' })
  const cardStyle = await mysql.locator('.db-form-card').evaluate(node => { const s = getComputedStyle(node); return { pl: s.paddingLeft, pr: s.paddingRight, pt: s.paddingTop, pb: s.paddingBottom } })
  assert.deepEqual(cardStyle, { pl: '24px', pr: '18px', pt: '16px', pb: '14px' }, '卡片内距：左 24 / 上 16 / 下 14；右 18 = 24 - 6 抵消正文滚动条槽')
  const headingStyle = await mysql.locator('.db-dialog-heading').evaluate(node => { const s = getComputedStyle(node); return { pl: s.paddingLeft, pr: s.paddingRight } })
  assert.deepEqual(headingStyle, { pl: '8px', pr: '8px' }, '标题栏内距 8')
  const backButtonBox = await mysql.getByRole('button', { name: '返回选择连接类型' }).boundingBox()
  const dialogTitleBox = await mysql.locator('.db-dialog-heading h2').boundingBox()
  assert.ok(Math.abs(backButtonBox.x - mysqlBox.x - 9) <= 1, '返回键距弹窗左缘 9（1 边框 + 8 内距）')
  assert.ok(Math.abs(dialogTitleBox.x - mysqlBox.x - 41) <= 1, '新建态标题距弹窗左缘 41（8 + 28 + 4 + 1 边框）')
  const headingIconWidths = await mysql.locator('.db-dialog-heading>.db-icon-button svg').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).width))
  assert.ok(headingIconWidths.length >= 2 && headingIconWidths.every(width => width === '14px'), '标题栏返回/关闭图标 14px')
  const closeButtonBox = await mysql.getByRole('button', { name: '关闭连接窗口' }).boundingBox()
  assert.ok(Math.abs((mysqlBox.x + mysqlBox.width - 1) - (closeButtonBox.x + closeButtonBox.width) - 8) <= 1, '关闭键距弹窗右缘 9（1 边框 + 8 内距）')
  const controlStyle = await mysql.getByLabel(/^连接名称/).evaluate(node => {
    const s = getComputedStyle(node), placeholder = getComputedStyle(node, '::placeholder')
    return { radius: s.borderTopLeftRadius, border: s.borderTopColor, phOpacity: placeholder.opacity, phColor: placeholder.color, width: s.width, height: s.height }
  })
  assert.deepEqual(controlStyle, { radius: '8px', border: 'rgb(132, 147, 165)', phOpacity: '1', phColor: 'rgb(102, 114, 127)', width: '267px', height: '32px' }, '输入框对齐原型：圆角 8 / 连接边线 / 占位符不透明 / 6 列 267×32')
  // 宿主主题会把 --db-placeholder / --db-line-strong 别名到 --dsw-alias-*；连接弹窗的导入命令占位符、解析按钮边线和 mono 字体仍须锁定原型数值。
  await page.evaluate(() => {
    const host = document.querySelector('.db-workbench[data-instance="main"]')
    host.style.setProperty('--dsw-alias-label-tertiary', '#81858c')
    host.style.setProperty('--dsw-alias-border-l3', '#0000001f')
  })
  const importProtoStyle = await mysql.evaluate(node => {
    const input = node.querySelector('.db-form-import-input')
    const button = node.querySelector('.db-form-import-submit')
    const field = node.querySelector('.db-form-label input')
    return { ph: getComputedStyle(input, '::placeholder').color, buttonBorder: getComputedStyle(button).borderTopColor, font: getComputedStyle(input).fontFamily, fieldPh: getComputedStyle(field, '::placeholder').color }
  })
  assert.deepEqual(importProtoStyle, { ph: 'rgb(102, 114, 127)', buttonBorder: 'rgb(201, 212, 223)', font: '"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace', fieldPh: 'rgb(102, 114, 127)' }, '宿主主题别名覆盖下，导入命令占位符 / 解析按钮边线 / mono 字体仍与原型一致')
  await page.evaluate(() => { const host = document.querySelector('.db-workbench[data-instance="main"]'); host.style.removeProperty('--dsw-alias-label-tertiary'); host.style.removeProperty('--dsw-alias-border-l3') })
  const permission = mysql.getByLabel('权限', { exact: true })
  const selectStyle = await permission.evaluate(node => {
    const s = getComputedStyle(node)
    return { appearance: s.appearance, paddingRight: s.paddingRight, radius: s.borderTopLeftRadius, border: s.borderTopColor, width: s.width }
  })
  assert.deepEqual(selectStyle, { appearance: 'none', paddingRight: '30px', radius: '8px', border: 'rgb(132, 147, 165)', width: '267px' }, '下拉框对齐原型：自绘箭头、右内距 30、圆角 8 / 连接边线')
  assert.equal(await mysql.locator('.db-form-select-chevron').count(), await mysql.locator('.db-form-label select').count(), '每个表单下拉都走 ConnectionSelect（唯一箭头组件）')
  assert.equal(await mysql.locator('.db-form-select-chevron').first().evaluate(node => getComputedStyle(node).pointerEvents), 'none', '自绘下拉箭头不拦截点击')
  const helpIconClass = await mysql.getByRole('button', { name: '权限说明' }).locator('svg').getAttribute('class')
  assert.ok(helpIconClass.includes('circle-help'), '帮助图标为 ?（CircleHelp），与原型一致')
  const checkStyle = await mysql.locator('.db-form-check input[type=checkbox]').first().evaluate(node => {
    const s = getComputedStyle(node), after = getComputedStyle(node, '::after')
    return { w: s.width, h: s.height, radius: s.borderTopLeftRadius, borderWidth: s.borderTopWidth, afterW: after.width, afterH: after.height }
  })
  assert.deepEqual(checkStyle, { w: '16px', h: '16px', radius: '5px', borderWidth: '1px', afterW: '9px', afterH: '5px' }, '复选框对齐原型：16×16 / 圆角 5 / 1px 边线 / 9×5 对勾')
  assert.equal(await mysql.locator('.db-form-label').first().evaluate(node => getComputedStyle(node).rowGap), '6px', '标签行与控件间距 6')
  assert.equal(await mysql.getByLabel(/^连接名称/).evaluate(node => getComputedStyle(node).height), '32px', '控件 32 高')
  const gridBox = await mysql.locator('.db-form-grid').boundingBox()
  const parseBox = await mysql.getByRole('button', { name: '解析填入' }).boundingBox()
  const submitBox = await mysql.locator('.db-dialog-submit').boundingBox()
  const gridRight = gridBox.x + gridBox.width
  assert.ok(Math.abs(gridRight - (mysqlBox.x + mysqlBox.width - 25)) <= 1, '表单内容右缘距弹窗右缘 25（1 边框 + 24 内距）')
  assert.ok(Math.abs(gridRight - (parseBox.x + parseBox.width)) <= 1, '表单内容右缘与「解析填入」右缘对齐')
  assert.ok(Math.abs(gridRight - (submitBox.x + submitBox.width)) <= 1, '表单内容右缘与底栏主按钮右缘对齐')
  const testButton = mysql.getByRole('button', { name: '测试连接', exact: true })
  const testStyle = await testButton.evaluate(node => { const s = getComputedStyle(node); return { pl: s.paddingLeft, pr: s.paddingRight, minWidth: s.minWidth, ml: s.marginLeft } })
  assert.deepEqual(testStyle, { pl: '4px', pr: '4px', minWidth: '0px', ml: '-4px' }, '测试键对齐原型：内距 0 4 / 负左边距 -4 / 不设最小宽')
  const testBox = await testButton.boundingBox()
  assert.ok(testBox.width <= 60, `测试键宽随文案（原型 56；实际 ${testBox.width}）`)
  assert.ok(Math.abs(testBox.x + 4 - gridBox.x) <= 1, '测试键文字左缘对齐表单内容左缘 24（负左边距 -4 + 内距 4）')
  assert.equal(await mysql.locator('.db-dialog-foot-main').evaluate(node => getComputedStyle(node).gap), '10px', '测试键与结果区间距 10')
  // 深色：控件边线必须走连接专用 #6E7B8A，不能被全局 --db-control-line 覆盖成浅灰。
  await page.evaluate(() => window.fixture.setTheme({ paletteId: 'mist-green', mode: 'dark' }))
  await page.waitForTimeout(260)
  assert.equal(await mysql.getByLabel(/^连接名称/).evaluate(node => getComputedStyle(node).borderTopColor), 'rgb(110, 123, 138)', '深色控件边线走 --db-connection-control-line（#6E7B8A）')
  assert.equal(await mysql.getByLabel(/^连接名称/).evaluate(node => getComputedStyle(node, '::placeholder').opacity), '1', '深色占位符仍不透明')
  await page.evaluate(() => window.fixture.setTheme({ paletteId: 'mist-green', mode: 'light' }))
  await page.waitForTimeout(260)
  const band = mysql.locator('.db-dialog-band')
  const command = band.locator('textarea')
  const importStatus = band.locator('.db-form-import-status')
  const topDefault = (await mysql.boundingBox()).y
  const bandHeight = await height(band)
  assert.equal(await command.inputValue(), '', '默认命令为空')
  assert.ok(Math.abs(await height(command) - 36) <= 1, '默认两行 36 高')
  assert.equal(await importStatus.innerText(), '', '无状态时槽位仍占高')
  const command2 = 'mysql -h dbhost.internal.example -P 3306 -u app -p -D orders --default-character-set=utf8mb4'
  await command.fill(command2)
  await page.waitForTimeout(40)
  assert.ok(Math.abs(await height(command) - 36) <= 1, '输入 2 行：保持 36 高（对齐设计图）')
  assert.ok(Math.abs((await mysql.boundingBox()).height - 475) <= 1, '输入 2 行：弹窗仍 475 高')
  const command5 = 'mysql --host=dbhost.internal.example --port=3306 --user=app --password=secret --database=orders --ssl-mode=DISABLED --connect-timeout=5 --default-character-set=utf8mb4 --init-command="SET SESSION time_zone=\'+08:00\'" --max-allowed-packet=67108864 --net-buffer-length=16384'
  await command.fill(command5)
  await page.waitForTimeout(40)
  assert.ok(Math.abs(await height(command) - 90) <= 1, `输入 5 行：向下自增至 90 高（实际 ${await height(command)}）`)
  assert.ok(Math.abs((await mysql.boundingBox()).height - 529) <= 1, `输入 5 行：弹窗扩至 529，对齐设计图（实际 ${(await mysql.boundingBox()).height}）`)
  assert.ok(Math.abs((await mysql.boundingBox()).y - topDefault) < 2, '输入 5 行：弹窗顶边不动')
  const fiveLineStyle = await mysql.locator('.db-form-import-input').evaluate(node => { const s = getComputedStyle(node); return { outline: s.outlineStyle, border: s.borderTopWidth, bg: s.backgroundColor } })
  assert.deepEqual(fiveLineStyle, { outline: 'none', border: '0px', bg: 'rgba(0, 0, 0, 0)' }, '输入 5 行：仍无边框/方框，仅底部分割线')
  await page.screenshot({ path: resolve(out, 'mysql-v5-command-5line.png'), animations: 'disabled' })
  const longCommand = 'mysql --host=' + 'abcdefghij'.repeat(40)
  await command.fill(longCommand)
  await page.waitForTimeout(40)
  assert.ok(Math.abs(await height(command) - 108) <= 1, `命令超过 6 行封顶 108（实际 ${await height(command)}）`)
  assert.ok(await command.evaluate(node => node.scrollHeight > node.clientHeight + 1), '超过 6 行后内部滚动')
  assert.ok((await height(band)) > bandHeight, '命令向下自增，撑高命令带')
  assert.ok(Math.abs((await mysql.boundingBox()).y - topDefault) < 2, '命令自增时弹窗顶边不动')
  await page.screenshot({ path: resolve(out, 'mysql-v5-command-6line.png'), animations: 'disabled' })
  await mysql.getByRole('button', { name: '解析填入' }).click()
  await page.waitForTimeout(40)
  assert.ok((await importStatus.innerText()).length > 0, '失败文案进入常驻状态槽')
  assert.ok(Math.abs(await height(importStatus) - 18) <= 1, '有文案时状态槽仍 18 高')
  assert.ok(Math.abs((await mysql.boundingBox()).y - topDefault) < 2, '解析失败不改变顶边')
  await command.fill('mysql -h dbhost -u app -p orders')
  await page.waitForTimeout(30)
  await mysql.getByRole('button', { name: '解析填入' }).click()
  await page.waitForTimeout(40)
  await page.screenshot({ path: resolve(out, 'mysql-v5-command-warn.png'), animations: 'disabled' })
  assert.ok((await importStatus.getAttribute('class')).includes('is-warn'), '命令缺密码时给出补充提示')
  assert.equal(await importStatus.innerText(), '请补充：密码', '提示只列缺失项')
  assert.equal(await mysql.getByLabel(/^主机地址/).inputValue(), 'dbhost', '解析结果填入主机')
  assert.equal(await mysql.getByLabel(/^用户名/).inputValue(), 'app', '解析结果填入用户名')
  assert.equal(await mysql.getByLabel(/^数据库/).inputValue(), 'orders', '解析结果填入数据库')
  await page.waitForTimeout(40)
  assert.ok(Math.abs(await height(command) - 36) <= 1, '解析成功后命令框回到两行')
  assert.equal(await command.getAttribute('placeholder'), '导入命令，例如 mysql -h dbhost -u app -p orders', '解析清空后占位回到带示例提示')
  assert.ok(Math.abs((await mysql.boundingBox()).y - topDefault) < 2, '解析成功后弹窗顶边不变')
  const mysqlLongName = '订单核心库-只读分析-华东一区-财务对账专用连接名称很长很长'
  await mysql.getByLabel(/^连接名称/).fill(mysqlLongName)
  await page.waitForTimeout(30)
  assert.equal(await importStatus.innerText(), '', '手动修改字段后上次解析提示清空')
  assert.ok(Math.abs(await height(importStatus) - 18) <= 1, '清空提示后状态槽仍 18 高')
  assert.ok(Math.abs((await mysql.boundingBox()).y - topDefault) < 2, '清空提示不移动弹窗顶边')
  assert.equal(await mysql.getByLabel(/^连接名称/).getAttribute('title'), mysqlLongName, '输入框长值同步 title')
  assert.equal(await mysql.getByLabel('权限', { exact: true }).getAttribute('title'), '未设置 · 只读', '下拉框 title 为当前选项')
  await mysql.locator('.db-form-grid input[type=password]').fill('secret')
  assert.equal(await mysql.locator('.db-form-grid input[type=password]').getAttribute('title'), null, '密码不写 title')
  // 长值失败：单行 ≤120 且优先保留 user@host 段。
  await mysql.getByLabel(/^主机地址/).fill('db-fail')
  await mysql.getByLabel(/^用户名/).fill('app_ro')
  await mysql.getByRole('button', { name: '测试连接', exact: true }).click()
  await mysql.locator('.db-connection-result.db-connection-error').waitFor()
  await page.screenshot({ path: resolve(out, 'mysql-v5-fail-long.png'), animations: 'disabled' })
  const failText = await mysql.locator('.db-connection-result').innerText()
  assert.ok(failText.includes("'app_ro'@'10.20.3.18'"), `失败截断保留 user@host（实际：${failText}）`)
  assert.ok(await mysql.locator('.db-connection-result-text').evaluate(node => node.scrollWidth <= node.clientWidth + 1), '失败结果单行可完整显示定位段，不被省略号吃掉')
  const failTitle = await mysql.locator('.db-connection-result').getAttribute('title')
  assert.ok(failTitle.includes("'app_ro'@'10.20.3.18'"), '失败 title 保留 user@host 全段')
  assert.ok(failTitle.length <= 121, `失败文案 ≤120+…（实际 ${failTitle.length}）`)
  // 容器查询：视口仍 760，只把工作台压到 430，弹框仍收进 430 面板并切窄栏布局。
  await page.evaluate(() => window.fixture.setWidth(430))
  await page.waitForTimeout(120)
  const owner = await page.locator('.db-workbench[data-instance="main"]').boundingBox()
  const compact = await mysql.boundingBox()
  await page.screenshot({ path: resolve(out, 'mysql-v5-container-430.png'), animations: 'disabled' })
  assert.ok(compact.width <= 407, `430 面板内弹窗宽 ≤406（实际 ${compact.width}）`)
  assert.ok(compact.x >= owner.x - 1 && compact.x + compact.width <= owner.x + owner.width + 1, '弹窗不越出所属工作台')
  const stageBox = await page.locator('.db-modal-stage').boundingBox()
  const backdropBox = await page.locator('.db-modal-backdrop').boundingBox()
  for (const box of [stageBox, backdropBox]) {
    assert.ok(Math.abs(box.x - owner.x) <= 1 && Math.abs(box.width - owner.width) <= 1, '遮罩与定位盒都只覆盖所属工作台')
  }
  const narrowHost = await mysql.locator('.db-form-endpoint > .db-form-label').first().boundingBox()
  const narrowPort = await mysql.locator('.db-form-endpoint > .db-port').boundingBox()
  const narrowKey = await mysql.locator('.db-form-endpoint > .db-form-key').boundingBox()
  assert.ok(narrowHost.y < narrowPort.y && Math.abs(narrowPort.y - narrowKey.y) < 2 && narrowKey.x > narrowPort.x, '430 容器内主机整行、端口+库同排')
  const narrowCard = await mysql.locator('.db-form-card').evaluate(node => { const s = getComputedStyle(node); return { pl: s.paddingLeft, pr: s.paddingRight } })
  assert.deepEqual(narrowCard, { pl: '16px', pr: '10px' }, '窄栏卡片左 16；右 10 = 16 - 6 抵消滚动条槽')
  const narrowGrid = await mysql.locator('.db-form-grid').boundingBox()
  const narrowSubmit = await mysql.locator('.db-dialog-submit').boundingBox()
  const narrowTest = await mysql.getByRole('button', { name: '测试连接', exact: true }).boundingBox()
  assert.ok(Math.abs((narrowGrid.x + narrowGrid.width) - (narrowSubmit.x + narrowSubmit.width)) <= 1, '窄栏表单内容右缘仍与底栏主按钮对齐')
  assert.ok(narrowTest.width <= 60 && Math.abs(narrowTest.x + 4 - narrowGrid.x) <= 1.5, '窄栏测试键仍保持紧凑并与内容左缘对齐')
  // 宿主左侧会话不受影响：面板外的按钮可点、输入框可聚焦输入，Esc 不关弹窗。
  await page.locator('#host-probe').click()
  assert.equal(await page.evaluate(() => window.fixture.hostClicks), 1, '面板外宿主按钮可点击')
  const hostInput = page.locator('#host-chat-input')
  await hostInput.focus()
  await page.keyboard.type('hi')
  await page.keyboard.press('Escape')
  assert.equal(await hostInput.inputValue(), 'hi', '焦点落在宿主区域时输入不被抢走')
  assert.equal(await mysql.isVisible(), true, '宿主区域按 Esc 不关闭插件弹窗')
  // 工作台不可见时弹框自清：隐藏面板再恢复，不应复活。
  await page.evaluate(() => { document.querySelector('[data-instance="main"]').style.display = 'none' })
  await page.waitForTimeout(80)
  assert.equal(await page.locator('.db-connection-dialog').count(), 0, '工作台隐藏后弹框不悬空')
  await page.evaluate(() => { document.querySelector('[data-instance="main"]').style.display = '' })
  await page.waitForTimeout(80)
  // ≤359：凭证与开关回落到单列。
  await page.evaluate(() => window.fixture.setWidth('100%'))
  await page.setViewportSize({ width: 360, height: 780 })
  const mysql360 = await openForm()
  await mysql360.getByRole('button', { name: 'MySQL', exact: true }).first().click()
  await mysql360.getByLabel('导入命令', { exact: true }).waitFor()
  await page.screenshot({ path: resolve(out, 'mysql-v5-359.png'), animations: 'disabled' })
  const credentialBoxes = await mysql360.locator('.db-form-credentials > .db-form-label').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width } }))
  assert.ok(credentialBoxes.length === 2 && credentialBoxes[1].y > credentialBoxes[0].y + 20 && Math.abs(credentialBoxes[0].width - credentialBoxes[1].width) < 2, '≤359 用户名/密码回落单列')
  const checksBox = await mysql360.locator('.db-form-checks').boundingBox()
  assert.ok(checksBox.x <= credentialBoxes[0].x + 1 && checksBox.width >= credentialBoxes[0].width - 1, '≤359 记住密码整行回落')
  assert.equal(await mysql360.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, '≤359 无横向溢出')
  await page.setViewportSize({ width: 760, height: 780 })
  checks.push('MySQL 两行自增命令、常驻状态槽、600/容器窄栏几何、宿主隔离与失败保 user@host')

  await mysql360.getByRole('button', { name: '关闭连接窗口' }).click()
  const pickForm = await openForm()
  assert.equal(await pickForm.getByRole('button', { name: '从 Navicat 导入', exact: true }).count(), 0, '入口不再写死从 Navicat 导入')
  const importEntry = pickForm.getByRole('button', { name: '从其它数据源导入', exact: true })
  await importEntry.waitFor()
  await importEntry.click()
  const picker = page.getByRole('dialog', { name: '从其它数据源导入' })
  await picker.waitFor()
  await page.screenshot({ path: resolve(out, 'import-source-picker.png'), animations: 'disabled' })
  assert.equal(await picker.locator('.db-dialog-body > p').count(), 1, '来源选择页只有一行引导，不放解释正文')
  assert.equal(await picker.locator('.db-dialog-body > p').innerText(), '选择要导入的来源', '来源选择引导文案')
  const sourceRows = picker.getByRole('group', { name: '导入来源' }).getByRole('button')
  assert.equal(await sourceRows.count(), 3, '来源选择列 Navicat、DBeaver 与配置文件三行')
  assert.equal(await sourceRows.nth(0).getAttribute('aria-label'), '从 Navicat 导入', '第一行是 Navicat')
  assert.equal(await sourceRows.nth(1).getAttribute('aria-label'), '从 DBeaver 导入', '第二行是 DBeaver')
  assert.equal(await sourceRows.nth(2).getAttribute('aria-label'), '从配置文件导入', '第三行是配置文件')
  assert.equal(await sourceRows.nth(2).getByText('读取本机配置文件或 Nacos 配置', { exact: true }).count(), 1, '配置文件行带说明')
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '从 Navicat 导入')
  await sourceRows.nth(0).click()
  const navDialog = page.getByRole('dialog', { name: '从 Navicat 导入数据库连接与查询' })
  await navDialog.getByText('dev-order-mysql', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.fixture.scanCalls.navicat), 1, '首次进入 Navicat 扫描一次')
  await navDialog.getByRole('button', { name: '返回选择导入来源' }).click()
  await picker.waitFor()
  await picker.getByRole('button', { name: '从 Navicat 导入', exact: true }).click()
  await navDialog.getByText('dev-order-mysql', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.fixture.scanCalls.navicat), 1, '返回再进入不重复扫描')
  await navDialog.getByRole('button', { name: '返回选择导入来源' }).click()
  await picker.getByRole('button', { name: '从 DBeaver 导入', exact: true }).click()
  const dbeaverDialog = page.getByRole('dialog', { name: '从 DBeaver 导入数据库连接' })
  await dbeaverDialog.getByText('app-pg', { exact: true }).waitFor()
  assert.equal(await dbeaverDialog.locator('.db-nav-expand').count(), 0, 'DBeaver 明细没有查询展开区')
  assert.equal(await dbeaverDialog.getByText('查询', { exact: true }).count(), 0, 'DBeaver 明细不出现查询条目')
  assert.equal(await dbeaverDialog.getByLabel('搜索 DBeaver 项').getAttribute('placeholder'), '搜索连接、主机或用户', 'DBeaver 搜索不提示 SQL')
  assert.equal(await dbeaverDialog.getByRole('button', { name: '返回选择导入来源' }).count(), 1, 'DBeaver 明细可返回来源选择')
  await page.screenshot({ path: resolve(out, 'import-source-dbeaver.png'), animations: 'disabled' })
  await dbeaverDialog.getByRole('button', { name: '取消', exact: true }).click()
  await dbeaverDialog.waitFor({ state: 'detached' })
  await page.evaluate(() => window.fixture.openImport(false))
  const configPicker = page.getByRole('dialog', { name: '从其它数据源导入' })
  await configPicker.getByRole('button', { name: '从配置文件导入', exact: true }).click()
  const configDialog = page.getByRole('dialog', { name: '从配置文件导入' })
  await configDialog.waitFor()
  assert.equal(await configDialog.getByRole('tab', { name: '本地文件', exact: true }).getAttribute('aria-selected'), 'true', '配置导入默认本地文件页签')
  assert.equal(await configDialog.getByRole('tab', { name: 'Nacos 配置', exact: true }).count(), 1, '配置导入提供 Nacos 配置页签')
  assert.equal(await configDialog.getByRole('button', { name: '返回选择导入来源' }).count(), 1, '配置导入可返回来源选择')
  assert.equal(await configDialog.getByLabel('新连接环境').inputValue(), 'unset', '新连接环境默认未设置')
  const localYaml = `spring:\n  datasource:\n    url: jdbc:postgresql://pg.example.test:5432/app\n    username: pg\n    dynamic:\n      datasource:\n        orders:\n          url: jdbc:mysql://mysql.example.test:3306/orders?useSSL=false\n          username: orders_app\n        used:\n          url: jdbc:mysql://used.example.test:3306/used\n          username: u\n`
  await configDialog.locator('input[type=file]').setInputFiles([
    { name: 'application-demo.yml', mimeType: 'text/yaml', buffer: Buffer.from(localYaml) },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('ignored') },
  ])
  await configDialog.locator('.db-cfg-summary').waitFor()
  assert.equal(await configDialog.locator('.db-cfg-summary').innerText(), '已读取 1 个文件，识别 3 条候选：可导入 1、已存在 1、不支持 1。', '本地文件预览汇总状态')
  assert.equal(await configDialog.getByRole('alert').innerText(), 'notes.txt：仅支持 .yml / .yaml / .properties / .json 文件。', '非配置文件给出明确问题')
  assert.equal(await configDialog.getByText('不支持', { exact: true }).count(), 1, '不支持的方言显示不支持徽标')
  assert.equal(await configDialog.getByText('已存在', { exact: true }).count(), 1, '已存在连接显示已存在徽标')
  assert.equal(await configDialog.getByRole('checkbox', { name: 'used', exact: true }).isDisabled(), true, '已存在候选不可勾选')
  await configDialog.getByRole('checkbox', { name: 'orders', exact: true }).click()
  await configDialog.getByLabel('新连接环境').selectOption('sit')
  await configDialog.getByRole('button', { name: '导入所选（1）', exact: true }).click()
  await configDialog.getByText('新增 1 条连接。', { exact: true }).waitFor()
  const localImported = await page.evaluate(() => window.fixture.lastImport)
  assert.equal(localImported.length, 1, '本地文件仅提交勾选的候选')
  assert.equal(localImported[0].name, 'orders', '本地文件候选名称')
  assert.equal(localImported[0].environment, 'sit', '提交携带环境')
  assert.equal(localImported[0].host, 'mysql.example.test', '本地文件候选主机')
  assert.equal('password' in localImported[0], false, '配置导入不携带密码')
  await configDialog.getByRole('button', { name: '完成', exact: true }).click()
  await configDialog.waitFor({ state: 'detached' })
  checks.push('配置文件导入：第三来源、环境默认未设置、本地多文件校验、状态徽标与批量离线登记')

  await page.evaluate(() => window.fixture.openImport(false))
  const nacosPicker = page.getByRole('dialog', { name: '从其它数据源导入' })
  await nacosPicker.getByRole('button', { name: '从配置文件导入', exact: true }).click()
  const nacosDialog = page.getByRole('dialog', { name: '从配置文件导入' })
  await nacosDialog.getByRole('tab', { name: 'Nacos 配置', exact: true }).click()
  await nacosDialog.getByText('application-demo.yml', { exact: true }).waitFor()
  await nacosDialog.getByText('已载入 3 条，最多 200 条', { exact: true }).waitFor()
  assert.equal(await nacosDialog.getByLabel('Nacos 连接').inputValue(), 'nacos-1', 'Nacos 配置默认使用首个已连接 Nacos')
  assert.equal(await nacosDialog.getByLabel('Namespace').inputValue(), 'demo-ns', 'Namespace 默认沿用连接当前命名空间')
  assert.equal(await nacosDialog.getByText('ORDER_GROUP', { exact: true }).count(), 1, '分组树列出手动分组')
  assert.equal(await nacosDialog.getByRole('button', { name: '展开分组 ORDER_GROUP' }).count(), 1, '未展开分组可展开')
  await nacosDialog.getByRole('checkbox', { name: '选择 application-demo.yml', exact: true }).click()
  await nacosDialog.getByRole('button', { name: '识别所选配置（1）', exact: true }).click()
  await nacosDialog.getByText('orders', { exact: true }).waitFor()
  const nacosPreview = await page.evaluate(() => window.fixture.lastPreview)
  assert.equal(nacosPreview.namespaceId, 'demo-ns', 'Nacos 预览携带命名空间')
  assert.deepEqual(nacosPreview.targets, [{ group: 'DEFAULT_GROUP', dataIds: ['application-demo.yml'] }], 'Nacos 预览只读取勾选的 Data ID')
  assert.equal(await nacosDialog.getByRole('button', { name: '填入新建连接', exact: true }).count(), 1, 'Nacos MySQL 候选可填入新建连接')
  assert.equal(await nacosDialog.getByText('可导入', { exact: true }).count(), 1, 'Nacos 预览显示可导入徽标')
  await nacosDialog.getByRole('checkbox', { name: 'orders', exact: true }).click()
  await nacosDialog.getByRole('button', { name: '导入所选（1）', exact: true }).click()
  await nacosDialog.getByText('新增 1 条连接。', { exact: true }).waitFor()
  const nacosImported = await page.evaluate(() => window.fixture.lastImport)
  assert.equal(nacosImported.length, 1, 'Nacos 批量提交一条')
  assert.equal(nacosImported[0].dialect, 'mysql', 'Nacos 候选方言')
  assert.equal(nacosImported[0].host, '10.0.0.8', 'Nacos 候选主机')
  assert.equal('password' in nacosImported[0], false, 'Nacos 批量导入不携带密码')
  await nacosDialog.getByRole('button', { name: '完成', exact: true }).click()
  await nacosDialog.waitFor({ state: 'detached' })
  checks.push('Nacos 配置导入：连接/命名空间默认、分组树勾选 Data ID、只读所选预览与批量登记')

  await page.evaluate(() => window.fixture.openImport(false))
  const prefillPicker = page.getByRole('dialog', { name: '从其它数据源导入' })
  await prefillPicker.getByRole('button', { name: '从配置文件导入', exact: true }).click()
  const prefillDialog = page.getByRole('dialog', { name: '从配置文件导入' })
  await prefillDialog.getByRole('tab', { name: 'Nacos 配置', exact: true }).click()
  await prefillDialog.getByText('application-demo.yml', { exact: true }).waitFor()
  await prefillDialog.getByRole('checkbox', { name: '选择 application-demo.yml', exact: true }).click()
  await prefillDialog.getByRole('button', { name: '识别所选配置（1）', exact: true }).click()
  await prefillDialog.getByRole('button', { name: '填入新建连接', exact: true }).click()
  const prefilledForm = page.getByRole('dialog', { name: '新建数据库连接' })
  await prefilledForm.waitFor()
  const discoveryCall = await page.evaluate(() => window.fixture.lastDiscovery)
  assert.equal(discoveryCall.namespaceId, 'demo-ns', '单条预填按命名空间读取')
  assert.deepEqual(discoveryCall.dataIds, ['application-demo.yml'], '单条预填只读该 Data ID')
  assert.equal(await prefilledForm.getByLabel(/^主机地址/).inputValue(), '10.0.0.8', '单条预填回填主机')
  assert.equal(await prefilledForm.getByLabel(/^用户名/).inputValue(), 'app', '单条预填回填用户名')
  assert.equal(await prefilledForm.locator('input[type=password]').inputValue(), 'from-config', '单条预填可带入密码')
  await prefilledForm.getByRole('button', { name: '取消', exact: true }).click()
  const discardDialog = page.getByRole('dialog', { name: '放弃连接修改' })
  await discardDialog.waitFor()
  await discardDialog.getByRole('button', { name: '放弃修改', exact: true }).click()
  await prefilledForm.waitFor({ state: 'detached' })
  checks.push('Nacos 单条「填入新建连接」：只读单 Data ID 并预填主机/用户名/密码')

  await page.evaluate(() => window.fixture.openImport(true))
  const legacyPicker = page.getByRole('dialog', { name: '从其它数据源导入' })
  await legacyPicker.getByRole('button', { name: '从 DBeaver 导入', exact: true }).click()
  const legacyDialog = page.getByRole('dialog', { name: '从 DBeaver 导入数据库连接' })
  await legacyDialog.getByText('当前版本不支持从 DBeaver 导入。').waitFor()
  await legacyDialog.getByRole('button', { name: '取消', exact: true }).click()
  await page.evaluate(() => window.fixture.openImport(true))
  const legacyPickerConfig = page.getByRole('dialog', { name: '从其它数据源导入' })
  await legacyPickerConfig.getByRole('button', { name: '从配置文件导入', exact: true }).click()
  const legacyConfig = page.getByRole('dialog', { name: '从配置文件导入' })
  await legacyConfig.getByText('当前版本不支持从配置文件导入。').waitFor()
  await legacyConfig.getByRole('button', { name: '取消', exact: true }).click()
  checks.push('从其它数据源导入：入口文案、三步来源选择（焦点落首行）、返回缓存扫描、DBeaver 无查询区与旧宿主兜底')

  assert.deepEqual(errors, [], '没有页面异常')
  console.log(`connection-form acceptance: PASS\n- ${checks.join('\n- ')}\nscreenshots: ${out}`)
} finally {
  await browser.close()
  server.close()
}
