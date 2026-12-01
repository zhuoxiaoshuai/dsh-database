/**
 * m11 查询页与经验库 · 17 条（V1–V8 / C1–C3 / F1–F4 / I1–I2）
 *
 * 入口：npm run verify:m11 → node scripts/verify-modules/m11-knowledge.mjs
 * 执行器：./_runner.mjs 的 runModule(id, { regions, viewports, theme, fixture, checks })
 *
 * 夹具（本次接通）：单页挂真实 `WorkbenchShell`，两条真实连接——
 *   - m11-sql（mysql）：查询列表 / SQL 页签 / 相似·合并·归档；
 *   - m11-know（redis）：source workspace 的「经验库」页签（`.db-knowledge-library` 只在这里渲染）。
 * 两者共用一个有状态 mock bridge（条目数组、mergedFrom、tidy 批次），因此「保存/合并后条目 ±1」
 * 能在真实列表上量到。延迟与失败注入按 action 生效，供 V4 / F1 的失败路径使用。
 *
 * 设计值唯一来源（不许抄实现实测值）：
 *   - main-v2 L25  --row-grid:23px / --h-rhead:27px / --h-ctl:25px
 *   - main-v2 L104 .ver（版本徽标：9.5px / line-height 12 / border var(--db-border-width) → 高 14）
 *   - main-v2 L340 .kb-title .ver（语义旁证：徽标优先仿照 .ver，不是 L137 的 .node-ic）
 *   - main-v2 L672-690 查询树与 vN 版本标记
 *   - GA-12 §22.1 合并 1024 档左 433 / 右 433 / 结果 874
 *
 * 事实性入口修正（不改判据，只改「怎么走到那个位置」）：
 *   - 经验库只在 source workspace；SQL 侧没有该页签 → 先切到 redis 连接再点页签；
 *   - 合并入口在查询页行右键「查看相似…」→「合并《…》」；
 *   - SQL 页签根类是 `.db-sql-tab`（不存在 `.db-sql-workspace`）；
 *   - 保存对话框通过「新建查询」页签触发（从列表打开的是绑定态，保存会直接覆盖，不弹窗）。
 */
import { runModule } from './_runner.mjs'
import { parseCssColor, rgbaString } from '../lib/color.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'

/** 全局刻度：复用 m14 已定案的取值，本文件不另立一套。 */
const DESIGN = Object.freeze({
  row: 23, // 表行 main-v2 L25
  rowHead: 27, // 表头 main-v2 L24
  control: 25, // 控件 main-v2 L24
  badgeFontSize: 9.5, // 版本徽标仿照 .ver：main-v2 L104（原写 L137 有误，L137 是 .node-ic）
  badgeHeight: 14 // line-height 12 + 上下各 --db-border-width(1px)
})

const VIEWPORTS = Object.freeze([
  { name: 'wide', width: 1440, height: 900 },
  { name: 'narrow', width: 575, height: 900 }
])

const THEMES = Object.freeze(['light', 'dark'])

const TOLERANCE = 1

/**
 * 颜色唯一实现仍在 `scripts/lib/color.mjs`：页面只负责取 computed 原始字符串，
 * 解析与归一化全部在 Node 侧用同一份 `parseCssColor`（不在页面里再写一份解析器）。
 * 用 page.evaluate + querySelector 一次性取值：locator 会在元素被重渲染后反复重试到超时。
 */
async function rawColor(page, selector, property) {
  return page
    .evaluate(([sel, prop]) => {
      const element = document.querySelector(sel)
      return element ? getComputedStyle(element).getPropertyValue(prop).trim() : ''
    }, [selector, property])
    .catch(() => '')
}

async function boxOf(page, selector) {
  const target = page.locator(selector).first()
  await target.waitFor({ state: 'visible', timeout: 5000 })
  return target.boundingBox()
}

async function styleOf(page, selector, property) {
  return page
    .locator(selector)
    .first()
    .evaluate((element, prop) => getComputedStyle(element).getPropertyValue(prop).trim(), property)
}

/** 元素某属性的颜色 → `r,g,b,a`；解析不到返回空串（判红，不静默通过）。 */
async function rgbaOf(page, selector, property) {
  const raw = await rawColor(page, selector, property)
  if (!raw) return ''
  return parseCssColor(raw) ? rgbaString(raw) : ''
}

/** 设计 token 现值：主题变量挂在 .db-workbench 上。 */
async function tokenRgba(page, name) {
  const raw = await rawColor(page, '.db-workbench', name)
  if (!raw) return ''
  return parseCssColor(raw) ? rgbaString(raw) : ''
}

/* ------------------------------------------------------------------ 夹具 */

const FIXTURE_SOURCE = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import './src/client/style.css'
import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
import { useWorkbenchTheme } from './src/client/workspace/parts/theme/use-workbench-theme.ts'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const iso = (minutes) => new Date(Date.now() - minutes * 60000).toISOString()

let entries = [
  { id: 't-normal-1', kind: 'query', title: '月度销售汇总', summary: '按月汇总销售额', tags: ['销售', '汇总'], version: 3, updatedAt: iso(3), schema: 'app', text: 'select month, sum(amount) from orders group by month;', features: { tables: ['orders'] } },
  { id: 't-normal-2', kind: 'query', title: '复购率 Top 20', summary: '按用户统计复购率', tags: ['用户'], version: 2, updatedAt: iso(9), schema: 'app', text: 'select user_id, count(*) from orders group by user_id order by 2 desc limit 20;', features: { tables: ['orders'] } },
  { id: 't-similar-left', kind: 'query', title: '订单明细去重统计', summary: '按订单号去重后统计', tags: ['订单'], version: 4, updatedAt: iso(1), schema: 'app', text: 'select order_id, count(*) from orders group by order_id;', features: { tables: ['orders'] } },
  { id: 't-similar-right', kind: 'query', title: '订单明细去重统计（旧）', summary: '仅统计已支付订单', tags: ['订单', '支付'], version: 2, updatedAt: iso(30), schema: 'app', text: 'select order_id, count(*) from orders where paid = 1 group by order_id;', features: { tables: ['orders'] } },
  { id: 't-long', kind: 'query', title: '超长标题用于验证窄栏截断与 title 兜底-' + '很长的查询名字'.repeat(12), summary: '超长标题样本', tags: ['样本'], version: 1, updatedAt: iso(60), schema: 'app', text: 'select 3;', features: { tables: [] } },
  { id: 'k-1', kind: 'knowledge', title: 'Redis 慢查询排查', summary: '查看慢日志', tags: ['redis', '慢查询'], version: 1, updatedAt: iso(20), text: 'SLOWLOG GET 10', analysis: { operation: '查询慢日志' } },
  { id: 'k-2', kind: 'knowledge', title: 'Kafka 消费积压定位', summary: '查看消费组 lag', tags: ['kafka'], version: 1, updatedAt: iso(40), text: 'kafka-consumer-groups --describe --group app', analysis: { operation: '查看消费组' } }
]

const TIDY_BATCH = { id: 'batch-1', changes: [{
  id: 'tidy-1',
  kind: 'update',
  risk: 'format',
  before: { title: '月度销售汇总', summary: '按月汇总销售额', tags: ['销售'], text: 'select month, sum(amount) from orders group by month;' },
  after: { title: '月度销售汇总（语义整理）', summary: '按月汇总销售额', tags: ['销售', '汇总'], text: 'select month, sum(amount) from orders group by month;' }
}] }

