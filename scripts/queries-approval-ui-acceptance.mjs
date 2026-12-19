import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

// QueriesPage 审批验收：只覆盖当前页面上真实存在的交互。
// 实测依据（src/client/sql/queries-page.tsx）：
//   1. 审批入口 = KnowledgeTidyBanner（待审批 N 条 / 全部通过 / 全部驳回）+ 前 3 条变更快捷入口；
//   2. 单条审阅 = KnowledgeTidyReview（通过这条 / 驳回这条 / 字段差异 / 归档目标 / 文本差异）；
//   3. 审批失败与部分成功 = 横幅 notice + role=alert 错误，成功后重新拉取待审批。
// 该页面不存在下列场景，故不写断言：
//   - 脏草稿：列表页没有编辑器或草稿状态，编辑在 SQL 页签完成；
//   - unknown 结果后审批：该页面不承载执行结果，也没有执行按钮；
//   - 停止/中断后的分步回执：同理，没有运行/停止入口。
const outdir = resolve('artifacts/ui/queries-approval')
await mkdir(outdir, { recursive: true })

const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { QueriesPage } from './src/client/sql/queries-page.tsx'
import './src/client/style.css'

const params = new URLSearchParams(location.search)
const update = { id: 'upd-1', kind: 'update', expectedVersion: 3, risk: 'executable-changed',
  before: { title: '订单汇总', summary: '旧说明', tags: ['订单'], text: 'SELECT 1' },
  after: { title: '订单汇总 v2', summary: '新说明', tags: ['订单', '汇总'], text: 'SELECT 2' } }
const archive = { id: 'arc-1', kind: 'archive', expectedVersion: 2, risk: 'same',
  before: { title: '旧查询', summary: '已废弃', tags: ['历史'], text: 'SELECT 0' },
  archiveTargets: [{ id: 'arc-sub', expectedVersion: 1, before: { title: '旧查询副本', summary: '重复', tags: ['历史'], text: 'SELECT 0' } }] }
const single = ['hold', 'fail'].includes(params.get('case'))
const initial = single ? [update] : [update, archive]
window.fixture = { calls: [], mode: params.get('case') || 'default', changes: structuredClone(initial), release: null }

