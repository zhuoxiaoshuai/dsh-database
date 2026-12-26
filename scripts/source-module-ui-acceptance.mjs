import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { sourceFixtureRegistrations } from './source-fixture-registrations.mjs'

const root = resolve('artifacts/ui/source-module')
await mkdir(root, { recursive: true })
const run = await mkdtemp(join(root, 'run-'))
await build({ stdin: { contents: "export { registerDatabase } from './src/host/register.ts'", resolveDir: resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: join(run, 'host.mjs'), plugins: [sourceFixtureRegistrations()] })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
  import React, { useEffect } from 'react'
  import { createRoot } from 'react-dom/client'
  import { startAndWait } from './scripts/lib/start-and-wait.ts'
  import { connectionBridge } from './src/client/connection-bridge.ts'
  import { mockCommandConfig } from './test/fixtures/source-module-client.tsx'
  import { clientModules } from './src/client/data-sources/registry.ts'
  import { clientWorkspaceDescriptor, supportedAllDataSources } from './src/shared/data-sources/registry.ts'
  import { useWorkspaceNavigation } from './src/client/workspace/source/workspace-navigation.ts'
  import { WorkspaceTabs } from './src/client/workspace/parts/layout/workspace-tabs.tsx'
  import { TabHost } from './src/client/workspace/tab-host.tsx'
  import { CommandAiTab, CommandObjectListTab, CommandQueryTab, createCommandQueryTab } from './src/client/workspace/source/source-workspace.tsx'
  import './src/client/style.css'
  const host = connectionBridge('owner', { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) })
  const connection = await startAndWait(host,{ dialect: 'mock-source', name: '模拟连接', environment: 'sit', host: 'fixture', port: 1, username: '', password: '', database: '' })
  window.fixture = { host, connection }
  for (const id of supportedAllDataSources) {
    if (clientModules.get(id).descriptor !== clientWorkspaceDescriptor(id)) throw new Error('Client descriptor differs from Shared: ' + id)
  }
  function FixtureWorkspace() {
    const navigation = useWorkspaceNavigation()
    useEffect(() => {
      navigation.setTabs([{ id: 'objects', kind: 'objects' }, { id: 'ai', kind: 'ai', ownerConnectionId: connection.id }])
      navigation.setActive('objects')
    }, [])
    const config = mockCommandConfig(host, connection)
    const open = (_id, text, binding) => {
      const tab = createCommandQueryTab(navigation, connection, text)
      if (binding) navigation.patchTab(tab.id, current => ({ ...current, binding }))
    }
    const tabs = navigation.tabs.map(tab => ({ id: tab.id, label: tab.kind === 'ai' ? 'AI' : tab.kind === 'objects' ? '对象' : tab.name, pinned: tab.kind !== 'query' }))
    return <div className="db-workbench">
      <WorkspaceTabs tabs={tabs} active={navigation.active} onActivate={navigation.setActive} />
      <TabHost tabs={navigation.tabs} active={navigation.active} navigation={navigation} renderTab={(tab, active) =>
        tab.kind === 'objects' ? <CommandObjectListTab connection={connection} host={host} config={config} active={active}
          overview={(_active, onUse) => <button type="button" onClick={() => onUse('READ item')}>查询对象 item</button>} openCommandQuery={open} />
        : tab.kind === 'ai' ? <CommandAiTab connection={connection} host={host} config={config} createCommandQuery={open} />
        : <CommandQueryTab tab={tab} connection={connection} host={host} config={config} navigation={navigation} active={active} openCommandQuery={open} />
      } />
    </div>
  }
  createRoot(document.getElementById('app')).render(<FixtureWorkspace />)