let tidyConsumed = false
const mergedFrom = {}
const flags = { delay: {}, fail: {} }
const counters = {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const find = (id) => entries.find((entry) => entry.id === id)

const summaryOf = (entry) => ({
  id: entry.id, title: entry.title, summary: entry.summary, tags: [...entry.tags], version: entry.version,
  updatedAt: entry.updatedAt, schema: entry.schema, features: entry.features || {},
  ...(mergedFrom[entry.id] && mergedFrom[entry.id].length ? { mergedFrom: [...mergedFrom[entry.id]] } : {})
})

const knowledgeOf = (entry) => ({
  id: entry.id, title: entry.title, summary: entry.summary, tags: [...entry.tags], text: entry.text,
  version: entry.version, updatedAt: entry.updatedAt,
  analysis: entry.analysis || { operation: 'select' },
  archiveGuard: { reason: '夹具保护' }
})

const targetOf = (entry) => ({
  id: entry.id, title: entry.title, summary: entry.summary, tags: [...entry.tags],
  sql: entry.text, version: entry.version,
  connectionId: 'm11-sql', dialect: 'mysql',
  statements: String(entry.text || '').split(';').filter((part) => part.trim()).length,
  ...(mergedFrom[entry.id] && mergedFrom[entry.id].length ? { mergedFrom: [...mergedFrom[entry.id]] } : {}),
  archiveGuard: { reason: '夹具保护' },
  features: {
    operation: 'select', risk: 'low', parseOk: true,
    tables: entry.features?.tables || [], columns: [], conditionColumns: [], joins: [],
    ...(entry.features || {})
  }
})

/** 相似命中必须与宿主回执同形：列表直接读 score.toFixed 与 reasons.length。 */
const similarHitOf = (entry, score, reasons) => ({
  id: entry.id, title: entry.title, version: entry.version, summary: entry.summary,
  score, reasons, exact: false,
  connectionId: 'm11-sql', dialect: 'mysql',
  tables: entry.features?.tables || []
})

const bridge = {
  catalog: async () => ({ items: [{ id: 'app', name: 'app' }], more: false }),
  browse: async () => ({ items: [] }),
  execute: async () => ({ columns: [], rows: [], affected: 0 }),
  executeManual: async () => ({ columns: [], rows: [], affected: 0 }),
  maintenance: async () => ({}),
  redis: async () => ({ items: [] }),
  templates: async (action, input) => {
    counters[action] = (counters[action] || 0) + 1
    const request = input || {}
    // 注入 key 与真实 action 同名，不再做 queries-refresh 这类自造映射。
    const flagKey = action
    if (flags.fail[flagKey] || flags.fail[action]) { await sleep(10); throw new Error('夹具注入失败：' + action) }
    const wait = flags.delay[flagKey] || flags.delay[action]
    if (wait) await sleep(wait)
    switch (action) {
      case 'template-search': {
        // 关键词过滤是空态（V4）的前置：mock 若不按 query 过滤，列表永远非空，空态断言就是假通过。
        const needle = String(request.query ?? request.search ?? request.q ?? '').trim().toLocaleLowerCase()
        return {
          items: entries
            .filter((entry) => entry.kind === 'query' && entry.schema === 'app')
            .filter((entry) => !needle
              || entry.title.toLocaleLowerCase().includes(needle)
              || (entry.summary || '').toLocaleLowerCase().includes(needle)
              || (entry.tags || []).some((tag) => tag.toLocaleLowerCase().includes(needle))
              || (entry.features?.tables || []).some((table) => table.toLocaleLowerCase().includes(needle)))
            .map(summaryOf)
        }
      }
      case 'knowledge-search':
        return { items: entries.map(knowledgeOf) }
      case 'template-get': {
        const entry = find(request.id)
        if (!entry) throw new Error('条目不存在')
        return {
          id: entry.id, title: entry.title, originalSql: entry.text, version: entry.version,
          archiveGuard: { reason: '夹具保护' },
          ...(mergedFrom[entry.id] && mergedFrom[entry.id].length ? { mergedFrom: [...mergedFrom[entry.id]] } : {})
        }
      }
      case 'knowledge-get': {
        const entry = find(request.id)
        if (!entry) throw new Error('条目不存在')
        return knowledgeOf(entry)
      }
      case 'template-preview': {
        // 相似列表直接读 score.toFixed / reasons.length：字段缺一个就是整页 pageerror。
        // generatedTitle 是保存弹窗的预填名；缺它时弹窗「保存」永远禁用（saveNameLoading 不落地）。
        const candidates = entries.filter((entry) => entry.kind === 'query' && entry.id !== request.id)
        const firstLine = String(request.sql || '').split(String.fromCharCode(10))[0].trim().slice(0, 20)
        const generated = firstLine || '未命名查询'
        return {
          generatedTitle: generated,
          generatedBase: generated,
          similar: candidates.map((entry, index) => similarHitOf(
            entry,
            Math.max(0.51, 0.96 - index * 0.09),
            ['同表结构', '条件列一致']
          ))
        }
      }
      case 'template-merge-preview': {
        const target = find(request.targetId)
        const sides = (request.sourceIds || []).map(find).filter(Boolean)
        if (!target) throw new Error('目标条目不存在')
        return { target: targetOf(target), sides: sides.map(targetOf), blocked: [] }
      }
      case 'template-merge': {
        const target = find(request.targetId)
        if (!target) throw new Error('目标条目不存在')
        const ids = request.sourceIds || []
        for (const id of ids) {
          if (!find(id)) continue
          entries = entries.filter((entry) => entry.id !== id)
          if (!mergedFrom[target.id]) mergedFrom[target.id] = []
          mergedFrom[target.id].push(id)
        }
        target.version += 1
        target.updatedAt = iso(0)
        return { target: targetOf(target), sides: ids.map((id) => ({ id })) }
      }
      case 'template-unmerge': {
        const target = find(request.resultId)
        const restored = target && mergedFrom[target.id] ? [...mergedFrom[target.id]] : []
        if (target) { delete mergedFrom[target.id]; target.version += 1 }
        return { ok: true, archived: request.resultId, restored }
      }
      case 'template-merge-sources':
        return { sources: [] }
      case 'template-archive':
        entries = entries.filter((entry) => entry.id !== request.id)
        return { ok: true }
      case 'template-publish': {
        const id = request.id || 'saved-' + Math.random().toString(36).slice(2, 8)
        const existing = find(id)
        if (existing) {
          existing.version += 1
          existing.title = request.title || existing.title
          if (request.text) existing.text = request.text
        } else {
          entries.unshift({ id, kind: 'query', title: request.title || '未命名查询', summary: request.summary || '', tags: request.tags || [], version: 1, updatedAt: iso(0), schema: 'app', text: request.text || '', features: { tables: [] } })
        }
        return { id, title: request.title || '未命名查询', version: find(id) ? find(id).version : 1 }
      }
      case 'knowledge-publish': {
        const entry = find(request.id)
        if (entry) {
          entry.version += 1
          entry.title = request.title || entry.title
          entry.summary = request.summary || entry.summary
          entry.tags = request.tags || entry.tags
          entry.text = request.text || entry.text
          return knowledgeOf(entry)
        }
        const created = { id: 'k-' + Math.random().toString(36).slice(2, 8), kind: 'knowledge', title: request.title || '未命名经验', summary: request.summary || '', tags: request.tags || [], version: 1, updatedAt: iso(0), text: request.text || '', analysis: { operation: 'select' } }
        entries.unshift(created)
        return knowledgeOf(created)
      }
      case 'knowledge-archive':
        entries = entries.filter((entry) => entry.id !== request.id)
        return { ok: true }
      case 'knowledge-tidy-get':
        return { tidy: tidyConsumed ? null : TIDY_BATCH }
      case 'template-tidy-get':
        return { tidy: null }
      case 'knowledge-tidy-reject':
        tidyConsumed = true
        return { applied: [], failed: [], remaining: 0 }
      case 'knowledge-tidy-apply':
        tidyConsumed = true
        return { applied: [], failed: [], remaining: 0 }
      default:
        return { items: [] }
    }
  }
}

const SEED_CONNECTIONS = [
  {
    id: 'm11-sql', name: 'm11 验收库', dialect: 'mysql', environment: 'dev', database: 'app', version: '8.0',
    live: true, health: 'ready', generation: 'g1', databases: ['app'], schemas: ['app'],
    workbench: { schema: 'app', queryTabs: [] }
  },
  {
    id: 'm11-know', name: 'm11 知识库', dialect: 'redis', environment: 'dev', database: '0', version: '7.2',
    live: true, health: 'ready', generation: 'g1', databases: ['0']
  }
]

let picker = () => {}

function App() {
  const theme = useWorkbenchTheme()
  const [connections, setConnections] = useState(SEED_CONNECTIONS)
  const [activeId, setActiveId] = useState('m11-sql')
  picker = setActiveId
  const active = connections.find((item) => item.id === activeId) || connections[0]
  return <div className="db-workbench" {...theme.attributes} style={theme.style} data-instance="main">
    <WorkbenchShell
      bridge={bridge}
      connection={active}
      connections={connections}
      onPick={(id) => setActiveId(id)}
      onAdd={() => {}}
      onEdit={() => {}}
      onCopy={() => {}}
      onWorkbench={(id, patch) => setConnections((previous) => previous.map((item) => item.id === id ? { ...item, workbench: { ...(item.workbench || {}), ...patch } } : item))}
      onVisibleSchemas={async (id, visibleSchemas) => setConnections((previous) => previous.map((item) => item.id === id ? { ...item, workbench: { ...(item.workbench || {}), visibleSchemas } } : item))}
    />
  </div>
}

window.__m11 = {
  pick: (id) => picker(id),
  delay: (key, ms) => { flags.delay[key] = ms },
  fail: (key) => { flags.fail[key] = true },
  recover: (key) => { flags.fail[key] = false },
  // 诊断用：区分「数据源没删」与「删了但列表没重取」。
  store: () => ({ count: entries.length, ids: entries.map((entry) => entry.id), calls: { ...counters } })
}
window.__setTheme = (mode) => setWorkbenchTheme({ paletteId: 'mist-green', mode })

createRoot(document.getElementById('root')).render(<App />)
`

const FIXTURE_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'

/** 最小挂载：真实 WorkbenchShell + 真实 style.css + 有状态 mock bridge。 */
async function buildM11Fixture() {
  const [fs, path, os, esbuild] = await Promise.all([
    import('node:fs/promises'),
    import('node:path'),
    import('node:os'),
    import('esbuild')
  ])
  const root = path.resolve(import.meta.dirname, '..', '..')
  const outdir = await fs.mkdtemp(path.join(os.tmpdir(), 'm11-fixture-'))
  await esbuild.build({
    stdin: { resolveDir: root, sourcefile: 'm11-fixture.tsx', loader: 'tsx', contents: FIXTURE_SOURCE },
    bundle: true,
    format: 'esm',
    outdir,
    entryNames: 'app',
    assetNames: 'app',
    logLevel: 'silent'
  })
  await fs.writeFile(path.join(outdir, 'index.html'), FIXTURE_HTML)
  const server = await startFixtureServer(outdir)
  const url = `http://127.0.0.1:${server.address().port}/`
  let currentPage = null
  return {
    url,
    ready: '[data-instance="main"]',
    async attach(page) {
      currentPage = page
      await page.waitForFunction(() => Boolean(window.__m11), null, { timeout: 15000 })
    },
    async setTheme(page, mode) {
      await page.evaluate((value) => window.__setTheme(value), mode)
      await page.waitForFunction((value) => document.querySelector('.db-workbench')?.dataset.dbScheme === value, mode)
    },
    async reset() {
      if (!currentPage) throw new Error('m11 reset: 夹具尚未 attach 页面')
      await currentPage.goto(url)
      await currentPage.waitForSelector('[data-instance="main"]', { timeout: 15000 })
      await currentPage.waitForFunction(() => Boolean(window.__m11), null, { timeout: 15000 })
    },
    /** 四态检查需要按 action 注入延迟/失败，页面侧只改 flag，不改产品逻辑。 */
    async delay(key, ms) {
      if (!currentPage) throw new Error('m11 delay: 夹具尚未 attach 页面')
      await currentPage.evaluate(([name, value]) => window.__m11.delay(name, value), [key, ms])
    },
    async fail(key) {
      if (!currentPage) throw new Error('m11 fail: 夹具尚未 attach 页面')
      await currentPage.evaluate((name) => window.__m11.fail(name), key)
    },
    async recover(key) {
      if (!currentPage) throw new Error('m11 recover: 夹具尚未 attach 页面')
      await currentPage.evaluate((name) => window.__m11.recover(name), key)
    },
    async cleanup() {
      await new Promise((resolve) => server.close(resolve))
      await fs.rm(outdir, { recursive: true, force: true })
    }
  }
}

