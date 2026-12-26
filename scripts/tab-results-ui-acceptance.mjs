import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const directory = resolve('artifacts/ui/tab-results')
await mkdir(directory, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SqlObjectTab } from './src/client/sql/workspace-bindings.tsx'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { TabHost, useTabUsage } from './src/client/workspace/tab-host.tsx'
import { useWorkspaceNavigation } from './src/client/workspace/source/workspace-navigation.ts'
import { WorkspaceTabs } from './src/client/workspace/parts/layout/workspace-tabs.tsx'
import './src/client/style.css'
const probe = window.probe = { calls: [], hold: false, waiting: [], records:new Map() }
const largePayload='x'.repeat(33*1024*1024)
function OtherConnection({ large }) {
  useTabUsage(large ? largePayload : '')
  return <div>其他连接</div>
}
const bridge = { mode: 'host', tables: () => [],executions:async(_action,input)=>probe.records.get(input.executionId),
  catalog: async (_c, input) => ({ items: [], columns: [{ name: 'id', type: 'int' }], indexes: { values: [] }, kind: 'table' }),
  maintenance: async () => ({ canEnable: false, reason: 'fixture readonly', columns: [], identityColumns: [], primaryKeys: [], resultPrimaryKeys: [] }),
  execute: async (connection, sql, signal) => {
    const call = { sql, generation: connection.generation, signal }; probe.calls.push(call)
    const reply = () => {const executionId='execution-'+(probe.calls.indexOf(call)+1);const payload={executionId,columns:['id'],rows:[[String(probe.calls.indexOf(call)+1)]],elapsedMs:1,truncated:false};probe.records.set(executionId,{generation:connection.generation,resultEnvelope:{payload}});return payload}
    if (probe.hold) return new Promise(resolve => probe.waiting.push(() => resolve(reply())))
    return reply()
  },
}
bridge.browse = (connection, input, signal) => bridge.execute(connection, 'SELECT * FROM demo' + (input.filterSql ? ' WHERE ' + input.filterSql : ''), signal)
const cache = new SchemaCache(bridge.catalog)
const objectTab = { id: 'object', kind: 'object', name: 'demo', schema: 'app', objectKind: 'table', ownerConnectionId: 'fixture' }
function App() {
  const navigation = useWorkspaceNavigation()
  const [large, setLarge] = useState(false)
  useEffect(() => {
    navigation.setTabs([
      { id: 'home', kind: 'objects', name: '总览', ownerConnectionId: 'fixture' },
      objectTab,
      { id: 'sql', kind: 'sql', name: '查询', ownerConnectionId: 'fixture' },
      { id: 'other', kind: 'objects', name: '其他连接', ownerConnectionId: 'other' },
    ])
    navigation.setActive('object')
  }, [])
  probe.evict = () => { setLarge(true); navigation.setActive('other') }
  probe.switchAway = () => navigation.setActive('other')
  probe.switchBack = () => { setLarge(false); navigation.setActive('sql') }
  const [generation, setGeneration] = useState('g1')
  const [health,setHealth]=useState('ready')
  probe.degrade=()=>setHealth('degraded')
  probe.repair=()=>setHealth('ready')
  probe.offline=()=>setHealth('offline')
  const [sql, setSql] = useState('SELECT id FROM demo')
  probe.reconnect = () => setGeneration(value => value === 'g1' ? 'g2' : 'g1')
  probe.close = () => navigation.close('object')
  probe.reopen = () => navigation.open(objectTab)
  const connection = { id: 'fixture', generation, dialect: new URLSearchParams(location.search).get('source'), health, resources:[{id:'catalog',epoch:1,state:health}], live: health !== 'offline', name: 'Fixture', environment: 'sit', database: 'app' }
  return <>
    <WorkspaceTabs tabs={navigation.tabs.map(item => ({ id: item.id, label: item.id === 'object' ? '表数据' : item.name }))} active={navigation.active} onActivate={navigation.setActive} />
    <TabHost tabs={navigation.tabs} active={navigation.active} navigation={navigation}
      revision={JSON.stringify([large, generation, health, sql])}
      renderTab={(item, active) => item.id === 'object'
      ? <SqlObjectTab tab={item} host={bridge} connection={connection} cache={cache} active={active} navigation={navigation} setStatus={() => {}} />
      : item.id === 'sql' ? <SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={cache} initialSql={sql} tabId="sql" active={active} onSql={setSql} onSchemaChange={() => {}} onSavedExperience={() => {}} onStatus={() => {}} />
      : item.id === 'other' ? <OtherConnection large={large} /> : <div>总览内容</div>} />
  </>
}
createRoot(document.getElementById('app')).render(<App />)
` }, bundle: true, format: 'esm', outdir: directory, entryNames: 'fixture' })
await writeFile(resolve(directory, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style><div id="app" class="db-workbench"></div><script type="module" src="/fixture.js"></script>')
const server = createServer(async (request, response) => {
  const file = request.url === '/fixture.js' ? 'fixture.js' : request.url === '/fixture.css' ? 'fixture.css' : 'index.html'
  response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  response.end(await readFile(resolve(directory, file)))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
let browser
const findings = [], errors = []
try {
  browser = await launchBrowser({ headless: true })
  for (const source of ['mysql', 'oracle', 'oceanbase-oracle']) {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
    await page.goto(`http://127.0.0.1:${server.address().port}/?source=${source}`)
    const tab = name => page.getByRole('tab', { name, exact: true })
    const calls = () => page.evaluate(() => window.probe.calls.length)
    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    await page.waitForFunction(() => window.probe?.calls.length === 1)
    await page.getByRole('button', { name: '刷新', exact: true }).waitFor()
    for (let i = 0; i < 3; ++i) { await tab('总览').click(); await tab('表数据').click() }
    await settle()
    assert.equal(await calls(), 1, 'reactivating a table must preserve the fetched result')
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => window.probe.calls.length === 2)
    await page.getByRole('button', { name: '字段', exact: true }).click()
    await page.getByRole('button', { name: '建表语句', exact: true }).click()
    const goBack = page.getByRole('button', { name: '返回上一页', exact: true })
    assert.equal(await goBack.isDisabled(), true, '页面内子页签切换不能写入返回历史')
    await page.getByRole('button', { name: '字段', exact: true }).click()
    await page.getByRole('button', { name: '数据', exact: true }).click()
    assert.equal(await calls(), 2, 'table sub-tabs must not rerun the query')
    await page.evaluate(() => { window.probe.hold = true })
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => window.probe.waiting.length === 1)
    await tab('总览').click()
    assert.equal(await page.evaluate(() => window.probe.calls.at(-1).signal.aborted), false, 'hiding a table must not cancel its query')
    await page.evaluate(() => { window.probe.hold = false; window.probe.waiting.shift()() })
    await tab('表数据').click()
    await page.locator('.db-object-tab .db-grid tbody').getByText('3', { exact: true }).waitFor()
    assert.equal(await calls(), 3)
    await tab('查询').click()
    await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('4', { exact: true }).waitFor()
    await tab('表数据').click(); await tab('查询').click()
    assert.equal(await calls(), 4, 'SQL tab switches must not replay the query')
    await page.evaluate(()=>window.probe.switchAway());await settle()
    await page.locator('.db-tab-slot:not([hidden])').getByText('其他连接',{exact:true}).waitFor()
    await page.evaluate(()=>window.probe.switchBack());await settle()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('4',{exact:true}).waitFor()
    assert.equal(await calls(),4,'connection switching retains completed SQL results without dispatch')
    await page.evaluate(()=>window.probe.evict());await settle()
    await page.waitForFunction(()=>document.querySelectorAll('.db-sql-tab').length===0)
    await page.evaluate(()=>window.probe.switchBack());await settle()
    await tab('查询').click()
    await page.getByText('结果已释放；请重新执行该语句。', { exact: true }).waitFor()
    assert.equal(await calls(),4,'eviction retains the manual draft without replaying SQL')
    assert.match(await page.locator('.db-sql-tab .cm-content').innerText(), /SELECT id FROM demo/)
    await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('5', { exact: true }).waitFor()
    const editorText=await page.locator('.db-sql-tab .cm-content').innerText()
    await page.evaluate(()=>window.probe.degrade());await settle()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('5',{exact:true}).waitFor()
    assert.equal(await page.locator('.db-sql-tab .cm-content').innerText(),editorText)
    await page.evaluate(()=>window.probe.offline());await settle()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('5',{exact:true}).waitFor()
    assert.equal(await page.locator('.db-sql-tab .cm-content').innerText(),editorText)
    await page.evaluate(()=>window.probe.repair());await settle()
    assert.equal(await calls(),5,'local resource recovery must preserve results and never execute SQL')
    assert.equal(await page.getByText(/的结果仅供查看/).count(), 0, 'visibility must not invalidate SQL execution identity')
    await page.evaluate(() => { window.probe.hold = true })
    await page.getByRole('button', { name: '运行', exact: true }).first().click()
    await page.waitForFunction(() => window.probe.waiting.length === 1)
    await tab('总览').click()
    await page.evaluate(()=>window.probe.switchAway());await settle()
    assert.equal(await page.evaluate(() => window.probe.calls.at(-1).signal.aborted), false, 'hiding SQL must not cancel execution')
    await page.evaluate(() => { window.probe.hold = false; window.probe.waiting.shift()() })
    await page.evaluate(()=>window.probe.switchBack());await settle()
    await tab('查询').click()
    await page.locator('.db-sql-tab .db-grid tbody').getByText('6', { exact: true }).waitFor().catch(async error => {
      console.error(await page.locator('body').innerText(), await page.evaluate(() => window.probe.calls.map(call => [call.sql, call.signal?.aborted])))
      throw error
    })
    assert.equal(await calls(), 6)
    await page.evaluate(() => window.probe.reconnect())
    await page.getByText(/的结果仅供查看/).waitFor()
    await settle();assert.equal(await calls(),6,'generation changes keep history without automatically executing SQL')
    await tab('表数据').click()
    const refresh = page.getByRole('button', { name: '刷新', exact: true })
    await refresh.waitFor()
    await page.waitForFunction(() => {
      const refresh = document.querySelector('.db-tab-slot:not([hidden]) button[aria-label="刷新"]')
      return refresh && !refresh.disabled
    })
    await page.evaluate(() => { window.probe.hold = true })
    await refresh.click()
    await page.waitForFunction(() => window.probe.waiting.length === 1)
    await page.evaluate(() => window.probe.close())
    await settle()
    assert.equal(await page.evaluate(() => window.probe.calls.at(-1).signal.aborted), true, 'closing still cancels owned work')
    await page.evaluate(() => { window.probe.hold = false; window.probe.reopen() })
    await page.waitForFunction(() => window.probe.calls.at(-1).generation === 'g2' && !window.probe.calls.at(-1).signal.aborted)
    await page.evaluate(() => window.probe.waiting.shift()())
    const reopenedResult = String(await calls())
    await page.locator('.db-object-tab .db-grid tbody').getByText(reopenedResult, { exact: true }).waitFor()
    findings.push({ source, status: 'PASS', checks: ['table tab preservation', 'explicit refresh', 'object sub-tabs do not add back history', 'hidden table completion', 'SQL result identity', 'local recovery preserves editor and result', 'cross-connection completed and in-flight result preservation', '32 MiB eviction preserves manual drafts, releases results and requires explicit rerun', 'hidden SQL completion', 'generation invalidation', 'close cancels owned work; reopen ignores late result'] })
    await page.close()
  }
  assert.deepEqual(errors, [])
  await writeFile(resolve(directory, 'acceptance.json'), JSON.stringify({ status: 'PASS', findings, errors }, null, 2))
  console.log(JSON.stringify({ status: 'PASS', findings }))
} finally {
  await browser?.close()
  await new Promise(done => server.close(done))
}