const bridge = {
  templates: async (action, body) => {
    window.fixture.calls.push({ action, body })
    if (action === 'template-search') return { items: [
      { id: 'q-app', title: 'app 订单', version: 2, updatedAt: '2026-01-02T00:00:00.000Z', schema: 'app' },
    ] }
    if (action === 'template-tidy-get') return window.fixture.changes.length ? {
      tidy: { id: 'b1', connectionId: 'c1', sourceId: 'mysql', createdAt: '2026-01-01T00:00:00.000Z', changes: window.fixture.changes },
    } : { tidy: null }
    if (action === 'template-tidy-apply') {
      if (window.fixture.mode === 'fail') throw new Error('审批服务不可用。')
      const applied = body.ids || window.fixture.changes.map(change => change.id)
      if (window.fixture.mode === 'hold') {
        // 挂起审批，供断言 busy 期间按钮禁用。
        const result = await new Promise(resolveResult => {
          window.fixture.release = () => resolveResult({ applied, failed: [], remaining: 0 })
        })
        window.fixture.changes = window.fixture.changes.filter(change => !applied.includes(change.id))
        return result
      }
      if (window.fixture.mode === 'partial') {
        window.fixture.changes = window.fixture.changes.filter(change => change.id !== 'upd-1')
        return { applied: ['upd-1'], failed: [{ id: 'arc-1', message: '归档目标已变化，请刷新后重试。' }], remaining: 1 }
      }
      window.fixture.changes = window.fixture.changes.filter(change => !applied.includes(change.id))
      return { applied, failed: [], remaining: window.fixture.changes.length }
    }
    if (action === 'template-tidy-reject') {
      const ids = body.ids || window.fixture.changes.map(change => change.id)
      window.fixture.changes = window.fixture.changes.filter(change => !ids.includes(change.id))
      return { applied: [], failed: [], remaining: window.fixture.changes.length }
    }
    return {}
  },
}
const connection = { id: 'c1', name: 'mysql@local', dialect: 'mysql', environment: 'sit', live: true, generation: 'g1' }
function App() {
  return <div className="db-workbench" style={{ height: '100vh' }}>
    <QueriesPage bridge={bridge} connection={connection} active schema="app"
      onOpen={() => undefined} onNew={() => undefined} onSimilar={() => undefined} onArchive={() => undefined} onInsert={() => undefined} />
  </div>
}
createRoot(document.getElementById('app')).render(<App/>)
`

await writeFile(resolve(outdir, 'fixture.js'), (await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'queries-approval-fixture.tsx', loader: 'tsx', contents: fixture },
  bundle: true, format: 'esm', outfile: resolve(outdir, 'fixture.js'), write: false,
})).outputFiles[0].text)
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/fixture.js"></script>')

const server = await startFixtureServer(outdir)
const port = server.address().port
const browser = await launchBrowser()
const calls = (page, action) => page.evaluate(name => window.fixture.calls.filter(item => item.action === name), action)

// 用例串行执行，每个用例独立页面（避免上一个用例的页面状态/内存拖累下一个）。
// 仅当页面或浏览器被意外关闭（环境 flake）时重试一次，并打印崩溃上下文；
// 断言失败不重试，避免把真实回归吞成「偶发」。
const transient = error => /has been closed|Target closed|Page crashed|browser has been disconnected/i.test(String(error?.message || ''))
async function withPage(label, run) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const page = await browser.newPage()
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('crash', () => console.error(`[crash] case=${label} url=${page.url()} pageErrors=${JSON.stringify(pageErrors)}`))
    await page.setViewportSize({ width: 1280, height: 900 })
    try {
      await run(page)
      assert.deepEqual(pageErrors, [], `case=${label} 渲染不应抛错`)
      return
    } catch (error) {
      if (attempt === 2 || !transient(error)) {
        // Node 打印的是 error.stack 首行，消息前缀会被吞掉，这里显式输出一次上下文。
        console.error(`[fail] case=${label} url=${page.url()} attempt=${attempt} pageErrors=${JSON.stringify(pageErrors)} error=${error?.message}`)
        error.message = `[case=${label}] ${error.message} pageErrors=${JSON.stringify(pageErrors)}`
        throw error
      }
      console.error(`[retry] case=${label} 第 ${attempt} 次失败（页面/浏览器关闭）：${error.message}`)
    } finally {
      await page.close().catch(() => {})
    }
  }
}

// 1. 审批入口与单条审阅内容：更新（可执行内容变化）与归档（含同时归档目标）。
async function entryAndReview(page) {
  await page.goto(`http://127.0.0.1:${port}/?case=default`)
  await page.getByText('待审批 2 条', { exact: true }).waitFor()
  const picks = page.getByLabel('待审批变更', { exact: true })
  await picks.getByRole('button', { name: '更新「订单汇总」', exact: true }).waitFor()
  await picks.getByRole('button', { name: '归档「旧查询」', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '全部通过', exact: true }).isEnabled(), true)
  assert.equal(await page.getByRole('button', { name: '全部驳回', exact: true }).isEnabled(), true)

  await picks.getByRole('button', { name: '更新「订单汇总」', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '待审批变更', exact: true })
  await dialog.getByText('可执行内容已变化，请对照右侧正文。', { exact: true }).waitFor()
  const review = await dialog.innerText()
  for (const text of ['订单汇总 → 订单汇总 v2', '旧说明 → 新说明', '订单 → 订单, 汇总', '通过这条', '驳回这条', '当前经验', '整理后']) {
    assert.ok(review.includes(text), '审批审阅缺少「' + text + '」\n' + review)
  }
  assert.equal(await dialog.locator('[aria-label="经验差异"]').count(), 1, '审批必须展示文本差异区域')
  // 关闭按钮有两处：标题栏图标按钮（aria-label）与底部按钮，取底部那个。
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
  await dialog.waitFor({ state: 'hidden' })

  await picks.getByRole('button', { name: '归档「旧查询」', exact: true }).click()
  const archived = page.getByRole('dialog', { name: '待审批变更', exact: true })
  await archived.getByText('这条将被归档，不再出现在经验库。', { exact: true }).waitFor()
  assert.equal(await archived.getByLabel('同时归档的经验', { exact: true }).count(), 1)
  const archivedText = await archived.innerText()
  for (const text of ['旧查询副本 · v1', '归档后', '当前经验']) assert.ok(archivedText.includes(text), '归档审阅缺少「' + text + '」\n' + archivedText)
  await archived.getByRole('button', { name: '关闭', exact: true }).last().click()
  await archived.waitFor({ state: 'hidden' })
}

