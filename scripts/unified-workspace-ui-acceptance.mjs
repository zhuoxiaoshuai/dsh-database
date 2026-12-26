import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/unified-workspace')
await mkdir(outdir, { recursive: true })
await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'unified-workspace-fixture.tsx', loader: 'tsx', contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
    import { SqlToolbarTemplatePicker } from './src/client/sql-toolbar-template-picker.tsx'
    import './src/client/style.css'
    const connection = { id: 'redis-fixture', generation: 'g1', name: 'Fixture Redis', dialect: 'redis', environment: 'sit', database: '0', live: true, health: 'ready' }
    let aiDocument = { sourceId: 'redis', text: '', context: { database: '0' }, revision: 1, controller: 'ai' }
    let knowledge = []
    const bridge = {
      mode: 'host', conversationId: 'fixture', connections: [connection], tables: () => [], execute: async () => { throw new Error('unsupported') },
      executeText: async (_connection, text, context) => {
        if (context.database !== '0') throw new Error('fixture execution target changed')
        document.body.dataset.textExecutionCalls = String(Number(document.body.dataset.textExecutionCalls || '0') + 1)
        return { result: { type: 'string', value: 'PONG' }, elapsedMs: 3 }
      },
      explorer: async (_connection, action, input) => {
        document.body.dataset.explorerCalls = String(Number(document.body.dataset.explorerCalls || '0') + 1)
        if (action === 'list') return { sourceId: 'redis', nodes: ['sample:key', 'command'].map(title => ({ ref: 'key:' + encodeURIComponent(title), title, kind: 'key', hasChildren: false })), complete: true }
        if (action === 'read') return { keyType: 'string', ttl: -1, value: { result: { type: 'string', value: 'sample value' } } }
        throw new Error('unexpected explorer action')
      },
      redis: async (_connection, action, input) => {
        if (action === 'redis-scan') return { cursor: '0', keys: ['sample:key', 'command'], complete: true }
        if (action === 'redis-key-suggest') { document.body.dataset.keySuggestCalls = String(Number(document.body.dataset.keySuggestCalls || '0') + 1); return { keys: ['sample:key'], complete: true } }
        if (action === 'redis-key') { document.body.dataset.keyReadCalls = String(Number(document.body.dataset.keyReadCalls || '0') + 1); return { keyType: 'string', ttl: -1, value: { result: { type: 'string', value: 'sample value' } } } }
        return { result: { type: 'string', value: 'PONG' }, elapsedMs: 3 }
      },
      executions: async (action, body) => {
        if (action === 'execution-wait') { await new Promise(resolve => setTimeout(resolve, 500)); return { revision: 0, items: [], events: [] } }
        if (action === 'execution-document-get') return { document: aiDocument }
        if (action === 'execution-document-update') { aiDocument = { ...aiDocument, text: body.text, revision: aiDocument.revision + 1, controller: 'user' }; return { document: aiDocument } }
        if (action === 'execution-document-control') { aiDocument = { ...aiDocument, controller: body.controller, revision: aiDocument.revision + 1 }; return { document: aiDocument } }
        if (action === 'execution-document-run') return { result: { result: { type: 'string', value: 'PONG' }, elapsedMs: 3 }, executionId:'redis-ui-run',status:'succeeded',identity:{conversationId:'fixture',connectionId:connection.id,generation:connection.generation,sourceId:'redis',context:{database:'0'},queryRevision:aiDocument.revision,documentText:aiDocument.text,executedSql:aiDocument.text,initiator:'user'} }
        return { items: [] }
      },
      templates: async (action, body) => {
        if (action === 'knowledge-search') return { items: knowledge }
        if (action === 'knowledge-publish') { const item = { id: body.id || 'k1', familyId: 'f1', sourceId: 'redis', connectionId: connection.id, text: body.text, title: body.title || 'PING', summary: body.summary || '', tags: body.tags || [], fingerprint: 'abc', version: 1, archived: false, updatedAt: new Date().toISOString(), analysis: { operation: 'PING', risk: '', semantic: false } }; knowledge = [item]; return item }
        if (action === 'knowledge-archive') { knowledge = []; return { ok: true } }
        return {}
      },
    }
    createRoot(document.getElementById('app')).render(<WorkbenchShell connection={connection} connections={[connection]} bridge={bridge}
      onPick={() => {}} onAdd={() => {}} onEdit={() => {}} onCopy={() => {}} onConnect={() => {}} onDisconnect={() => {}} onDelete={() => {}} onVisibleSchemas={async () => {}} />)
    const sqlBridge = { templates: async (action, body) => {
      if (body.connectionId !== 'mysql-fixture') throw new Error('SQL template request lost its connection ID')
      if (action === 'knowledge-template-search') return { items: [{ id: 'sql-1', title: '常用查询', summary: '查询示例' }] }
      if (action === 'knowledge-template-get') return { id: 'sql-1', originalSql: 'SELECT 1' }
      throw new Error('unexpected template action')
    } }
    createRoot(document.getElementById('sql-picker')).render(<SqlToolbarTemplatePicker bridge={sqlBridge} connectionId="mysql-fixture" dialect="mysql" onInsert={sql => { document.getElementById('sql-inserted').textContent = sql }} />)
  ` },
  bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench{height:100%;margin:0}#sql-picker{position:fixed;top:8px;right:8px;z-index:100;width:180px;background:white}#sql-inserted{position:fixed;top:50px;right:8px;z-index:100}</style></head><body><div id="app" class="db-workbench"></div><div id="sql-picker"></div><div id="sql-inserted"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 760 } })
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.locator('button[data-title="sample:key"]').first().click()
  await page.getByText('sample value', { exact: true }).waitFor()
  assert.ok(Number(await page.locator('body').getAttribute('data-explorer-calls')) >= 1)
  assert.ok(Number(await page.locator('body').getAttribute('data-key-read-calls')) >= 1)
  // 命令台页签不是常驻 tab，由页签条左侧的「＋」直接打开（单动作入口，不再弹菜单）。
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const currentTab = page.locator('.db-tab-slot:not([hidden])')
  const command = currentTab.getByLabel('Redis 命令')
  await command.fill('GET ')
  await command.press('Control+Shift+Space')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'sample:key' }).first().waitFor({ timeout: 5000 }).catch(async error => {
    const debug = await page.evaluate(() => ({ editor: document.querySelector('[aria-label="Redis 命令"]')?.textContent,
      explorerCalls: document.body.dataset.explorerCalls, keySuggestCalls: document.body.dataset.keySuggestCalls,
      hints: [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map(item => item.textContent) }))
    throw new Error(`${error.message}\n${JSON.stringify(debug)}`)
  })
  assert.equal(Number(await page.locator('body').getAttribute('data-key-suggest-calls') || '0'), 0)
  await command.fill('PING')
  await currentTab.getByRole('button', { name: '执行', exact: true }).click()
  await currentTab.getByText('PONG', { exact: true }).waitFor()
  assert.equal(await page.locator('body').getAttribute('data-text-execution-calls'), '1')
  const commandTab = page.locator('.db-query-tab[data-tab-kind="query"] button[role=tab]')
  await page.getByRole('tab', { name: 'AI', exact: true }).click()
  await currentTab.getByLabel('Redis 命令').fill('PING')
  await currentTab.getByRole('button', { name: '执行当前内容', exact: true }).click()
  await currentTab.getByText('PONG', { exact: true }).waitFor()
  await commandTab.click()
  await currentTab.locator('.db-command-console').waitFor()
  const editTab = currentTab.getByRole('tab', { name: '编辑', exact: true })
  if (await editTab.isVisible()) await editTab.click()
  assert.equal(await currentTab.getByLabel('Redis 命令').textContent(), 'PING')
  await currentTab.getByRole('button', { name: '保存', exact: true }).click()
  const saveDialog = page.getByRole('dialog', { name: '保存到查询' })
  await saveDialog.getByLabel('名称', { exact: true }).fill('测试命令')
  await saveDialog.getByRole('button', { name: '保存', exact: true }).click()
  await saveDialog.getByRole('status').filter({ hasText: '已保存为《测试命令》' }).waitFor()
  await saveDialog.getByRole('button', { name: '关闭', exact: true }).last().click()
  await commandTab.filter({ hasText: '测试命令' }).waitFor()
  assert.equal(await page.locator('body').getAttribute('data-text-execution-calls'), '1')
  await page.locator('#sql-picker').getByLabel('搜索查询').fill('常用')
  await page.getByRole('option', { name: /常用查询/ }).click()
  await page.locator('#sql-inserted').getByText('SELECT 1').waitFor()
  // 命令台页签的定位按钮：定位左侧连接但不切走当前命令台页签。
  const commandLocate = page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '定位到左侧连接', exact: true })
  assert.equal(await commandLocate.isDisabled(), false)
  assert.equal(await commandLocate.getAttribute('title'), '定位到 Fixture Redis')
  await commandLocate.click()
  await page.locator('.db-tree-conn-row[data-connection-id="redis-fixture"] .db-tree-row.is-selected').waitFor()
  assert.equal(await page.locator('.db-query-tabs [role="tab"][aria-selected="true"]').textContent().then(text => text.includes('测试命令')), true)
  assert.equal(await currentTab.locator('.db-command-console').count() > 0, true)
  // 命令台查询页签必须能返回打开它的「对象」页签。
  const commandBack = page.locator('.db-tab-slot:not([hidden])').getByRole('button', { name: '返回上一页', exact: true })
  assert.equal(await commandBack.isDisabled(), false)
  await commandBack.click()
  await page.locator('.db-tab-slot:not([hidden]) .db-source-overview').waitFor()
  assert.equal((await page.locator('.db-query-tabs[aria-label="查询页签"] [role="tab"][aria-selected="true"]').textContent())?.trim(), '对象')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'PASS', checks: ['Redis explorer', 'Redis command', 'AI 查询', 'knowledge save', 'shared tabs', 'SQL template connection binding', '命令台定位左侧连接与返回对象页签'], pageErrors: errors }))
} catch (error) {
  console.error(await page.locator('body').innerText(), errors)
  throw error
} finally { await page.close(); await browser.close(); await new Promise(resolve => server.close(resolve)) }
await import('./source-module-ui-acceptance.mjs')
await import('./redis-read-ui-acceptance.mjs')