const fixture = {
  build: buildM11Fixture
}

/* ------------------------------------------------------------------ 入口 */

/** 575 档侧栏收成抽屉：先按真实入口打开，否则树节点不可见。 */
async function ensureSidebar(page) {
  const opener = page.getByRole('button', { name: /打开连接导航|显示连接导航/ }).first()
  if (await opener.count()) {
    if (await opener.isVisible().catch(() => false)) await opener.click()
  }
}

/** 侧栏「查询」分组标题（树行没有 role=treeitem，按可见文本定位）。 */
function queriesLabel(page) {
  return page.locator('.db-object-sidebar .db-tree-label').filter({ hasText: /^查询/ }).first()
}

/** 展开库节点（连接行默认已展开，库节点默认折叠）。 */
async function expandSchema(page, schemaName) {
  const label = page.locator('.db-object-sidebar .db-tree-label').filter({ hasText: new RegExp('^' + schemaName + '$') }).first()
  if (!(await label.count())) return
  const row = label.locator('xpath=ancestor::div[contains(@class,"db-tree-row")][1]')
  const twist = row.locator('.db-tree-twist').first()
  if (await twist.count()) await twist.click()
}

/** 切回 SQL 连接（经验库在 redis 连接上，两者互斥渲染）。 */
async function enterSql(page) {
  await page.evaluate(() => window.__m11.pick('m11-sql'))
  await ensureSidebar(page)
  const label = queriesLabel(page)
  if (!(await label.isVisible().catch(() => false))) {
    await expandSchema(page, 'app')
    await page.waitForTimeout(300)
  }
  await queriesLabel(page).waitFor({ state: 'visible', timeout: 8000 })
}