// 2. 单条通过：busy 期间按钮禁用，完成后只提交这一条并刷新待审批。
async function singleApprove(page) {
  await page.goto(`http://127.0.0.1:${port}/?case=hold`)
  await page.getByText('待审批 1 条', { exact: true }).waitFor()
  await page.getByLabel('待审批变更', { exact: true }).getByRole('button', { name: '更新「订单汇总」', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '待审批变更', exact: true })
  await dialog.getByRole('button', { name: '通过这条', exact: true }).click()
  await page.waitForFunction(() => window.fixture.calls.some(item => item.action === 'template-tidy-apply'))
  assert.equal(await dialog.getByRole('button', { name: '通过这条', exact: true }).isDisabled(), true, '审批进行中按钮必须禁用')
  await page.evaluate(() => window.fixture.release())
  await page.getByText('已通过 1 条。', { exact: true }).waitFor()
  await page.getByText('待审批 1 条', { exact: true }).waitFor({ state: 'hidden' })
  const single = (await calls(page, 'template-tidy-apply')).at(-1)
  assert.equal(single.body.batchId, 'b1')
  assert.deepEqual(single.body.ids, ['upd-1'], '单条通过只提交该条 id')
}

// 3. 部分成功：成功条目提示 + 失败原因 + 剩余待审批继续展示；随后可整批驳回。
async function partialThenReject(page) {
  await page.goto(`http://127.0.0.1:${port}/?case=partial`)
  await page.getByText('待审批 2 条', { exact: true }).waitFor()
  await page.getByRole('button', { name: '全部通过', exact: true }).click()
  await page.getByText('已通过 1 条。', { exact: true }).waitFor()
  await page.getByText('归档目标已变化，请刷新后重试。', { exact: true }).waitFor()
  await page.getByText('待审批 1 条', { exact: true }).waitFor()
  const partial = (await calls(page, 'template-tidy-apply')).at(-1)
  assert.equal(partial.body.ids, undefined, '整批通过不应携带 ids')
  await page.getByRole('button', { name: '全部驳回', exact: true }).click()
  await page.getByText('已驳回。', { exact: true }).waitFor()
  await page.getByText('待审批 1 条', { exact: true }).waitFor({ state: 'hidden' })
  const rejected = (await calls(page, 'template-tidy-reject')).at(-1)
  assert.equal(rejected.body.batchId, 'b1')
  assert.equal(rejected.body.ids, undefined, '整批驳回不应携带 ids')
}

// 4. 审批服务失败：错误可见且按钮恢复可点，待审批不丢。
async function failureKeepsRetry(page) {
  await page.goto(`http://127.0.0.1:${port}/?case=fail`)
  await page.getByText('待审批 1 条', { exact: true }).waitFor()
  await page.getByRole('button', { name: '全部通过', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: '审批服务不可用。' }).waitFor()
  await page.getByText('待审批 1 条', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '全部通过', exact: true }).isEnabled(), true, '失败后必须允许重试')
}

// 5. 整批通过：清空横幅。
async function approveAll(page) {
  await page.goto(`http://127.0.0.1:${port}/?case=all`)
  await page.getByText('待审批 2 条', { exact: true }).waitFor()
  await page.getByRole('button', { name: '全部通过', exact: true }).click()
  await page.getByText('已通过 2 条。', { exact: true }).waitFor()
  await page.getByText('待审批 2 条', { exact: true }).waitFor({ state: 'hidden' })
}

try {
  for (const [label, run] of [
    ['entry-and-review', entryAndReview],
    ['single-approve', singleApprove],
    ['partial-and-reject', partialThenReject],
    ['failure-keeps-retry', failureKeepsRetry],
    ['approve-all', approveAll],
  ]) await withPage(label, run)
  console.log('PASS QueriesPage 审批：入口/单条审阅/归档目标/差异、busy 禁用、部分成功、失败可重试、整批通过')
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
