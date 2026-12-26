import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const fixture = `
  import React, { useEffect, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { EditorView } from '@codemirror/view'
  import { completionStatus, currentCompletions, selectedCompletionIndex } from '@codemirror/autocomplete'
  window.completionProbe = () => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); return { composing: view.composing, focused: view.hasFocus, status: completionStatus(view.state), selected: selectedCompletionIndex(view.state), options: currentCompletions(view.state).map(item => item.label) } }
  import { SqlEditor } from './src/client/editor.tsx'
  import { SchemaCache } from './src/client/schema/schema-cache.ts'
  import { RedisCommandEditor } from './src/client/redis/command-editor.tsx'
  import { redisParameterHint } from './src/client/redis/completion.ts'

  // 独立页面模拟已读目录、尚未回包的统计。首批和最后一批各有一个注释命中。
  const commentMode = location.search.startsWith('?comments')
  const commentRows = Array.from({ length: location.search.includes('small') ? 8 : 300 }, (_, i) => ({ name: i ? 't_' + i : '凭单', kind: 'BASE TABLE' }))
  const batches = window.commentBatches = []
  const gate = new Promise(resolve => { window.releaseComments = resolve })
  const comments = new SchemaCache(async (_, request) => {
    if (request.kind !== 'tables') return { columns: [] }
    return { items: commentRows.slice(request.offset, request.offset + 100), more: request.offset + 100 < commentRows.length }
  }, { tableStats: async (_, request) => {
    batches.push(request.tables)
    await gate
    return { items: request.tables.map(name => ({ name, comment: ['t_5', 't_299'].includes(name) ? '凭证记录' : '' })) }
  } })
  let ordersComment = ''
  const cache = new SchemaCache(async (_connection, request) => {
    await new Promise(resolve => setTimeout(resolve, 80))
    if (request.kind === 'tables') return { items: [{ name: 'users', kind: 'BASE TABLE' }, { name: 'user_stats', kind: 'BASE TABLE' }, { name: 'orders', kind: 'BASE TABLE', comment: ordersComment }, { name: '用户', kind: 'BASE TABLE', comment: '客户资料' }, { name: 'cold_names', kind: 'BASE TABLE' }, { name: 'cold_closed', kind: 'BASE TABLE' }, { name: 'cold_refresh', kind: 'BASE TABLE' }, { name: 'cold_blur', kind: 'BASE TABLE' }, { name: 'qq_alpha', kind: 'BASE TABLE' }, { name: 'qq_bravo', kind: 'BASE TABLE' }, { name: 'x_qq_alpha', kind: 'BASE TABLE' }, { name: 'qq_enter', kind: 'BASE TABLE' }, { name: 'qq_table', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'fixture' }
    if (request.table === 'cold_refresh') {
      await new Promise(resolve => { window.cold_refresh = resolve })
      return { columns: [{ name: 'item_refresh', type: 'varchar' }], primaryKeys: [], collectedAt: '', source: 'fixture' }
    }
    if (request.table === 'cold_blur') {
      await new Promise(resolve => { window.cold_blur = resolve })
      return { columns: [{ name: 'item_blur', type: 'varchar' }], primaryKeys: [], collectedAt: '', source: 'fixture' }
    }
    if (request.table?.startsWith('cold_')) await new Promise(resolve => { window[request.table] = resolve })
    return { columns: [{ name: '姓名', type: 'varchar', comment: '客户名称' }, { name: 'name', type: 'varchar' }, { name: 'id', type: 'integer' }, { name: 'username', type: 'varchar' }], primaryKeys: ['id'], collectedAt: '', source: 'fixture' }
  }, { emitCoalesceMs: 0, prewarmTableLimit: 0, schedule: task => task() })
  window.refreshOrdersComment = () => { ordersComment = '订单表'; return cache.loadTables({ id: 'mysql', generation: 'g1', name: 'mysql', dialect: 'mysql', environment: 'sit', database: 'app', live: true }, 'app', { refresh: true }) }

  function App() {
    const [dialect, setDialect] = useState('mysql')
    const [schema, setSchema] = useState('app')
    const [value, setValue] = useState('')
    const [command, setCommand] = useState('PING')
    const [cursor, setCursor] = useState(4)
    const [runDisabled, setRunDisabled] = useState(false)
    const [runCount, setRunCount] = useState(0)
    const [lastRun, setLastRun] = useState('')
    const [keyStatus, setKeyStatus] = useState('partial')
    const [lookups, setLookups] = useState(0)
    const [redisKeys, setRedisKeys] = useState(['cache:local', 'space key'])
    useEffect(() => {
      window.switchSchema = () => setSchema(current => current === 'app' ? 'app2' : 'app')
      return () => { delete window.switchSchema }
    }, [])
    const connection = { id: dialect, generation: 'g1', name: dialect, dialect, environment: 'sit', database: 'app', live: true }
    return <div className="db-workbench" style={{height:'100vh'}}>
      <select aria-label="数据库类型" value={dialect} onChange={event => { setDialect(event.target.value); setValue('') }}><option value="mysql">MySQL</option><option value="oracle">Oracle</option><option value="redis">Redis</option></select>
      <button id="busy" onClick={() => setRunDisabled(value => !value)}>切换执行状态</button>
      <button id="bump-cache" onMouseDown={event => event.preventDefault()} onClick={() => { cache.loadColumns(connection, schema, 'emit_probe').catch(() => {}) }}>触发缓存事件</button>
      <button id="redis-add-unrelated" onMouseDown={event => event.preventDefault()} onClick={() => setRedisKeys(keys => [...keys, 'unrelated:key'])}>加无关 Key</button>
      <button id="redis-add-match" onMouseDown={event => event.preventDefault()} onClick={() => setRedisKeys(keys => [...keys, 'cache:cat'])}>加匹配 Key</button>
      <output id="run-count">{runCount}</output>
      <output id="last-run">{lastRun}</output>
      <output id="key-status">{keyStatus}</output><output id="key-lookups">{lookups}</output>
      <div style={{height:320}}>{dialect === 'redis'
        ? <><RedisCommandEditor value={command} onChange={setCommand} onCursorChange={setCursor} onRun={text => { setLastRun(text); setRunCount(n => n + 1) }} keys={redisKeys} identity="redis:g1" suggestKeys={async (prefix, signal) => { setLookups(n => n + 1); await new Promise(resolve => setTimeout(resolve, 40)); if (signal.aborted) throw Error('cancelled'); return { keys: ['cache:remote'], complete: false, scannedPages: 5 } }} onKeySuggestionStatus={setKeyStatus} /><p id="redis-hint">{redisParameterHint(command.slice(0, cursor))}</p></>
        : <SqlEditor key={dialect} value={value} dialect={dialect} schema={schema} connection={connection} cache={commentMode ? comments : cache} onChange={setValue} runDisabled={runDisabled} onRun={text => { setLastRun(text || ''); setRunCount(n => n + 1) }} />}</div>
    </div>
  }
  const mount = () => createRoot(document.getElementById('app')).render(<App />)
  if (commentMode) comments.loadTables({ id: 'mysql', generation: 'g1', dialect: 'mysql' }, 'app').then(mount)
  else mount()
`
const built = await build({ stdin: { contents: fixture, resolveDir: resolve('.'), sourcefile: 'completion-fixture.tsx', loader: 'tsx' }, bundle: true, format: 'esm', platform: 'browser', write: false })
const js = built.outputFiles[0]?.text
assert.ok(js)
const css = await readFile('src/client/style.css', 'utf8')
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const body = path === '/' ? '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>' : path === '/fixture.js' ? js : path === '/style.css' ? css : undefined
  response.writeHead(body === undefined ? 404 : 200, { 'Content-Type': path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' })
  response.end(body)
})
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
let browser
try {
  browser = await launchBrowser({ headless: true })
  for (const scenario of ['move', 'typing', 'paste', 'reopen', 'small']) {
    const probe = await browser.newPage()
    try {
      await probe.goto(`http://127.0.0.1:${server.address().port}/?comments=${scenario}`)
      await probe.getByRole('textbox', { name: 'SQL 编辑器', exact: true }).click()
      if (scenario === 'typing') {
        await probe.keyboard.insertText('SELECT * FROM 凭')
        await probe.waitForFunction(() => window.completionProbe().options.includes('凭单'), null, { timeout: 3000 })
        await probe.keyboard.insertText('证')
      } else {
        await probe.keyboard.insertText('SELECT * FROM 凭证')
      }
      await probe.waitForFunction(() => window.commentBatches.length > 0, null, { timeout: 3000 })
      if (scenario === 'small') {
        await probe.waitForFunction(() => window.completionProbe().status === null, null, { timeout: 3000 })
        await probe.keyboard.insertText('记')
        await probe.waitForFunction(() => window.completionProbe().status === null, null, { timeout: 3000 })
      }
      if (scenario === 'move') await probe.keyboard.press('Home')
      if (scenario === 'reopen') {
        await probe.keyboard.press('Escape')
        await probe.keyboard.press('Control+Shift+Space')
        await probe.waitForFunction(() => window.completionProbe().status === null, null, { timeout: 3000 })
      }
      await probe.evaluate(() => window.releaseComments())
      if (scenario === 'move') {
        // 观察三个统计调度周期，确保旧位置不会继续排批或重开弹层。
        await probe.waitForTimeout(650)
        assert.equal(await probe.evaluate(() => window.commentBatches.length), 1, '移开光标后应停止排批')
        assert.equal(await probe.evaluate(() => window.completionProbe().status), null)
      } else if (scenario === 'small') {
        await probe.waitForFunction(() => window.completionProbe().options.includes('t_5'), null, { timeout: 3000 })
        assert.equal(await probe.evaluate(() => window.commentBatches.length), 1, '继续输入时复用在途统计')
      } else {
        await probe.waitForFunction(() => window.completionProbe().options.includes('t_299'), null, { timeout: 4500 })
        assert.deepEqual(await probe.evaluate(() => window.completionProbe().options.sort()), ['t_299', 't_5'], scenario)
      }
    } finally { await probe.close() }
  }
  console.log('SQL comment completion passed: cursor cancellation, typing and paste across batches.')
  const page = await browser.newPage({ viewport: { width: 1050, height: 700 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  // 精确到角色：菜单容器也叫「SQL 编辑器操作」，getByLabel 子串匹配会同时命中两个元素。
  const editor = page.getByRole('textbox', { name: 'SQL 编辑器', exact: true })
  await editor.waitFor()
  const startTooltipProbe = () => page.evaluate(() => {
    const tooltip = document.querySelector('.cm-tooltip-autocomplete')
    if (!tooltip) throw new Error('补全弹层尚未打开')
    const state = window.__tooltipContinuity = { tooltip, removed: false, hidden: false }
    const check = () => {
      if (!state.tooltip.isConnected) state.removed = true
      if (state.tooltip.classList.contains('cm-tooltip-autocomplete-disabled') || getComputedStyle(state.tooltip).visibility === 'hidden') state.hidden = true
    }
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    state.timer = setInterval(check, 5)
    state.stop = () => { observer.disconnect(); clearInterval(state.timer); check(); return { removed: state.removed, hidden: state.hidden, connected: state.tooltip.isConnected } }
  })
  const stopTooltipProbe = () => page.evaluate(() => {
    const result = window.__tooltipContinuity.stop()
    delete window.__tooltipContinuity
    return result
  })
  for (const dialect of ['mysql', 'oracle']) {
    await page.getByLabel('数据库类型').selectOption(dialect)
    await editor.click()
    await page.keyboard.type('SELECT * FROM us')
    await page.waitForTimeout(250)
    await page.keyboard.press('Control+Shift+Space')
    const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'users' }).first()
    await option.waitFor({ timeout: 3000 }).catch(async error => {
      console.error('completion debug', dialect, await editor.textContent(), await page.locator('.cm-tooltip').allTextContents(), errors)
      throw error
    })
    await page.waitForFunction(() => window.completionProbe().status === 'active')
    const firstSelection = await page.evaluate(() => window.completionProbe().selected)
    await page.keyboard.press('ArrowDown')
    assert.notEqual(await page.evaluate(() => window.completionProbe().selected), firstSelection)
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    assert.equal(await editor.textContent(), 'SELECT * FROM users ')
    await editor.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('SELECT u. FROM users u')
    await page.waitForTimeout(250)
    await page.keyboard.press('Home')
    for (let i = 0; i < 'SELECT u.'.length; i++) await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Control+Shift+Space')
    const column = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'username' }).first()
    await column.waitFor()
    // 列表项被省略号截断时，完整「名称 + 说明」挂在 title 上供悬停查看。
    assert.match(await column.getAttribute('title') || '', /username/)
    await column.click()
    assert.match(await editor.textContent(), /SELECT u\.username FROM users u/)
    await page.keyboard.press('ControlOrMeta+Enter')
    assert.equal(Number(await page.locator('#run-count').textContent()), dialect === 'mysql' ? 1 : 2)
    await editor.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('SELECT * FROM us')
    await option.waitFor()
    await page.getByLabel('数据库类型').click()
    await option.waitFor({ state: 'hidden' })
  }
  await page.getByLabel('数据库类型').selectOption('mysql')
  const typeSql = async text => { await editor.click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.insertText(text) }
  await typeSql('SELECT * FROM 客户资料')
  const documentedTable = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: '客户资料' }).first()
  await documentedTable.waitFor()
  await documentedTable.click()
  assert.equal(await editor.textContent(), 'SELECT * FROM 用户 ')
  await typeSql('SELECT * FROM us\nWHERE id = 1')
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.press('End')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('users'))
  await page.keyboard.press('Enter')
  assert.deepEqual(await editor.locator('.cm-line').allTextContents(), ['SELECT * FROM users ', 'WHERE id = 1'])
  const usageCount = () => page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('dsh.database.sql-completion-usage') || '{"entries":{}}')
    return Object.values(stored.entries).reduce((sum, entry) => sum + entry.count, 0)
  })
  const usageBaseline = await usageCount()
  await typeSql('SELECT * FROM qq_')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('qq_bravo'), null, { timeout: 3000 })
  assert.deepEqual(await page.evaluate(() => window.completionProbe().options.slice(0, 2)), ['qq_alpha', 'qq_bravo'])
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'qq_bravo' }).first().click()
  assert.equal(await editor.textContent(), 'SELECT * FROM qq_bravo ')
  assert.equal(await usageCount(), usageBaseline + 1)
  await typeSql('SELECT * FROM qq_')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options[0] === 'qq_bravo', null, { timeout: 3000 })
  await typeSql('SELECT * FROM qq_a')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('x_qq_alpha'), null, { timeout: 3000 })
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'x_qq_alpha' }).first().click()
  assert.equal(await editor.textContent(), 'SELECT * FROM x_qq_alpha ')
  await typeSql('SELECT * FROM qq_')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options[0] === 'qq_bravo', null, { timeout: 3000 })
  const usageOrder = await page.evaluate(() => window.completionProbe().options)
  assert.ok(usageOrder.indexOf('x_qq_alpha') > usageOrder.indexOf('qq_alpha'))
  assert.equal(await usageCount(), usageBaseline + 2)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Escape')
  assert.equal(await usageCount(), usageBaseline + 2)
  await typeSql('SELECT * FROM qq_enter')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options[0] === 'qq_enter', null, { timeout: 3000 })
  await page.keyboard.press('Enter')
  assert.equal(await editor.textContent(), 'SELECT * FROM qq_enter ')
  assert.equal(await usageCount(), usageBaseline + 3)
  await typeSql('SELECT * FROM qq_table')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options[0] === 'qq_table', null, { timeout: 3000 })
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT * FROM qq_table ')
  assert.equal(await usageCount(), usageBaseline + 4)
  await typeSql('SELECT * FROM 用户 WHERE 客户')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: '姓名' }).waitFor()
  await page.waitForFunction(() => window.completionProbe().status === 'active')
  await page.keyboard.press('Enter')
  assert.match(await editor.textContent(), /WHERE 姓名 $/)
  await typeSql('SELECT * FROM 用户 WHERE nax')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active')
  await page.keyboard.press('Enter')
  assert.match(await editor.textContent(), /WHERE namex$/)
  await typeSql('SELECT * FROM a erae')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('w')
  const whereMatched = async () => page.evaluate(() => {
    const item = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(node => node.querySelector('.cm-completionLabel')?.textContent === 'WHERE')
    return { active: window.completionProbe().status === 'active', options: window.completionProbe().options, matched: [...(item?.querySelectorAll('.cm-completionMatchedText') || [])].map(node => node.textContent).join('') }
  })
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('WHERE'))
  assert.equal((await whereMatched()).matched, 'W')
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => {
    const item = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(node => node.querySelector('.cm-completionLabel')?.textContent === 'WHERE')
    return window.completionProbe().status === 'active' && [...(item?.querySelectorAll('.cm-completionMatchedText') || [])].map(node => node.textContent).join('') === 'WE'
  })
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => {
    const item = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(node => node.querySelector('.cm-completionLabel')?.textContent === 'WHERE')
    return window.completionProbe().status === 'active' && [...(item?.querySelectorAll('.cm-completionMatchedText') || [])].map(node => node.textContent).join('') === 'WER'
  })
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => !window.completionProbe().options.includes('WHERE'))
  await typeSql('SELECT * FROM ')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('orders'))
  await startTooltipProbe()
  await page.keyboard.type('us')
  await page.waitForFunction(() => { const probe = window.completionProbe(); return probe.status === 'active' && probe.options.includes('users') && !probe.options.includes('orders') })
  assert.deepEqual(await stopTooltipProbe(), { removed: false, hidden: false, connected: true }, '输入字符时补全弹层不得卸载或隐藏')
  await typeSql('SELECT * FROM users WHE')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('WHERE'))
  await startTooltipProbe()
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => {
    const item = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(node => node.querySelector('.cm-completionLabel')?.textContent === 'WHERE')
    return window.completionProbe().status === 'active' && [...(item?.querySelectorAll('.cm-completionMatchedText') || [])].map(node => node.textContent).join('') === 'WH'
  })
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => {
    const item = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(node => node.querySelector('.cm-completionLabel')?.textContent === 'WHERE')
    return window.completionProbe().status === 'active' && [...(item?.querySelectorAll('.cm-completionMatchedText') || [])].map(node => node.textContent).join('') === 'WHE'
  })
  assert.deepEqual(await stopTooltipProbe(), { removed: false, hidden: false, connected: true }, '左右移动光标时补全弹层不得卸载或隐藏')
  await typeSql('SELECT * FROM uszz')
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Control+Shift+Space')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'users' }).first().waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await editor.textContent(), 'SELECT * FROM userszz')
  await typeSql('SELECT * FROM cold_names WHERE na')
  await page.waitForFunction(() => window.cold_names)
  await page.evaluate(() => window.cold_names())
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: /^name/ }).first().waitFor()
  await page.waitForFunction(() => window.completionProbe().status === 'active')
  await page.keyboard.press('Enter'); assert.match(await editor.textContent(), /WHERE name $/)
  await typeSql('SELECT * FROM us')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'users' }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT * FROM users ')
  await typeSql('SELECT * FROM users u JOIN ord')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'orders' }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT * FROM users u JOIN orders o ON ')
  await page.keyboard.type('o.id')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: /^id/ }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT * FROM users u JOIN orders o ON o.id ')
  await typeSql('SELECT * FROM users WHE')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'WHERE' }).first().waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await editor.textContent(), 'SELECT * FROM users WHERE ')
  await typeSql('SELECT COUNT(*) AS cnt FROM users ORDER BY c')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'cnt' }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT COUNT(*) AS cnt FROM users ORDER BY cnt ')
  await typeSql('SELECT id FROM users ORDER BY id d')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'DESC' }).first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await editor.textContent(), 'SELECT id FROM users ORDER BY id DESC ')
  await typeSql('SELECT * FROM ')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.includes('orders'))
  for (let i = 0; i < 12; i++) {
    const selected = await page.evaluate(() => { const probe = window.completionProbe(); return probe.options[probe.selected] })
    if (selected === 'orders') break
    await page.keyboard.press('ArrowDown')
  }
  assert.equal(await page.evaluate(() => { const probe = window.completionProbe(); return probe.options[probe.selected] }), 'orders')
  await startTooltipProbe()
  await page.evaluate(() => window.refreshOrdersComment())
  await page.waitForFunction(() => { const probe = window.completionProbe(); return probe.status === 'active' && probe.options[probe.selected] === 'orders' })
  await page.waitForFunction(() => document.querySelector('.cm-tooltip-autocomplete li[aria-selected] .cm-completionDetail')?.textContent === '订单表')
  assert.deepEqual(await stopTooltipProbe(), { removed: false, hidden: false, connected: true }, '元数据刷新时补全弹层不得卸载或隐藏')
  await typeSql('SELECT * FROM users WHERE ')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.length > 0)
  await page.locator('#bump-cache').click()
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(() => window.completionProbe().status), 'active')
  await typeSql('SELECT * FROM cold_closed WHERE na')
  await page.waitForFunction(() => window.cold_closed)
  await page.keyboard.press('Escape'); await page.evaluate(() => window.cold_closed())
  await page.waitForTimeout(150)
  assert.equal(await page.locator('.cm-tooltip-autocomplete:visible').count(), 0)
  await typeSql('SELECT * FROM ')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().options.length > 3)
  for (const expected of [1, 2, 3]) {
    await page.keyboard.press('ArrowDown')
    const selected = await page.evaluate(() => {
      const probe = window.completionProbe()
      return { index: probe.selected, label: probe.options[probe.selected] }
    })
    assert.equal(selected.index, expected)
    assert.equal(await page.locator('.cm-tooltip-autocomplete li[aria-selected] .cm-completionLabel').textContent(), selected.label)
  }
  await page.keyboard.press('ArrowUp')
  assert.equal(await page.evaluate(() => window.completionProbe().selected), 2)
  await typeSql('SELECT * FROM users, cold_refresh WHERE i')
  await page.waitForFunction(() => window.cold_refresh && window.completionProbe().status === 'active')
  await page.keyboard.press('ArrowDown')
  const selectedBeforeRefresh = await page.evaluate(() => {
    const probe = window.completionProbe()
    return { index: probe.selected, label: probe.options[probe.selected] }
  })
  assert.ok(selectedBeforeRefresh.index > 0)
  await page.evaluate(() => window.cold_refresh())
  await page.waitForFunction(label => {
    const probe = window.completionProbe()
    return probe.status === 'active' && probe.options.includes('item_refresh') && probe.options[probe.selected] === label
  }, selectedBeforeRefresh.label)
  await typeSql('SELECT * FROM cold_blur WHERE it')
  await page.waitForFunction(() => window.cold_blur)
  await page.locator('#busy').focus()
  await page.evaluate(() => window.cold_blur())
  await page.waitForTimeout(80)
  await editor.focus()
  assert.equal(await page.evaluate(() => window.completionProbe().focused), true)
  await page.locator('#bump-cache').click()
  assert.equal(await page.evaluate(() => window.completionProbe().focused), true)
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(() => window.completionProbe().status), null)
  assert.equal(await page.locator('.cm-tooltip-autocomplete:visible').count(), 0)
  await typeSql('SELECT * FROM ')
  await page.keyboard.press('Control+Shift+Space')
  await page.waitForFunction(() => window.completionProbe().status === 'active' && window.completionProbe().focused)
  await page.evaluate(() => window.switchSchema())
  await page.waitForFunction(() => window.completionProbe().status === null)
  assert.equal(await page.evaluate(() => window.completionProbe().focused), true)
  assert.equal(await page.locator('.cm-tooltip-autocomplete:visible').count(), 0)
  await page.evaluate(() => window.switchSchema())
  await typeSql('SELECT * FROM us')
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await editor.click()
  await page.keyboard.type('SELECT * FROM us')
  await page.keyboard.press('Control+Shift+Space')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'users' }).first().waitFor()
  assert.ok(await page.locator('.cm-tooltip-autocomplete').evaluate(node => node.classList.contains('db-dark') || getComputedStyle(node).colorScheme === 'dark'))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '测', selectionStart: 1, selectionEnd: 1 })
  await page.keyboard.press('Enter'); assert.doesNotMatch(await editor.textContent(), /FROM users\s*$/)
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await cdp.detach()
  await typeSql('SELECT 11; SELECT 22')
  await page.keyboard.press('End')
  for (let index = 0; index < 'SELECT 22'.length; index++) await page.keyboard.press('Shift+ArrowLeft')
  const selectionEnd = await editor.boundingBox()
  await editor.click({ button: 'right', position: { x: Math.min(142, selectionEnd.width - 1), y: 12 } })
  await page.getByRole('menuitem', { name: '运行已选择的', exact: true }).click()
  assert.equal(await page.locator('#last-run').textContent(), 'SELECT 22')
  assert.equal(Number(await page.locator('#run-count').textContent()), 3)
  const editorMenu = page.getByRole('menu', { name: 'SQL 编辑器操作' })
  await editor.click({ position: { x: 24, y: 12 } })
  await page.keyboard.press('ControlOrMeta+End')
  // 在正文右端起菜单，左侧正文留出可点击区域；菜单锚点就是 .cm-content 本身。
  const editorBox = await editor.boundingBox()
  const contentBox = await page.locator('.db-editor .cm-content').boundingBox()
  await page.mouse.click(editorBox.x + editorBox.width - 20, editorBox.y + 10, { button: 'right' })
  assert.equal(await editorMenu.isVisible(), true, '无选区时右键菜单仍常驻，提供查找/替换入口')
  // 点正文（锚点内部）必须关菜单：此前点在 SQL 正文里菜单不消失。
  await page.mouse.click(contentBox.x + 8, contentBox.y + 8)
  await editorMenu.waitFor({ state: 'hidden', timeout: 2000 })
  await editor.click({ button: 'right', position: { x: 20, y: 10 } })
  await editorMenu.waitFor({ state: 'visible' })
  // 菜单按固定分组常驻（Navicat 同款），能力不可用时灰化而不是整项消失。
  const order = await editorMenu.getByRole('menuitem').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
  assert.deepEqual(order, ['运行已选择的', '运行全部', '撤销', '重做', '剪切', '复制', '粘贴', '美化 SQL', '查找…', '替换…', '选择当前语句', '全选'], '右键菜单顺序应与约定一致')
  const rowHeight = await editorMenu.getByRole('menuitem').first().evaluate(node => Math.round(node.getBoundingClientRect().height))
  assert.equal(rowHeight, 30, '菜单行高应与连接树右键菜单同为经典菜单规格 30px')
  assert.equal(await editorMenu.getByRole('menuitem', { name: '运行已选择的', exact: true }).getAttribute('aria-disabled'), 'true', '无选区时运行已选中的应灰化')
  await editorMenu.getByRole('menuitem', { name: '查找…', exact: true }).click()
  await page.locator('.cm-search').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.cm-search').waitFor({ state: 'detached' })
  await page.locator('#busy').click()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await editor.click({ button: 'right' })
  const runSelection = editorMenu.getByRole('menuitem', { name: '运行已选择的', exact: true })
  assert.equal(await runSelection.getAttribute('aria-disabled'), 'true')
  await page.getByLabel('数据库类型').selectOption('oracle')
  await editorMenu.waitFor({ state: 'hidden' })
  await page.getByLabel('数据库类型').selectOption('redis')
  const redis = page.getByLabel('Redis 命令')
  await redis.waitFor()
  await redis.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('PI')
  const ping = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'PING' }).first()
  await ping.waitFor()
  assert.match(await ping.textContent(), /检查当前命令连接/)
  await page.keyboard.press('ArrowDown')
  await page.locator('.cm-tooltip-autocomplete .cm-completionInfo').waitFor()
  assert.match(await page.locator('.cm-tooltip-autocomplete .cm-completionInfo').textContent(), /用途：.*参数：.*返回：.*示例：/s)
  await page.keyboard.press('Enter')
  assert.equal(await redis.textContent(), 'PING')
  assert.equal(Number(await page.locator('#run-count').textContent()), 3, 'accepting a completion must not execute the command')
  await page.keyboard.press('ControlOrMeta+Enter')
  assert.equal(await page.locator('#last-run').textContent(), 'PING')
  assert.equal(Number(await page.locator('#run-count').textContent()), 4)
  await redis.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('CONFIG GE')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'GET' }).first().click()
  assert.equal(await redis.textContent(), 'CONFIG GET')
  await redis.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('SET key value N')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'NX' }).first().waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await redis.textContent(), 'SET key value NX')
  await redis.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('GET ')
  await page.keyboard.press('Control+Shift+Space')
  assert.match(await page.locator('#redis-hint').textContent(), /读取一个 String Key/)
  assert.equal(await page.locator('#key-lookups').textContent(), '0', 'empty prefix must not scan remotely')
  await page.keyboard.type('ca')
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'cache:local' }).first().waitFor()
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'cache:remote' }).first().waitFor({ timeout: 5000 }).catch(async error => { console.error('redis suggestion debug', await redis.textContent(), await page.locator('#key-status').textContent(), await page.locator('#key-lookups').textContent(), await page.locator('.cm-tooltip-autocomplete li').allTextContents(), errors); throw error })
  assert.equal(await page.locator('#key-status').textContent(), 'partial')
  await page.keyboard.press('ArrowDown')
  const redisSelectedBeforeRefresh = await page.evaluate(() => {
    const probe = window.completionProbe()
    return { index: probe.selected, label: probe.options[probe.selected] }
  })
  assert.ok(redisSelectedBeforeRefresh.index > 0)
  await page.locator('#redis-add-unrelated').click()
  await page.waitForTimeout(450)
  assert.equal(await page.locator('#key-lookups').textContent(), '1')
  assert.equal(await page.evaluate(() => window.completionProbe().focused), true)
  assert.equal(await page.evaluate(() => window.completionProbe().options[window.completionProbe().selected]), redisSelectedBeforeRefresh.label)
  await page.locator('#redis-add-match').click()
  await page.waitForFunction(label => {
    const probe = window.completionProbe()
    return probe.status === 'active' && probe.options.includes('cache:cat') && probe.options[probe.selected] === label
  }, redisSelectedBeforeRefresh.label)
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'cache:remote' }).first().click()
  assert.equal(await redis.textContent(), 'GET cache:remote')
  assert.equal(Number(await page.locator('#run-count').textContent()), 4, 'accepting a Key must not execute the command')
  assert.deepEqual(errors, [])
  console.log('Completion browser acceptance passed: MySQL, Oracle and Redis; keyboard, mouse, IME, dark theme, blur, parameter hints and execution shortcut.')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
