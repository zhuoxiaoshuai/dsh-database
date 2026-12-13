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
import {clientModules} from './src/client/data-sources/registry.ts';
import {useWorkbenchTheme} from './src/client/workspace/parts/theme/use-workbench-theme.ts';
import {setWorkbenchTheme} from './src/client/workspace/parts/theme/workbench-theme.ts';
import './src/client/style.css';
const versions={mysql:'8.0.36-0ubuntu0.22.04.1',oracle:'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production','oceanbase-oracle':'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production','oceanbase-mysql':'5.7.25-OceanBase_CE-v4.2.1.4',postgresql:'PostgreSQL 16.2 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.2.0, 64-bit',sqlserver:'Microsoft SQL Server 2022 (RTM-CU12) (KB5033663) - 16.0.4085.2 (X64)\\n\\tDec  4 2023 14:19:16\\n\\tCopyright (C) 2020 Microsoft Corporation\\n\\tStandard Edition (64-bit) on Linux',sqlite:'3.45.1',redis:'Redis 7.2.4',kafka:'Kafka',nacos:'2.4.3 API'};
const bridge={testConnection:async body=>{window.fixture.lastBody=body;return {version:versions[body.dialect]??'1.0.0',elapsedMs:12}},startConnection:async()=>({kind:'starting',telemetry:[]}),connect:async()=>({id:'x'}),catalog:async()=>({items:[]}),browse:async()=>({columns:[],rows:[]}),pickSqliteFile:async({mode})=>({path:mode==='new'?'D:\\\\data\\\\created.db':'D:\\\\data\\\\picked.db'})};
const editingConnection={id:'edit-1',name:'订单库',dialect:'sqlserver',environment:'sit',live:false,health:'idle',hasPassword:true,hasCa:false,settings:{dialect:'sqlserver',host:'10.0.0.8',port:1433,database:'app',username:'sa',encrypt:true,trustServerCertificate:true}};
function App(){
  const theme=useWorkbenchTheme();const [form,setForm]=useState(false);const [editing,setEditing]=useState(null);const [epoch,setEpoch]=useState(0);
  window.fixture={lastBody:null,open:()=>{setEditing(null);setEpoch(value=>value+1);setForm(true)},openEditing:()=>{setEditing(editingConnection);setEpoch(value=>value+1);setForm(true)},setTheme:setWorkbenchTheme,dialects:clientModules.ids().map(id=>({id,name:clientModules.get(id).connection.displayName}))};
  return <div className={'db-workbench'+(theme.dark?' db-dark':'')} {...theme.attributes} style={theme.style} data-instance="main">
    {form&&<ConnectionForm key={epoch} bridge={bridge} passwordStorage editing={editing??undefined} onClose={()=>setForm(false)} onConnected={()=>{}}/>}
  </div>;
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
  for (const { name } of dialects) {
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
    // 导入命令固定在卡片首行（最常用入口），高级设置里不再重复出现。
    const importBox = dialog.locator('.db-form-card > .db-form-import')
    if (await importBox.count()) {
      assert.ok((await y(importBox)) < (await y(dialog.getByLabel(/^连接名称/))), `${name}: 导入框位于表单最上方`)
      assert.equal(await dialog.getByText('导入命令', { exact: true }).count(), 1, `${name}: 导入行标签统一叫「导入命令」`)
      assert.equal(await dialog.getByText('连接串', { exact: true }).count(), 0, `${name}: 不再出现「连接串」字样`)
      assert.equal(await dialog.locator('.db-form-details .db-form-import').count(), 0, `${name}: 高级设置里不重复导入框`)
    }
    // 必填字段必须排在可选字段之前（通用头部「连接名称/权限」不参与排序）：必填就是完成连接的最短路径。
    const labelTexts = (await dialog.locator('.db-form-grid > .db-form-label').evaluateAll(nodes => nodes.map(node => node.textContent || ''))).slice(2)
    const requiredAt = labelTexts.map((text, index) => (text.includes('· 必填') ? index : -1)).filter(index => index >= 0)
    const optionalAt = labelTexts.map((text, index) => (text.includes('· 可选') ? index : -1)).filter(index => index >= 0)
    if (requiredAt.length && optionalAt.length) assert.ok(Math.max(...requiredAt) < Math.min(...optionalAt), `${name}: 必填字段都排在可选字段前（${labelTexts.join(' | ')}）`)
    // 同一行的两个字段：标签文字基线、输入框顶边都必须对齐（带 ?/后缀 时也不能一高一低）。
    const columnTops = await dialog.locator('.db-form-grid > .db-form-label').evaluateAll(nodes => nodes.slice(0, 2).map(node => {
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
  await dialog.getByLabel('主机地址').fill('127.0.0.1')
  await dialog.getByLabel('数据库 · 必填').fill('master')
  await dialog.getByLabel(/^用户名/).fill('sa')
  await dialog.locator('.db-form-grid input[type=password]').fill('secret')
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
  checks.push('测试连接结果紧跟按钮、位于底栏、同排不折行；版本归一为一行（SQL Server 四行 @@VERSION → 16.0.4085.2）')

  // 折叠区必须汇报已配置条数：收起也要看得见动过什么。展开只向下延伸，弹窗顶边不许跳。
  const topBefore = (await dialog.boundingBox()).y
  await dialog.locator('.db-form-details-summary').click()
  await page.waitForTimeout(80)
  assert.ok(Math.abs((await dialog.boundingBox()).y - topBefore) < 2, '展开高级设置时弹窗顶边固定不动')
  const expanded = await dialog.boundingBox()
  assert.ok(expanded.y >= 0 && expanded.y + expanded.height <= 781, '弹窗被视口高度约束，超出部分在正文内滚动')
  await dialog.getByRole('button', { name: '添加敏感列' }).click()
  await dialog.getByLabel('列名 · 必填').fill('amount')
  await dialog.locator('.db-form-details-summary').click()
  assert.match(await dialog.locator('.db-form-details-summary').innerText(), /敏感列 1/, '折叠标题显示敏感列条数')
  assert.equal(await dialog.getByRole('button', { name: '移除第 1 条敏感列' }).first().isVisible(), false, '收起后规则行不可见')
  await dialog.locator('.db-form-details-summary').click()
  assert.equal(await dialog.getByRole('button', { name: '移除第 1 条敏感列' }).first().isVisible(), true, '展开后一条规则只占一行')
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

  assert.deepEqual(errors, [], '没有页面异常')
  console.log(`connection-form acceptance: PASS\n- ${checks.join('\n- ')}\nscreenshots: ${out}`)
} finally {
  await browser.close()
  server.close()
}