` }, bundle: true, format: 'esm', outdir: run, entryNames: 'fixture', plugins: [sourceFixtureRegistrations()] })
await writeFile(join(run, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench{height:100%;margin:0}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = join(run, 'home')
const routes = new Map(), tools = new Map(), approvalRequests = []
const { registerDatabase } = await import(pathToFileURL(join(run, 'host.mjs')).href)
const registration = registerDatabase({
  get: name => name === 'approval' ? { request: async input => {
    approvalRequests.push({ toolName: input.toolName, reason: input.reason })
    return 'allowed-once'
  } } : undefined,
  sessions: { get: id => id === 'owner' ? { id } : undefined },
  connection: { admit: req => req.headers.cookie === 'dsh-fixture=1' ? { peer: { principal: { kind: 'owner' } } } : { rejection: 401 } },
  webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  tools: { register: tool => tools.set(tool.name, tool) }, on: () => () => {},
}, pathToFileURL(resolve('test/fixtures/source-module-worker.mjs')))
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname
  if (routes.has(path)) {
    const route = routes.get(path)
    if (route.auth === undefined && req.headers.cookie !== 'dsh-fixture=1') { res.writeHead(401); res.end(); return }
    route.handler(req, res, { principal: { kind: 'owner' } })
    return
  }
  if (path === '/fixture-ai') {
    if (req.headers.cookie !== 'dsh-fixture=1') { res.writeHead(401); res.end(); return }
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    try {
      const args = JSON.parse(Buffer.concat(chunks))
      const result = await tools.get('mock_read').execute(args, { agent: { session: { id: 'owner' } }, callId: 'fixture-ai-call' })
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(result))
    } catch (error) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: error.message })) }
    return
  }
  const file = path === '/fixture.js' ? 'fixture.js' : path === '/fixture.css' ? 'fixture.css' : 'index.html'
  res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  res.end(await readFile(join(run, file)))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  assert.equal((await fetch(`${origin}/plugins/database/connections?conversationId=owner`)).status, 401)
  await page.context().addCookies([{ name: 'dsh-fixture', value: '1', url: origin }])
  await page.goto(origin)
  await page.getByRole('button', { name: '查询对象 item' }).waitFor()
  const explored = await page.evaluate(async () => {
    const { host, connection } = window.fixture
    const { nodes } = await host.explorer(connection, 'list', {})
    return host.explorer(connection, 'read', { ref: nodes[0].ref })
  })
  assert.equal(explored.value, '模拟读取完成')
  await page.getByRole('button', { name: '查询对象 item' }).click()
  await assert.rejects(page.evaluate(async () => window.fixture.host.executeText(window.fixture.connection, 'READ item', { unexpected: 'target' })))
  await page.getByRole('button', { name: '执行', exact: true }).first().click()
  await page.locator('.db-tab-slot:not([hidden])').getByText('模拟读取完成', { exact: true }).waitFor()
  const records = () => page.evaluate(async () => window.fixture.host.executions('execution-list', {}))
  assert.equal((await records()).items.length, 1, 'one manual operation creates one main record')
  assert.equal(approvalRequests.length, 0, 'human operations do not request AI approval')
  const taskTabs = page.getByRole('tablist', { name: '工作区页签' })
  await taskTabs.getByRole('tab', { name: 'AI', exact: true }).click()
  const ai = text => page.evaluate(async text => {
    const connection = window.fixture.connection
    const response = await fetch('/fixture-ai', { method: 'POST', body: JSON.stringify({ connectionId: connection.id, generation: connection.generation, text }) })
    return { status: response.status, body: await response.json() }
  }, text)
  const executed = await ai('READ item')
  assert.equal(executed.status, 200, JSON.stringify(executed.body))
  assert.ok(executed.body.executionId, JSON.stringify(executed.body))
  assert.equal(approvalRequests.length, 0, 'AI 调用默认放行，不再请求审批')
  await page.locator('.db-tab-slot:not([hidden])').getByLabel('模拟源操作').fill('READ other')
  await page.waitForFunction(async () => {
    const { host, connection } = window.fixture
    const body = await host.executions('execution-document-get', { id: connection.id, generation: connection.generation })
    return body.document.text === 'READ other' && body.document.controller === 'user'
  })
  const takeover = await ai('READ item')
  // 失败信封是 JSON 字符串（HTTP 200 + ok:false），断言拒绝语义而不是状态码。
  const takeoverBody = typeof takeover.body === 'string' ? JSON.parse(takeover.body) : takeover.body
  assert.equal(takeoverBody.ok, false, 'human takeover rejects AI publication')
  assert.match(takeoverBody.error, /用户已接管/, 'rejection names the takeover reason')
  await page.getByRole('button', { name: '归还 AI', exact: true }).click()
  await page.waitForFunction(async () => {
    const { host, connection } = window.fixture
    return (await host.executions('execution-document-get', { id: connection.id, generation: connection.generation })).document.controller === 'ai'
  })
  assert.equal((await ai('READ other')).status, 200, 'return-to-AI reuses the same document flow')
  await taskTabs.getByRole('tab', { name: '模拟连接 1', exact: true }).click()
  await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '保存', exact: true }).click()
  const saveDialog = page.getByRole('dialog', { name: '保存到查询' })
  await saveDialog.getByLabel('名称').fill('模拟经验')
  await saveDialog.getByRole('button', { name: '保存', exact: true }).click()
  await saveDialog.getByText('已保存为《模拟经验》').waitFor()
  await saveDialog.getByRole('button', { name: '关闭', exact: true }).last().click()
  const items = await page.evaluate(async () => window.fixture.host.templates('knowledge-search', { connectionId: window.fixture.connection.id, generation: window.fixture.connection.generation }))
  assert.equal(items.items.length, 1)
  assert.equal(items.items[0].sourceId, 'mock-source')
  assert.equal((await records()).items.length, 3, 'knowledge saving and rejected AI publication do not execute')
  await taskTabs.getByRole('tab', { name: '对象', exact: true }).click()
  await page.getByRole('tablist', { name: '对象分类' }).getByRole('tab', { name: '查询', exact: true }).click()
  await page.getByRole('table').getByText('模拟经验', { exact: true }).waitFor()
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '执行', exact: true }).click()
  await page.locator('.db-tab-slot:not([hidden])').getByText('模拟读取完成', { exact: true }).waitFor()
  assert.equal((await records()).items.length, 4, 'knowledge trial uses normal execution and one record')
  for (const width of [420, 768, 1200]) {
    await page.setViewportSize({ width, height: 760 })
    // Wait for ResizeObserver to commit the production layout before choosing its edit tab.
    await page.waitForFunction(() => {
      const editor = document.querySelector('.db-tab-slot:not([hidden]) textarea[aria-label="模拟源操作"]')
      const split = editor?.closest('.db-sql-split')
      if (!split?.clientWidth || !split.clientHeight) return false
      const compact = split.clientWidth < 480 || split.clientHeight < 420
      return split.parentElement?.classList.contains('is-compact-view') === compact
    })
    const editView = page.getByRole('tablist', { name: '编辑与结果', exact: true }).getByRole('tab', { name: '编辑', exact: true })
    if (await editView.isVisible()) await editView.click()
    await page.locator('.db-tab-slot:not([hidden])').getByLabel('模拟源操作').fill('READ item')
    await page.getByRole('button', { name: '执行', exact: true }).first().click()
    await page.locator('.db-tab-slot:not([hidden])').getByText('模拟读取完成', { exact: true }).waitFor()
  }
  assert.equal(approvalRequests.length, 0, '后续 AI 调用同样不触发审批')
  assert.deepEqual(errors, [])
  const report = { status: 'PASS', fixture: 'test-only-source', fixtureAuthorizationScope: 'mock_read -> mock-source (isolated bundle only)', checks: ['authenticated HTTP', 'Shared and Client descriptors', 'explicit mock scope without approval', 'invalid context rejected', 'real ConnectionService and Worker', 'native Explorer', 'TabHost and standard command tabs', 'single record', 'AI document and takeover/return', 'knowledge persistence without execution', 'opening and executing a saved command with single record', '420/768/1200'], pageErrors: errors }
  await writeFile(join(run, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} catch (error) {
  console.error(JSON.stringify({ errors, body: await page.locator('body').innerText() }))
  throw error
} finally {
  await browser.close(); await registration.dispose(); await new Promise(done => server.close(done))
  if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome
}