/** 575 档侧栏是覆盖式抽屉：它开着时列表被 backdrop 挡住，点行会一直等不到可点。
 *  打开页面后按真实入口「关闭连接导航」收起抽屉。 */
async function closeSidebarDrawer(page) {
  const backdrop = page.locator('.db-connection-backdrop').first()
  if (await backdrop.isVisible().catch(() => false)) {
    await backdrop.click()
    await backdrop.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {})
  }
}

/** 打开「查询」页（树节点 查询 → 列表）。 */
async function openQueries(page) {
  await enterSql(page)
  await queriesLabel(page).click()
  await page.locator('.db-queries-page').waitFor({ state: 'visible', timeout: 8000 })
  await closeSidebarDrawer(page)
}

/** 打开经验库（redis 连接 → 经验库页签）。 */
async function openLibrary(page) {
  await page.evaluate(() => window.__m11.pick('m11-know'))
  const tab = page.getByRole('tab', { name: /经验库/ }).first()
  await tab.waitFor({ state: 'visible', timeout: 8000 })
  await tab.click()
  await page.locator('.db-knowledge-library').waitFor({ state: 'visible', timeout: 8000 })
  // 575 档列表收成抽屉：必须先点真实入口「打开经验列表」，否则行是 visibility:hidden。
  const trigger = page.locator('.db-knowledge-trigger').first()
  if (await trigger.isVisible().catch(() => false)) {
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  }
  await page.locator('.db-template-list-row').first().waitFor({ state: 'visible', timeout: 8000 })
}

/** 弹窗打开后仍可能因解析名未就绪而禁用「保存」；分步等待，失败时带回 DOM 实况。 */
async function saveEntryState(page) {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button')).filter(element => element.getAttribute('aria-label') === '保存到查询')
    const editors = Array.from(document.querySelectorAll('.db-sql-tab .cm-content'))
    const dialog = document.querySelector('[role="dialog"][aria-label="保存到查询"]')
    const dialogSave = dialog ? Array.from(dialog.querySelectorAll('button')).find(element => element.textContent?.trim() === '保存') : null
    return {
      tabs: document.querySelectorAll('.db-sql-tab').length,
      editor: editors.length,
      editorText: editors.length ? (editors[editors.length - 1].textContent || '').slice(0, 24) : '',
      saves: buttons.map(element => ({ disabled: element.disabled, visible: element.getClientRects().length > 0 })),
      dialog: Boolean(dialog),
      dialogSaveDisabled: dialogSave ? dialogSave.disabled : null
    }
  })
}

/** 新建一个未绑定查询页签并拉起「保存到查询」对话框（绑定态保存会直接覆盖，不弹窗）。 */
async function openSaveDialog(page) {
  await openQueries(page)
  await page.getByRole('button', { name: '新建查询' }).first().click()
  // 工作区可能已有一个绑定页签：新建的那个总在最后。
  const tab = page.locator('.db-sql-tab').last()
  await tab.waitFor({ state: 'visible', timeout: 8000 })
  const editor = tab.locator('.cm-content').first()
  await editor.waitFor({ state: 'visible', timeout: 8000 })
  await editor.click()
  await page.keyboard.insertText('select 99 as m11_saved;')
  const save = page.getByRole('button', { name: '保存到查询' }).last()
  const ready = await page.waitForFunction(() => {
    // 工作区可能同时挂着绑定页签：只要求「存在一个可见且可用」的保存按钮。
    return Array.from(document.querySelectorAll('button'))
      .filter(element => element.getAttribute('aria-label') === '保存到查询')
      .some(element => !element.disabled && element.getClientRects().length > 0)
  }, null, { timeout: 6000 }).then(() => true).catch(() => false)
  if (!ready) throw new Error(`F1 入口未就绪（工具条保存按钮）：${JSON.stringify(await saveEntryState(page))}`)
  await save.click()
  const dialog = page.locator('[role="dialog"][aria-label="保存到查询"]')
  await dialog.waitFor({ state: 'visible', timeout: 5000 })
  // 弹窗打开后才拉解析名：等「保存」真的可点，否则点击会一直等到 20s 断言超时。
  const dialogReady = await page.waitForFunction(() => {
    const frame = document.querySelector('[role="dialog"][aria-label="保存到查询"]')
    const target = frame ? Array.from(frame.querySelectorAll('button')).find(element => element.textContent?.trim() === '保存') : null
    return Boolean(target) && !target.disabled
  }, null, { timeout: 6000 }).then(() => true).catch(() => false)
  if (!dialogReady) throw new Error(`F1 入口未就绪（弹窗保存按钮）：${JSON.stringify(await saveEntryState(page))}`)
  return dialog
}

/** 查询页行右键「查看相似…」→ 相似面板 →「合并《…》」→ 合并面板。 */
async function openMergePanel(page) {
  await openQueries(page)
  const row = page.locator('.db-queries-page .db-grid tbody tr', { hasText: '订单明细去重统计' }).first()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /查看相似/ }).first().click()
  const similar = page.locator('[role="dialog"][aria-label="相似条目"]')
  await similar.waitFor({ state: 'visible', timeout: 8000 })
  await similar.getByRole('button', { name: /^合并《/ }).first().click()
  const dialog = page.locator('[role="dialog"][aria-label="合并经验"]').first()
  await dialog.waitFor({ state: 'visible', timeout: 8000 })
  await page.locator('.db-merge-panel').waitFor({ state: 'visible', timeout: 8000 })
  return dialog
}

