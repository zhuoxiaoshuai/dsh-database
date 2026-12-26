import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// 表级入口与 CSV 导入的可见性/主链路：不连真实库，用 fixture 桥接层断言入口和分批提交。
const outdir = resolve('artifacts/ui/table-entry-csv')
await mkdir(outdir, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SchemaCache } from './src/client/schema/schema-cache.ts'
import { ObjectHome } from './src/client/object-home.tsx'
import { ObjectWorkspace } from './src/client/object-workspace.tsx'
import { StructureForm } from './src/client/structure-form.tsx'
import './src/client/style.css'
const caseSensitive = new URLSearchParams(location.search).get('mode') === 'case'
const columns = [
  { name: 'id', type: 'int', nullable: 'NO', key: 'PRI', defaultValue: null, extra: 'auto_increment', comment: '' },
  { name: 'name', type: 'varchar(64)', nullable: 'NO', key: '', defaultValue: null, extra: '', comment: '' },
]
if (caseSensitive) columns.push({ ...columns[1], name: 'Name', nullable: 'YES' })
const probe = window.probe = { created: 0, previews: [], executes: 0, changed: 0, ddlPreview: 0, ddlExecute: 0 }
const originalText = File.prototype.text
File.prototype.text = function () {
  if (!probe.deferReads) return originalText.call(this)
  return new Promise((resolve, reject) => { probe.deferReads[this.name] = { resolve, reject } })
}
const cache = new SchemaCache(async (_connection, request) => {
  if (request.kind === 'tables') return { items: [{ name: 'records', kind: 'BASE TABLE' }], collectedAt: '', source: 'fixture' }
  if (request.kind === 'columns' || request.kind === 'table') return { columns, primaryKeys: ['id'], collectedAt: '', source: 'fixture' }
  if (request.kind === 'indexes') return { indexes: { status: 'actual', values: [] } }
  return {}
})
const connection = { id: 'fixture', generation: 'g1', name: 'fixture', dialect: caseSensitive ? 'postgresql' : 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
const capability = { id: 'cap', source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true, reason: '', primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: ['id'], insertColumns: ['name'], updateColumns: ['name'], columns: [{ resultColumn: 'id', sourceColumn: 'id', editable: false }, { resultColumn: 'name', sourceColumn: 'name', editable: true }] }
if (caseSensitive) {
  capability.insertColumns.push('Name')
  capability.columns.push({ resultColumn: 'Name', sourceColumn: 'Name', editable: true })
}
const bridge = {
  maintenance: async (_connection, input) => {
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') {
      if (probe.deferEnable) await new Promise(resolve => { probe.releaseEnable = resolve })
      if (probe.failEnable) {
        probe.failEnable = false
        throw new Error('开启维护未成功')
      }
      return { enabled: true }
    }
    if (input.kind === 'ddl-preview') { probe.ddlPreview += 1; return { id: 'ddl1', steps: [{ sql: 'DROP TABLE app.records', state: 'not-run' }], destructive: true } }
    if (input.kind === 'execute' && input.id === 'ddl1') { probe.ddlExecute += 1; return { status: 'success', steps: [{ sql: 'DROP TABLE app.records', state: 'success' }] } }
    if (input.kind === 'preview') {
      probe.previews.push(input.operation)
      if (probe.pause === 'preview') await new Promise(resolve => { probe.resume = resolve })
      if (probe.failPreview === probe.previews.length) throw new Error('预览失败')
      return { id: 'p' + probe.previews.length, steps: [{ sql: 'INSERT' }], sql: 'INSERT' }
    }
    if (input.kind === 'reject') { (probe.rejected ??= []).push([_connection.id, _connection.generation, input.id]); return { rejected: true } }
    if (input.kind === 'execute') {
      probe.executes += 1
      if (probe.pause === 'execute' && probe.executes === 1) await new Promise(resolve => { probe.resume = resolve })
      if (probe.loseExecute === probe.executes) throw new Error('未收到执行回执')
      if (probe.frozenError === probe.executes) throw Object.freeze(new Error('未收到执行回执'))
      if (probe.failExecute === probe.executes) return { status: probe.outcome, message: '本批执行异常' }
      return { status: 'success' }
    }
    return {}
  },
  browse: async (owner, request) => {
    ;(probe.reads ??= []).push([owner.id, owner.generation, request.table])
    return { columns: columns.map(column => column.name), rows: [caseSensitive ? ['1', 'old', 'older'] : ['1', 'old']], elapsedMs: 1, generatedSql: 'SELECT 1', warning: '' }
  },
  catalog: async (_connection, input) => input.kind === 'tables' ? { items: [{ name: 'records', kind: 'BASE TABLE' }] } : { columns, primaryKeys: ['id'] },
}
function Fixture() {
  const mode = new URLSearchParams(location.search).get('mode')
  const [sub, setSub] = useState('data')
  const [target, setTarget] = useState({ connection, table: 'records' })
  probe.switchTo = change => setTarget({ connection: { ...connection, ...change.connection }, table: change.table || 'records' })
  if (mode === 'home') return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectHome schema="app" folder="table" objects={[{ name: 'records', kind: 'BASE TABLE' }]} busy={false} highlight="" connection={connection} bridge={bridge} cache={cache} onHighlight={() => {}} onOpen={() => {}} />
  </div>
  if (mode === 'drop') return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <StructureForm bridge={bridge} connection={connection} schema="app" table="records" metadata={{ columns, primaryKeys: ['id'] }} intent="drop" onClose={() => {}} onChanged={() => { probe.changed += 1 }} />
  </div>
  return <div className="db-workbench" style={{ height: 640, display: 'flex', flexDirection: 'column' }}>
    <ObjectWorkspace bridge={bridge} connection={target.connection} schema="app" table={target.table} isView={false} sub={sub} cache={cache} onSub={setSub} onStatus={() => {}}/>
  </div>
}
createRoot(document.getElementById('app')).render(<Fixture />)
` }, bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture' })
await writeFile(resolve(outdir, 'index.html'), '<html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const checks = [], pageErrors = []
let browser
try {
  browser = await launchBrowser({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } })
  page.on('pageerror', error => pageErrors.push(error.message))
  const base = `http://127.0.0.1:${server.address().port}`
  try {

  // 窄工具栏会把次要动作收进「更多操作」：两种位置都算入口存在。
  const clickAction = async (name) => {
    const direct = page.getByRole('button', { name, exact: true })
    if (await direct.count()) { await direct.first().click(); return }
    const overflow = page.locator('button[aria-haspopup="menu"]')
    await overflow.first().click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }

  await page.goto(`${base}/?mode=home`)
  await clickAction('新建表')
  await page.locator('.db-structure-editor.is-create').waitFor()
  assert.match(await page.locator('.db-structure-editor').textContent(), /新建表/)
  await page.getByRole('button', { name: /开启 .*维护/ }).click()
  await page.getByLabel('表名称').waitFor()
  checks.push('object list exposes 新建表 for a writable table list and opens the shared structure editor in create mode')

  await page.goto(`${base}/?mode=object`)
  await page.getByText('old', { exact: true }).waitFor()
  await clickAction('导入 CSV')
  await page.getByRole('dialog', { name: '导入 CSV' }).waitFor()
  await page.locator('input[type=file]').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('Name\nAda\nBob\n', 'utf8') })
  await page.getByText('2 行 · 1 批', { exact: false }).waitFor()
  await page.getByRole('button', { name: '开始导入', exact: true }).click()
  await page.getByText('已导入 2 行。', { exact: true }).waitFor()
  const operations = await page.evaluate(() => window.probe.previews)
  assert.deepEqual(operations, [{ kind: 'insert', rows: [{ name: 'Ada' }, { name: 'Bob' }] }])
  assert.equal(await page.evaluate(() => window.probe.executes), 1)
  await page.screenshot({ path: resolve(outdir, 'csv-import.png') })
  checks.push('CSV dialog maps by header, previews, and commits one 100-row batch')

  const openCsv = async (mode = 'object') => {
    await page.goto(`${base}/?mode=${mode}`)
    await page.getByText('old', { exact: true }).waitFor()
    await clickAction('导入 CSV')
    await page.getByRole('dialog', { name: '导入 CSV' }).waitFor()
  }
  const selectFile = (name, text = '') => page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })
  const startImport = page.getByRole('button', { name: '开始导入', exact: true })
  const fileReadPending = name => page.waitForFunction(name => window.probe.deferReads[name], name)
  const flushBrowser = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const failures = []
  const regression = async (name, run) => {
    try {
      await run()
      checks.push(name)
    } catch (error) {
      failures.push(new Error(name, { cause: error }))
    }
  }

  await regression('B01 replacing a loaded CSV removes the old preview and blocks import until read completes', async () => {
    await openCsv()
    await selectFile('old.csv', 'Name\nPrevious person\n')
    await page.getByText('Previous person', { exact: true }).waitFor()
    await page.evaluate(() => { window.probe.deferReads = {} })
    await selectFile('new.csv')
    await fileReadPending('new.csv')
    assert.equal(await startImport.isDisabled(), true)
    assert.equal(await page.getByText('Previous person', { exact: true }).count(), 0)
    assert.equal(await page.evaluate(() => window.probe.previews.length), 0)
  })

  for (const result of ['resolves', 'rejects']) {
    await regression(`B01 a file that ${result} late cannot affect the newer selected file or submitted rows`, async () => {
      await openCsv()
      const firstError = pageErrors.length
      await page.evaluate(() => { window.probe.deferReads = {} })
      await selectFile('first.csv')
      await fileReadPending('first.csv')
      await selectFile('latest.csv')
      await fileReadPending('latest.csv')
      await page.evaluate(() => window.probe.deferReads['latest.csv'].resolve('Name\nLatest person\n'))
      await page.getByText('Latest person', { exact: true }).waitFor()
      await page.evaluate(result => {
        const first = window.probe.deferReads['first.csv']
        if (result === 'resolves') first.resolve('Name\nStale person\n')
        else first.reject(new Error('旧文件读取失败'))
      }, result)
      await flushBrowser()
      assert.deepEqual(pageErrors.splice(firstError), [])
      assert.equal(await page.getByText('latest.csv', { exact: false }).isVisible(), true)
      await startImport.click()
      await page.getByText('已导入 1 行。', { exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.probe.previews), [{ kind: 'insert', rows: [{ name: 'Latest person' }] }])
    })
  }

  await regression('B01 a current read error is visible and a subsequent selection can be imported', async () => {
    await openCsv()
    await page.evaluate(() => { window.probe.deferReads = {} })
    await selectFile('failed.csv')
    await fileReadPending('failed.csv')
    const firstError = pageErrors.length
    await page.evaluate(() => window.probe.deferReads['failed.csv'].reject(new Error('文件读取失败')))
    await flushBrowser()
    assert.deepEqual(pageErrors.splice(firstError), [])
    assert.equal(await page.getByText('文件读取失败', { exact: false }).isVisible(), true)
    assert.equal(await startImport.isDisabled(), true)
    await page.evaluate(() => { window.probe.deferReads = undefined })
    await selectFile('recovery.csv', 'Name\nRecovered person\n')
    await page.getByText('Recovered person', { exact: true }).waitFor()
    await startImport.click()
    await page.getByText('已导入 1 行。', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.probe.previews.map(operation => operation.rows)), [[{ name: 'Recovered person' }]])
  })

  await regression('B02 ambiguous case-sensitive header requires an explicit mapping or ignore choice', async () => {
    await openCsv('case')
    await selectFile('case.csv', 'name,NAME\nlower,upper\n')
    const ambiguous = page.locator('.db-csv-map tbody tr').nth(1).locator('select')
    await page.getByRole('alert').filter({ hasText: /请选择.*NAME/ }).waitFor()
    assert.equal(await startImport.isDisabled(), true)
    await ambiguous.selectOption({ label: 'Name' })
    await startImport.click()
    await page.getByText('已导入 1 行。', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.probe.previews.map(operation => operation.rows)), [[{ name: 'lower', Name: 'upper' }]])
  })

  await regression('B04 two clicks before enable resolves send only one insert chain and preserve an unknown second batch', async () => {
    await openCsv()
    const rows = Array.from({ length: 101 }, (_, i) => `Person ${i + 1}`)
    await selectFile('people.csv', `Name\n${rows.join('\n')}\n`)
    await page.getByText('101 行 · 2 批', { exact: false }).waitFor()
    await page.evaluate(() => { window.probe.deferEnable = true; window.probe.loseExecute = 2 })
    await startImport.evaluate(button => { button.click(); button.click() })
    await page.waitForFunction(() => window.probe.releaseEnable)
    const gateBusy = await page.getByRole('button', { name: '正在开启维护…', exact: true }).isDisabled().catch(() => false)
    await page.evaluate(() => window.probe.releaseEnable())
    await page.waitForFunction(() => window.probe.executes >= 2)
    await flushBrowser()
    assert.deepEqual(await page.evaluate(() => window.probe.previews.map(operation => operation.rows.length)), [100, 1])
    assert.equal(await page.evaluate(() => window.probe.executes), 2)
    assert.equal(gateBusy, true)
    const receipt = page.getByRole('status').filter({ hasText: '已提交 100/101 行' })
    assert.match(await receipt.innerText({ timeout: 3000 }), /第 2\/2 批失败.*本批结果未知/)
  })

  await regression('B04 an enable failure permits retrying the same file without sending an earlier batch', async () => {
    await openCsv()
    await selectFile('retry.csv', 'Name\nRetried person\n')
    await page.getByText('Retried person', { exact: true }).waitFor()
    await page.evaluate(() => { window.probe.failEnable = true })
    await startImport.click()
    await page.getByRole('alert').filter({ hasText: '开启维护未成功' }).waitFor()
    assert.equal(await page.evaluate(() => window.probe.previews.length), 0)
    await startImport.click()
    await page.getByText('已导入 1 行。', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.probe.previews.map(operation => operation.rows)), [[{ name: 'Retried person' }]])
  })

  for (const outcome of ['preview', 'failed', 'unknown', 'frozen']) {
    await regression(`CSV stops on ${outcome} after one confirmed batch and never retries`, async () => {
      await openCsv()
      await selectFile('batches.csv', 'Name\n' + 'Person\n'.repeat(201))
      await page.getByText('201 行 · 3 批', { exact: false }).waitFor()
      await page.evaluate(outcome => {
        if (outcome === 'preview') window.probe.failPreview = 2
        else if (outcome === 'frozen') window.probe.frozenError = 2
        else Object.assign(window.probe, { failExecute: 2, outcome })
      }, outcome)
      await startImport.click()
      const receipt = await page.getByRole('status').filter({ hasText: '已提交 100/201 行' }).innerText({ timeout: 3000 })
      assert.match(receipt, /第 2\/3 批失败/)
      assert.match(receipt, outcome === 'unknown' || outcome === 'frozen' ? /本批结果未知.*不要直接重试/ : /避免重复已提交的 100 行/)
      assert.deepEqual(await page.evaluate(() => [window.probe.previews.length, window.probe.executes, window.probe.rejected]),
        [2, outcome === 'preview' ? 1 : 2, undefined])
    })
  }

  for (const [pause, change] of [
    ['preview', { table: 'other' }],
    ['preview', { connection: { id: 'second' } }],
    ['execute', { connection: { generation: 'g2' } }],
  ]) {
    await regression(`CSV stops dispatch after ${JSON.stringify(change)} during ${pause}`, async () => {
      await openCsv()
      await selectFile('switch.csv', 'Name\n' + 'Person\n'.repeat(101))
      await page.getByText('101 行 · 2 批', { exact: false }).waitFor()
      await page.evaluate(pause => { window.probe.pause = pause }, pause)
      await startImport.click()
      await page.waitForFunction(() => window.probe.resume)
      await page.evaluate(change => window.probe.switchTo(change), change)
      await page.getByRole('dialog', { name: '导入 CSV' }).waitFor({ state: 'hidden', timeout: 3000 })
      await flushBrowser()
      const before = await page.evaluate(() => window.probe.reads)
      await page.evaluate(() => window.probe.resume())
      await flushBrowser()
      const result = await page.evaluate(() => ({
        previews: window.probe.previews.length, executes: window.probe.executes,
        rejected: window.probe.rejected || [], reads: window.probe.reads,
      }))
      assert.deepEqual(result, {
        previews: 1, executes: pause === 'execute' ? 1 : 0,
        rejected: pause === 'execute' ? [] : [['fixture', 'g1', 'p1']], reads: before,
      })
    })
  }

  if (failures.length) throw new AggregateError(failures, 'CSV regressions failed')

  await page.goto(`${base}/?mode=drop`)
  await page.getByRole('button', { name: '开启结构维护', exact: true }).click()
  await page.getByRole('button', { name: '预览结构变更', exact: true }).click()
  await page.getByText('此操作可能删除数据', { exact: false }).waitFor()
  const confirm = page.getByRole('button', { name: '确认并执行结构变更', exact: true })
  assert.equal(await confirm.isDisabled(), true)
  await page.getByLabel('确认目标表名').fill('records')
  await confirm.click()
  await page.getByText('成功', { exact: true }).waitFor()
  assert.equal(await page.getByRole('dialog', { name: '表结构维护' }).isVisible(), true)
  assert.equal(await page.evaluate(() => window.probe.changed), 1)
  checks.push('drop stays open after execution and only enables after the target name is typed')

  assert.deepEqual(pageErrors, [])
  const report = { status: 'PASS', evidence: 'fixture bridge, real ObjectHome/ObjectWorkspace/StructureForm render', checks, pageErrors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
  } catch (error) {
    await page.screenshot({ path: resolve(outdir, 'failure.png') }).catch(() => {})
    console.error(JSON.stringify({ pageErrors, text: await page.locator('body').innerText().catch(() => ''), buttons: await page.getByRole('button').allInnerTexts().catch(() => []) }))
    throw error
  }
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
