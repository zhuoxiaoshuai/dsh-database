import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'
import { SqlTemplateStore } from '../src/host/sql-template-store.ts'
import { KnowledgeService } from '../src/host/knowledge-service.ts'

// 保存弹窗必须打开时就显示“按 SQL 解析 + 最终去重”的名字，且与落盘一致。
const out = resolve('artifacts/ui/knowledge-title')
await mkdir(out, { recursive: true })
const directory = await mkdtemp(resolve(out, 'store-'))
const store = new SqlTemplateStore(directory)
const service = new KnowledgeService(store)
const sourceId = 'mysql'
const connectionId = 'title-conn'
const existingSql = 'SELECT id FROM orders'
await store.publish({ dialect: 'mysql', connectionId, action: 'create', title: '', sql: existingSql })
await store.whenIdle()

await build({
  stdin: {
    resolveDir: resolve('.'),
    loader: 'tsx',
    contents: `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { SqlWorkspaceTab } from './src/client/sql-workspace-tab.tsx'
import './src/client/style.css'
const params = new URLSearchParams(location.search)
const sourceId = params.get('source') || 'mysql'
const connection = { id: params.get('connection'), generation: 'g1', dialect: sourceId, name: 'title', live: true, environment: 'sit', schema: 'app' }
const bridge = {
  mode: 'host', connections: [], tables: () => [],
  catalog: async () => ({ items: [] }),
  execute: async () => ({ columns: [], rows: [], elapsedMs: 1, truncated: false }),
  templates: async (action, body) => {
    const response = await fetch('/api', { method: 'POST', body: JSON.stringify({ sourceId, action, ...body }) })
    const data = await response.json()
    if (!response.ok) throw Error(data.error)
    return data
  },
}
createRoot(document.getElementById('app')).render(
  <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <SqlWorkspaceTab bridge={bridge} connection={connection} schema="app" schemas={['app']} cache={new SchemaCache(bridge.catalog)}
      initialSql={params.get('initial') || ''} tabId="sql:title"
      onStatus={() => {}} onSql={() => {}} onSavedExperience={() => {}} onSavedToLibrary={() => {}} onSchemaChange={() => {}} />
  </div>
)
`,
  },
  bundle: true,
  format: 'esm',
  outfile: resolve(out, 'fixture.js'),
})

const server = createServer(async (request, response) => {
  try {
    if (request.method === 'POST') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const result = await service.dispatch(body.sourceId, body.connectionId, body)
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(result))
      return
    }
    response.setHeader('Content-Type', request.url.startsWith('/fixture.js') ? 'application/javascript' : 'text/html')
    response.end(request.url.startsWith('/fixture.js')
      ? await readFile(resolve(out, 'fixture.js'))
      : '<div id="app"></div><script type="module" src="/fixture.js"></script>')
  } catch (error) {
    response.writeHead(409, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: error.message }))
  }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const browser = await launchBrowser()
const evidence = []
const pageErrors = []

async function open(sql) {
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(`${origin}/?source=${sourceId}&connection=${connectionId}&initial=${encodeURIComponent(sql)}`)
  await page.getByRole('button', { name: '保存到查询' }).waitFor()
  return page
}

const nameInput = page => page.getByRole('dialog').getByLabel('名称', { exact: true })

try {
  // 1) 同名不同正文：打开即预填带序号的解析名，不需要等保存。
  {
    const page = await open('SELECT code FROM orders')
    await page.getByRole('button', { name: '保存到查询' }).click()
    await page.waitForFunction(() => {
      const input = document.querySelector('[role="dialog"] input[aria-label="名称"], [role="dialog"] input')
      return !!input && !!input.value
    })
    assert.equal(await nameInput(page).inputValue(), '查询 orders 2')
    const dialogText = await page.getByRole('dialog').innerText()
    assert.match(dialogText, /查询 orders 2/)
    await page.screenshot({ path: resolve(out, 'prefill.png') })
    evidence.push({ scenario: '保存弹窗打开即预填去重后的解析名', name: await nameInput(page).inputValue(), status: 'PASS' })

    // 2) 手动改名以用户为准，落盘 titleSource=user。
    await nameInput(page).fill('我的订单')
    await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
    await page.getByText('已创建新查询。').waitFor()
    await store.whenIdle()
    const saved = store.list().find(row => !row.archived && row.connectionId === connectionId && row.originalSql === 'SELECT code FROM orders')
    assert.ok(saved, '手动改名的条目已落盘')
    assert.equal(saved.title, '我的订单')
    assert.equal(saved.titleSource, 'user')
    evidence.push({ scenario: '弹窗手动改名覆盖解析名', title: saved.title, titleSource: saved.titleSource, status: 'PASS' })
    await page.close()
  }

  // 3) 连存两次同一句：第二次弹窗预填最终保存后的名字，保存后列表仍只有一条。
  {
    const before = store.search('', 'mysql', connectionId)
    const page = await open('SELECT code FROM orders')
    await page.getByRole('button', { name: '保存到查询' }).click()
    await page.waitForFunction(() => {
      const input = document.querySelector('[role="dialog"] input')
      return !!input && !!input.value
    })
    assert.equal(await nameInput(page).inputValue(), '我的订单')
    assert.match(await page.getByRole('dialog').innerText(), /完全相同的查询/)
    await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click()
    await page.getByText('已合并到已有查询。').waitFor()
    await store.whenIdle()
    const after = store.search('', 'mysql', connectionId)
    assert.equal(after.length, before.length, '同一句再存一次不会新增列表条目')
    assert.equal(new Set(after.map(row => row.title)).size, after.length, '可见列表标题不重复')
    evidence.push({ scenario: '同一句连存两次仍只有一条', before: before.length, after: after.length, titles: after.map(row => row.title).sort(), status: 'PASS' })
    await page.close()
  }

  // 4) 落盘核对：弹窗预填名、最终名称、titleSource 三者一致。
  {
    const disk = JSON.parse(await readFile(store.path, 'utf8'))
    const rows = disk.templates.filter(row => row.connectionId === connectionId && !row.archived)
    assert.deepEqual(rows.map(row => row.title).sort(), ['我的订单', '查询 orders'].sort())
    evidence.push({ scenario: '落盘标题与弹窗一致', rows: rows.map(row => ({ title: row.title, titleSource: row.titleSource })), status: 'PASS' })
  }

  assert.deepEqual(pageErrors, [])
  console.log(JSON.stringify({ store: store.path, evidence }, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