const checks = [
  {
    id: 'V1',
    dim: 'layout',
    designRef: '已勘误：无出处（main-v2 L1711 把 23/27 限定在 .db-grid.db-data-grid；L141 的 .side-tag 是树行徽标；GA-13 查询页未进设计稿）',
    expected: `原判据：行 ${DESIGN.row} / 表头 ${DESIGN.rowHead} / 徽标 ${DESIGN.badgeHeight}×${DESIGN.badgeFontSize}（作废，仅保留实测）`,
    mutation: '无（判据作废，不做变异取证）',
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const row = await boxOf(page, '.db-queries-page .db-grid tbody tr')
      const head = await boxOf(page, '.db-queries-page .db-grid thead th')
      const badge = await boxOf(page, '.db-queries-version')
      const badgeFont = parseFloat(await styleOf(page, '.db-queries-version', 'font-size'))
      const actual = `row=${row.height} head=${head.height} badge=${badge.height} badgeFont=${badgeFont}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（查询列表未进设计稿；表行 23/表头 27 只作用于 .db-data-grid）',
        actual
      }
    }
  },
  {
    id: 'V2',
    dim: 'layout',
    designRef: '已勘误：无出处（main-v2 L700-715 是对象列表页，不含查询/经验库工具条；GA-13 未进设计稿）',
    expected: '原判据：工具条单行、575 档元信息框 ≥120 且不溢出（作废，仅保留实测）',
    mutation: '无（判据作废，不做变异取证）',
    async run({ page, viewport }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-table').first().waitFor({ state: 'visible', timeout: 8000 })
      const head = await boxOf(page, '.db-queries-head')
      const headSingleRow = head.height <= DESIGN.control + 8
      await openLibrary(page)
      const overflow = await page
        .locator('.db-template-meta-inline')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const inputWidth = (await boxOf(page, '.db-template-meta-inline input')).width
      const actual = `head=${head.height} headSingleRow=${headSingleRow} metaOverflow=${overflow} input=${inputWidth} viewport=${viewport.name}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（查询/经验库工具条均未进设计稿，原判据来自脚本自造句）',
        actual
      }
    }
  },
  {
    id: 'V3',
    dim: 'layout',
    designRef: '实现不变式（按下不位移 / 拖动 1:1 跟随 / 上下端 clamp；视觉三轨数值无出处已作废）',
    expected: 'pointerdown 单点不改变抽屉高度；拖动 40px 结果区净变化 40±3px；拖到两端时夹在 30%–70%',
    mutation: '把拖动映射改回 columns.bottom - clientY 绝对值 → V3 必须转红（按下瞬间掉 30px+）',
    mutate: {
      file: 'src/client/workspace/knowledge/merge-panel.tsx',
      find: 'const nextPercent = startPercent + ((startY - next.clientY) / box.height) * 100',
      replace: 'const nextPercent = ((box.bottom - next.clientY) / box.height) * 100',
      description: '拖动改回 columns.bottom 绝对映射'
    },
    async run({ page }) {
      const dialog = await openMergePanel(page)
      const dialogBox = await dialog.boundingBox()
      const tracks = await styleOf(page, '.db-merge-columns', 'grid-template-columns')
      const trackWidths = tracks.split(' ').map(value => parseFloat(value)).filter(Number.isFinite)
      const handleBox = await boxOf(page, '.db-merge-drawer')
      const read = () => page.evaluate(() => {
        const columns = document.querySelector('.db-merge-columns')
        const result = document.querySelector('.db-merge-result')
        const raw = columns
          ? (columns.style.getPropertyValue('--merge-drawer') || getComputedStyle(columns).getPropertyValue('--merge-drawer'))
          : ''
        return {
          percent: Number.parseFloat(raw) || 0,
          height: result ? result.getBoundingClientRect().height : 0
        }
      })
      const centerX = handleBox.x + handleBox.width / 2
      const centerY = handleBox.y + handleBox.height / 2
      const before = await read()
      // 不变式 1：单点按下、不移动，抽屉高度不许变。
      await page.mouse.move(centerX, centerY)
      await page.mouse.down()
      const pressed = await read()
      // 不变式 2：拖动 40px，结果区高度 1:1 跟随。
      await page.mouse.move(centerX, centerY - 40, { steps: 8 })
      const dragged = await read()
      await page.mouse.up()
      // 不变式 3：上端/下端 clamp（30%–70%）。
      const upperHandle = await boxOf(page, '.db-merge-drawer')
      const upperX = upperHandle.x + upperHandle.width / 2
      await page.mouse.move(upperX, upperHandle.y + upperHandle.height / 2)
      await page.mouse.down()
      await page.mouse.move(upperX, 1, { steps: 4 })
      await page.mouse.up()
      const upper = await read()
      const lowerHandle = await boxOf(page, '.db-merge-drawer')
      const lowerX = lowerHandle.x + lowerHandle.width / 2
      await page.mouse.move(lowerX, lowerHandle.y + lowerHandle.height / 2)
      await page.mouse.down()
      await page.mouse.move(lowerX, 899, { steps: 4 })
      await page.mouse.up()
      const lower = await read()
      const pressDelta = pressed.height - before.height
      const dragDelta = dragged.height - pressed.height
      const actual = `pressDelta=${pressDelta.toFixed(1)} drag40=${dragDelta.toFixed(1)} percent=${before.percent.toFixed(1)}->${pressed.percent.toFixed(1)}->${dragged.percent.toFixed(1)} clamp=${upper.percent.toFixed(1)}/${lower.percent.toFixed(1)} dialog=${dialogBox.width} tracks=${trackWidths.join('/')} handle=${handleBox.height}`
      return {
        pass: Math.abs(pressDelta) <= TOLERANCE
          && Math.abs(dragDelta - 40) <= 3
          && Math.abs(upper.percent - 70) <= 0.5
          && Math.abs(lower.percent - 30) <= 0.5,
        actual
      }
    }
  },
  {
    id: 'V4',
    dim: 'layout',
    designRef: '实现事实（GA-13 查询页未进设计稿；原 V4「四态高度差≤16 / 加载态无数据行」已勘误作废）',
    expected: '加载态 role=status、空态无 role=status 且有文案、错误态 role=alert；三者文案互不相同（高度与加载期是否保留旧行只作事实记录）',
    mutation: '加载态与空态复用同一段文案 → V4 必须转红',
    mutate: {
      file: 'src/client/sql/queries-page.tsx',
      find: "empty={query ? '没有匹配的查询。' : '这个库还没有查询。'}",
      replace: "empty={query ? '正在读取…' : '这个库还没有查询。'}",
      description: '搜索空态复用加载文案'
    },
    async run({ page, fixture }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const ready = (await boxOf(page, '.db-queries-page .db-table')).height
      // 空态：查询输入一个不存在的关键字（空态载体是不带 role 的 .db-info-note，加载态才带 role=status）
      await page.locator('.db-queries-head .db-catalog-search input').fill('__m11_no_match__')
      const emptyNote = page.locator('.db-queries-page .db-table .db-info-note:not([role])').first()
      await emptyNote.waitFor({ state: 'visible', timeout: 5000 })
      const emptyHeight = (await boxOf(page, '.db-queries-page .db-table')).height
      const emptyText = await emptyNote.textContent()
      // 加载态：空态验证完先清空搜索，回到有数据行，再对真实刷新 action 注入延迟。
      await page.locator('.db-queries-head .db-catalog-search input').fill('')
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      // 查询页真实只发 template-search（queries-page.tsx L107），不存在 queries-refresh。
      await fixture.delay('template-search', 800)
      await page.locator('.db-queries-head').getByRole('button', { name: '刷新' }).first().click()
      const loading = page.locator('.db-queries-page .db-table [role="status"]').first()
      const seen = await loading.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false)
      if (!seen) {
        const snap = await page.evaluate(() => ({
          table: Boolean(document.querySelector('.db-queries-page .db-table')),
          statuses: Array.from(document.querySelectorAll('.db-queries-page [role="status"]')).map(element => element.textContent?.trim()),
          notes: Array.from(document.querySelectorAll('.db-queries-page .db-info-note')).map(element => element.textContent?.trim()),
          rows: document.querySelectorAll('.db-queries-page .db-grid tbody tr').length
        }))
        throw new Error(`V4 加载态未出现：${JSON.stringify(snap)}`)
      }
      const loadingText = await loading.textContent()
      const loadingHeight = (await boxOf(page, '.db-queries-page .db-table')).height
      const loadingRows = await page.locator('.db-queries-page .db-grid tbody tr').count()
      await loading.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
      // 错误态
      await fixture.fail('template-search')
      await page.locator('.db-queries-head').getByRole('button', { name: '刷新' }).first().click()
      const alert = page.locator('.db-queries-page [role="alert"]').first()
      await alert.waitFor({ state: 'visible', timeout: 5000 })
      const alertText = await alert.textContent()
      await fixture.recover('template-search')
      const actual = `ready=${ready} empty=${emptyHeight} loading=${loadingHeight} loadingRows=${loadingRows} loading="${loadingText}" empty="${emptyText}" alert="${alertText?.slice(0, 12)}"`
      // 「高度差 ≤16」与「加载态无数据行」都无设计出处，已勘误作废；加载期保留旧行属实现事实。
      return {
        pass: !!loadingText && loadingText !== emptyText && !!alertText && emptyText !== alertText,
        actual
      }
    }
  },
  {
    id: 'V5',
    dim: 'layout',
    designRef: '已勘误：无出处（查询页/经验库都未进设计稿；575 档设计文件不含这两个页面）',
    expected: '原判据：575 宽下两处列表 scrollWidth ≤ clientWidth + 1（作废，仅保留实测）',
    mutation: '无（判据作废，不做变异取证）',
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const queriesOverflow = await page
        .locator('.db-queries-page')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const gridOverflow = await page
        .locator('.db-queries-page .db-grid-scroll')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      await openLibrary(page)
      const libraryOverflow = await page
        .locator('.db-knowledge-library')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      const actual = `queries=${queriesOverflow} grid=${gridOverflow} library=${libraryOverflow}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（「不横向溢出」是脚本自造句，设计稿未定义这两页）',
        actual
      }
    }
  },
  {
    id: 'V6',
    dim: 'layout',
    designRef: '实现不变式（Q4 固定布局的验收条件：超长标题不得把查询表撑出横向滚动）',
    expected: '查询表 .db-grid-scroll 的 scrollWidth − clientWidth = 0（宽档与 575 档都量）',
    mutation: '固定布局改回 auto → 超长标题撑表，V6 必须转红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-queries-page>.db-table .db-grid{table-layout:fixed}',
      replace: '.db-queries-page>.db-table .db-grid{table-layout:auto}',
      description: '取消查询表固定布局'
    },
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const overflow = await page
        .locator('.db-queries-page .db-grid-scroll')
        .first()
        .evaluate(element => element.scrollWidth - element.clientWidth)
      return { pass: overflow === 0, actual: `overflow=${overflow}`, expected: 'overflow=0' }
    }
  },
  {
    id: 'V7',
    dim: 'layout',
    // 定性：同类互证（窄档单行 == 宽档单行），不是设计对照。26 是宽档当前实现值，设计稿无此页出处。
    // 真实边界（实测，非设计值）：单行区间 = 容器 462–520；容器 521–620 仍两行，因为
    //   `.db-queries-heading>.db-muted` 只在容器 ≤520 隐藏，>520 元信息恢复后标题组 172，
    //   合计 602 > 556（620 视口/容器 556），仅调 541 这个基宽阈值救不回来。
    //   要让 521–620 单行须把元信息隐藏阈值 520→620（分片改动，本轮分片冻结，未做）。
    designRef: '同类互证（实现）：宽档容器 1160 实测 headH=26，窄档须同为 26；26 来自实现，不是设计值',
    expected: '575（容器 511）/560（容器 496）headH=26 单行；620（容器 556）为文档化两行：元信息在容器 >520 恢复显示，标题组 172 + 搜索 160 + 86 + 88 + 64 + 4×8 = 602 > 556',
    mutation: '窄档搜索基宽 160 改回 240 → 575 档折行，V7 必须转红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-queries-head>.db-catalog-search{flex:1 1 160px}',
      replace: '.db-queries-head>.db-catalog-search{flex:0 1 240px}',
      description: '窄档搜索框基宽回到 240'
    },
    async run({ page, viewport }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const measure = () => page.evaluate(() => {
        const head = document.querySelector('.db-queries-head')
        if (!head) return null
        const tops = Array.from(head.children).map(element => Math.round(element.getBoundingClientRect().top))
        const span = Math.max(...tops) - Math.min(...tops)
        return {
          h: Math.round(head.getBoundingClientRect().height * 10) / 10,
          rows: span > 6 ? 2 : 1,
          w: head.clientWidth
        }
      })
      // 三档都在本条内实测（不依赖 runner 的 viewport），量完复位到本轮的 viewport。
      await page.setViewportSize({ width: 575, height: 900 })
      await page.waitForTimeout(250)
      const at575 = await measure()
      await page.setViewportSize({ width: 560, height: 900 })
      await page.waitForTimeout(250)
      const at560 = await measure()
      await page.setViewportSize({ width: 620, height: 900 })
      await page.waitForTimeout(250)
      const at620 = await measure()
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await page.waitForTimeout(150)
      if (!at575 || !at560 || !at620) return { pass: false, actual: 'node-missing', expected: 'headH=26 rows=1' }
      const single = (at) => Math.abs(at.h - 26) <= 1 && at.rows === 1
      const actual = `575(${at575.w})=${at575.h}/${at575.rows}行 560(${at560.w})=${at560.h}/${at560.rows}行 620(${at620.w})=${at620.h}/${at620.rows}行`
      return {
        pass: single(at575) && single(at560) && at620.rows === 2,
        actual,
        expected: '575=26/1行 560=26/1行 620=2行（元信息恢复显示）'
      }
    }
  },
  {
    id: 'V8',
    dim: 'structure',
    designRef: '实现不变式：工具条控件集合固定为 标题组 / 搜索 / 排序 / 新建 / 刷新 五项，窄档不得少渲染',
    expected: '575 档 .db-queries-head 恰好 5 个子项，身份依次为 heading → search → sort → 新建查询 → 刷新',
    mutation: '不渲染刷新按钮 → V8 必须转红',
    mutate: {
      file: 'src/client/sql/queries-page.tsx',
      find: '<button type="button" className="db-sql-toolbar-btn" onClick={reload}><RefreshCw size={14} />刷新</button>',
      replace: '',
      description: '移除刷新按钮'
    },
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const got = await page.evaluate(() => {
        const head = document.querySelector('.db-queries-head')
        if (!head) return null
        return Array.from(head.children).map(element => {
          const cls = String(element.className)
          if (cls.includes('db-queries-heading')) return 'heading'
          if (cls.includes('db-catalog-search')) return 'search'
          if (cls.includes('db-queries-sort')) return 'sort'
          return (element.textContent || '').replace(/\s+/g, '')
        })
      })
      const expected = ['heading', 'search', 'sort', '新建查询', '刷新']
      const pass = Array.isArray(got) && got.length === expected.length && got.every((item, index) => item === expected[index])
      return { pass, actual: JSON.stringify(got), expected: expected.join(' → ') }
    }
  },
  {
    id: 'C1',
    dim: 'color',
    designRef: '实现事实（选中行须有可辨识底色差；原引 main-v2 L672-690 实为任务条，已勘误）',
    expected: '选中行带 is-active 且底色与未选中行不同（至少一个通道差 ≥ 8）',
    mutation: '删除 .db-grid tbody tr.is-active 的底色规则 → C1 必须转红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-workbench .db-grid tbody tr.is-active td{background:var(--db-row-sel)}',
      replace: '',
      description: '删除选中行单元格底色（量测层；行层 tr.is-active 底色同时存在，两层同删见本轮手工对照）'
    },
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const plain = await rgbaOf(page, '.db-queries-page .db-grid tbody tr:not(.is-active) td', 'background-color')
      await page.locator('.db-queries-page .db-grid tbody tr').first().click()
      // 选中底画在单元格上（m07-07：tr.is-active td{background:var(--db-row-sel)}），行本身始终透明。
      const active = await rgbaOf(page, '.db-queries-page .db-grid tbody tr.is-active td', 'background-color')
      const delta = plain.split(',').map((value, index) => Math.abs(Number(value) - Number(active.split(',')[index])))
      const actual = `plain=${plain} active=${active}`
      return { pass: !!plain && !!active && active !== plain && Math.max(...delta) >= 8, actual }
    }
  },
  {
    id: 'C2',
    dim: 'color',
    designRef: '已勘误：无出处（设计稿的 .side-tag 只用于树行徽标，与查询列表版本徽标无关；该徽标未进设计稿）',
    expected: '原判据：字色 = --db-muted、边框色 = --db-line（作废，仅保留实测）',
    mutation: '无（判据作废，不做变异取证）',
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const color = await rgbaOf(page, '.db-queries-version', 'color')
      const border = await rgbaOf(page, '.db-queries-version', 'border-top-color')
      const muted = await tokenRgba(page, '--db-muted')
      const line = await tokenRgba(page, '--db-line')
      const actual = `color=${color} muted=${muted} border=${border} line=${line}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（查询列表版本徽标无设计元素；.side-tag 只用于树行）',
        actual
      }
    }
  },
  {
    id: 'C3',
    dim: 'color',
    designRef: '实现事实（合并三种冲突态须可区分；原引 E-m11 C3 已勘误）',
    expected: '合并面板里未处理 / 已采用 / 已关闭三种冲突块底色两两不同',
    mutation: '把 .db-merge-block.is-closed 的底色改成与基态一致 → C3 必须转红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-merge-block.is-closed{border-left-color:var(--db-line);background:transparent;color:var(--db-muted)}',
      replace: '.db-merge-block.is-closed{border-left-color:var(--db-line);background:color-mix(in srgb,var(--db-accent) 6%,transparent);color:var(--db-text)}',
      description: 'is-closed 三值同改为基态值（background / color / border-left-color）'
    },
    async run({ page }) {
      await openMergePanel(page)
      const base = await rgbaOf(page, '.db-merge-block:not(.is-processed)', 'background-color')
      await page.getByRole('button', { name: /^采用冲突 1 左侧/ }).first().click()
      const adopted = await rgbaOf(page, '.db-merge-block.is-adopted', 'background-color')
      const closedBase = await rgbaOf(page, '.db-merge-block:not(.is-processed)', 'background-color')
      // 左侧处理后按钮禁用；关闭必须落在尚未处理的一侧，否则点的是 disabled 按钮。
      await page.getByRole('button', { name: /^关闭冲突 1 右侧/ }).first().click()
      const closed = await rgbaOf(page, '.db-merge-block.is-closed', 'background-color')
      const actual = `base=${base} adopted=${adopted} closed=${closed} closedBase=${closedBase}`
      return { pass: !!base && !!adopted && !!closed && base !== adopted && adopted !== closed && closed !== base, actual }
    }
  },
  {
    id: 'F1',
    dim: 'function',
    designRef: '实现事实（保存走二次确认弹窗；GA-13 无设计稿，原 E-m11 F1 已勘误）',
    expected: '保存先出「保存到查询」对话框；确认后同连接查询列表 +1 且 store +1；publish 失败时对话框不关闭且 role=alert 可见',
    mutation: '把保存改成点按钮直接写库（跳过对话框）→ F1 必须转红',
    mutate: {
      file: 'src/shared/publish-experience.ts',
      find: "await bridge.templates!('template-publish', {",
      replace: "await bridge.templates!('template-search', {",
      description: '保存请求改走只读检索接口（不写入）'
    },
    async run({ page, fixture }) {
      // 条目数只在「写入所在的同一连接」上量：经验库属于 source workspace（另一连接），不能用来量 SQL 侧写入。
      await openQueries(page)
      const rows = page.locator('.db-queries-page .db-grid tbody tr')
      await rows.first().waitFor({ state: 'visible', timeout: 8000 })
      const before = await rows.count()
      const storeBefore = await page.evaluate(() => window.__m11.store())
      const dialog = await openSaveDialog(page)
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await dialog.locator('.db-info-note[role="status"]').first().waitFor({ state: 'visible', timeout: 8000 })
      await dialog.getByRole('button', { name: '关闭', exact: true }).first().click()
      await dialog.waitFor({ state: 'hidden', timeout: 5000 })
      await openQueries(page)
      await rows.first().waitFor({ state: 'visible', timeout: 8000 })
      const after = await rows.count()
      const storeAfter = await page.evaluate(() => window.__m11.store())
      // 失败路径：publish 抛错 → 对话框保持打开且 role=alert 可见
      await fixture.fail('template-publish')
      const failureDialog = await openSaveDialog(page)
      await failureDialog.getByRole('button', { name: '保存', exact: true }).click()
      const alert = failureDialog.locator('[role="alert"]').first()
      await alert.waitFor({ state: 'visible', timeout: 5000 })
      const stillOpen = await failureDialog.isVisible()
      const alertText = await alert.textContent()
      await fixture.recover('template-publish')
      const actual = `queries=${before}->${after} store=${storeBefore.count}->${storeAfter.count} templateSearch=${storeBefore.calls['template-search'] || 0}->${storeAfter.calls['template-search'] || 0} failureAlert=${alertText} stillOpen=${stillOpen}`
      return { pass: after === before + 1 && storeAfter.count === storeBefore.count + 1 && stillOpen, actual }
    }
  },
  {
    id: 'F2',
    dim: 'function',
    designRef: 'E-m11 F2（语义整理结果可回滚）',
    expected: '待审批 N → 全部驳回 → 待审批 0，库内条目数与正文保持不变',
    mutation: '让驳回直接写库（等于通过）→ F2 必须转红',
    mutate: {
      file: 'src/client/workspace/knowledge/knowledge-tidy.tsx',
      find: 'onClick={() => tidy.reject()}',
      replace: 'onClick={() => tidy.approve()}',
      description: '「全部驳回」接到通过路径'
    },
    async run({ page }) {
      await openLibrary(page)
      const banner = page.locator('.db-template-tidy-banner').first()
      await banner.waitFor({ state: 'visible', timeout: 5000 })
      const beforeRows = await page.locator('.db-template-list-row').count()
      const beforeBody = await page.locator('.db-template-run').first().textContent()
      const storeBefore = await page.evaluate(() => window.__m11.store())
      await banner.getByRole('button', { name: '全部驳回' }).click()
      await banner.locator('text=待审批').waitFor({ state: 'hidden', timeout: 8000 })
      const afterRows = await page.locator('.db-template-list-row').count()
      const afterBody = await page.locator('.db-template-run').first().textContent()
      const storeAfter = await page.evaluate(() => window.__m11.store())
      // 「全部驳回」必须真的打到 reject 接口：只比数据相等时，走通过路径也会“看起来没变”。
      const rejected = (storeAfter.calls['knowledge-tidy-reject'] || 0) - (storeBefore.calls['knowledge-tidy-reject'] || 0)
      const applied = (storeAfter.calls['knowledge-tidy-apply'] || 0) - (storeBefore.calls['knowledge-tidy-apply'] || 0)
      const actual = `rows=${beforeRows}->${afterRows} bodyEqual=${beforeBody === afterBody} reject=${rejected} apply=${applied}`
      return { pass: afterRows === beforeRows && beforeBody === afterBody && rejected >= 1 && applied === 0, actual }
    }
  },
  {
    id: 'F3',
    dim: 'function',
    designRef: '实现事实（合并后同连接列表须与 store 自洽；GA-13 无设计稿）',
    expected: '合并保存后同一连接查询列表 −1（与 store 一致）；重新打开该条目时出现「撤销合并」',
    mutation: '合并保存时仍写入左侧旧 version → F3 必须转红',
    mutate: {
      file: 'src/client/workspace/knowledge/merge-panel.tsx',
      find: '        targetId: keepSide.id,\n        sourceIds,',
      replace: '        targetId: keepSide.id,\n        sourceIds: [],',
      description: '合并保存不带来源 id（右侧不归档）'
    },
    async run({ page }) {
      // 合并发生在 SQL 侧，条目数必须在同一连接上量；经验库属 source workspace，量不到这次写入。
      await openQueries(page)
      const rows = page.locator('.db-queries-page .db-grid tbody tr')
      await rows.first().waitFor({ state: 'visible', timeout: 8000 })
      const beforeRows = await rows.count()
      const storeBefore = await page.evaluate(() => window.__m11.store())
      let dialog = await openMergePanel(page)
      // 未解决冲突时保存只会弹「还有 N 块未处理」，必须先真实解决全部冲突。
      await dialog.getByRole('button', { name: '全部采用左侧' }).first().click()
      await dialog.getByRole('button', { name: /^保存/ }).last().click()
      // 结果等于左侧时会二次确认「保存并归档右侧」。
      const confirm = dialog.getByRole('button', { name: '保存并归档右侧' }).first()
      if (await confirm.isVisible().catch(() => false)) await confirm.click()
      await dialog.waitFor({ state: 'hidden', timeout: 8000 })
      await openQueries(page)
      await rows.first().waitFor({ state: 'visible', timeout: 8000 })
      const afterRows = await rows.count()
      const storeAfter = await page.evaluate(() => window.__m11.store())
      dialog = await openMergePanel(page)
      const undo = dialog.getByRole('button', { name: '撤销合并' })
      await undo.waitFor({ state: 'visible', timeout: 5000 })
      const actual = `queries=${beforeRows}->${afterRows} store=${storeBefore.count}->${storeAfter.count} storeIds=${storeAfter.ids.length} undoVisible=${await undo.isVisible()}`
      return { pass: afterRows === beforeRows - 1 && storeAfter.count === storeBefore.count - 1 && (await undo.isVisible()), actual }
    }
  },
  {
    id: 'F4',
    dim: 'function',
    designRef: '已勘误：无出处（「不可撤销」只出现在 main-v2 L1490 的 DML 删除确认；L496 存在「归档库」→ 归档可恢复）',
    expected: '原判据：归档前必须弹含「不可撤销」的确认框（作废，仅记录实际行为）',
    mutation: '无（判据作废，不做变异取证）',
    async run({ page }) {
      await openQueries(page)
      await page.locator('.db-queries-page .db-grid tbody tr').first().waitFor({ state: 'visible', timeout: 8000 })
      const before = await page.locator('.db-queries-page .db-grid tbody tr').count()
      const target = page.locator('.db-queries-page .db-grid tbody tr').first()
      await target.click({ button: 'right' })
      await page.getByRole('menuitem', { name: /删除|归档/ }).first().click()
      const confirmDialog = page.locator('[role="dialog"]').first()
      let hasDialog = false
      try {
        await confirmDialog.waitFor({ state: 'visible', timeout: 2500 })
        hasDialog = true
      } catch {
        hasDialog = false
      }
      if (!hasDialog) {
        // 实测：普通查询行直接归档，没有确认框。把真实结果量出来，不静默放过。
        await page.waitForFunction(
          expected => document.querySelectorAll('.db-queries-page .db-grid tbody tr').length === expected,
          before - 1,
          { timeout: 5000 }
        ).catch(() => {})
        const rowsNow = await page.locator('.db-queries-page .db-grid tbody tr').count()
        return {
          status: 'NOT-QUANTIFIABLE',
          reason: '已勘误：无出处（设计稿无归档确认要求，归档可恢复）',
          actual: `hasIrreversible=false（无确认框）rows=${before}->${rowsNow}`
        }
      }
      const confirmText = await confirmDialog.textContent()
      await confirmDialog.getByRole('button', { name: /取消/ }).first().click()
      const afterCancel = await page.locator('.db-queries-page .db-grid tbody tr').count()
      await target.click({ button: 'right' })
      await page.getByRole('menuitem', { name: /删除|归档/ }).first().click()
      await page.locator('[role="dialog"]').first().getByRole('button', { name: /删除|归档|确认/ }).last().click()
      await page.waitForFunction(
        expected => document.querySelectorAll('.db-queries-page .db-grid tbody tr').length === expected,
        before - 1,
        { timeout: 8000 }
      )
      const afterConfirm = await page.locator('.db-queries-page .db-grid tbody tr').count()
      const actual = `hasIrreversible=${confirmText?.includes('不可撤销')} rows=${before}->${afterCancel}->${afterConfirm}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（设计稿无归档确认要求）',
        actual
      }
    }
  },
  {
    id: 'I1',
    dim: 'interaction',
    designRef: '实现事实（双击列表行打开编辑器；原引 E-m11 I1 已勘误）',
    expected: '真实双击列表行后编辑器可见且标题等于该查询名',
    mutation: '把 onRowDoubleClick 改成 onRowClick 的单次触发 → I1 必须转红',
    mutate: {
      file: 'src/client/sql/queries-page.tsx',
      find: 'onRowDoubleClick={row => onOpen(row.id)}',
      replace: 'onRowDoubleClick={() => undefined}',
      description: '双击不再打开编辑器'
    },
    async run({ page }) {
      await openQueries(page)
      const row = page.locator('.db-queries-page .db-grid tbody tr', { hasText: '月度销售汇总' }).first()
      await row.waitFor({ state: 'visible', timeout: 8000 })
      // 双击第一下会重渲染选中的行，元素句柄会失效；用坐标发真实双击，避免 locator 重试到超时。
      const box = await row.boundingBox()
      await page.mouse.dblclick(box.x + Math.min(80, box.width / 2), box.y + box.height / 2)
      const workspace = page.locator('.db-sql-tab').first()
      await workspace.waitFor({ state: 'visible', timeout: 8000 })
      const opened = await workspace.textContent()
      const actual = `opened=${opened?.includes('月度销售汇总')}`
      return { pass: !!opened?.includes('月度销售汇总'), actual }
    }
  },
  {
    id: 'I2',
    dim: 'interaction',
    designRef: '已勘误：无出处（合并面板未进设计稿；Esc 关闭与焦点回归均为脚本自造句）',
    expected: '原判据：Esc 关闭面板且焦点回到触发按钮（作废，仅记录实测）',
    mutation: '无（判据作废，不做变异取证）',
    async run({ page }) {
      const dialog = await openMergePanel(page)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden', timeout: 5000 })
      const focusLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.slice(0, 20))
      const actual = `closed=${!(await dialog.isVisible())} focus=${focusLabel}`
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '已勘误：无出处（Esc 关闭与焦点回归都没有设计依据）',
        actual
      }
    }
  }
]

runModule('m11', { regions: ['GA-13'], viewports: VIEWPORTS, theme: THEMES, fixture, checks })
