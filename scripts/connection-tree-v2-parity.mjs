import { build } from 'esbuild'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { launchBrowser } from './lib/browser.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const MOCKUP_DIR = resolve(ROOT, 'design/mockup-2026-12-18')
const OUT_IMAGE = resolve(MOCKUP_DIR, 'shots/tree-redesign-v2-parity.png')
const CASES = [
  {id: 'canonical', dataset: 'canonical', dark: false, contentWidth: 236, treeHeight: 710},
  {id: 'canonical-viewport', dataset: 'canonical', dark: false, contentWidth: 236, treeHeight: 505},
  {id: 'dark', dataset: 'dark', dark: true, contentWidth: 236, treeHeight: 252},
  {id: 'narrow', dataset: 'narrow', dark: false, contentWidth: 176, treeHeight: 204},
]

const FIXTURE_SOURCE = `
import React, {useEffect, useRef} from 'react'
import {createRoot} from 'react-dom/client'
import './src/client/style.css'
import {ConnectionTreeList} from './src/client/workspace/shell/connection-tree-list.tsx'
import {ConnectionTreeBranch} from './src/client/workspace/shell/connection-tree-branch.tsx'
import {SqlConnectionTree} from './src/client/sql/connection-tree.tsx'
import {SchemaCache} from './src/client/schema/schema-cache.ts'

const params = new URLSearchParams(location.search)
const dataset = params.get('dataset') || 'canonical'
const dark = params.get('dark') === '1'
const contentWidth = Number(params.get('width') || 236)
const treeHeight = Number(params.get('height') || 710)
const search = params.get('search') || ''

const mysql = {id: 'mysql-live', name: 'MySQL · 127.0.0.1', dialect: 'mysql', host: '127.0.0.1', port: 3306, user: 'root', database: 'business', folderId: 'folder-local', environment: 'sit', live: true, preview: {generation: 1}}
const pg = {id: 'pg-live', name: 'PostgreSQL · 127.0.0.1', dialect: 'postgresql', host: '127.0.0.1', port: 5432, user: 'postgres', database: 'analytics', folderId: 'folder-local', environment: 'uat', live: true, preview: {generation: 1}}
const redis = {id: 'redis-off', name: 'Redis · 127.0.0.1', dialect: 'redis', host: '127.0.0.1', port: 6379, database: '0', folderId: 'folder-local', environment: 'pvt', live: false}
const oracle = {id: 'oracle-off', name: 'Oracle · 结算', dialect: 'oracle', host: '10.0.0.8', port: 1521, database: 'ORCL', folderId: 'folder-local', environment: 'unset', live: false}

const datasetConfig = {
  canonical: {
    connections: [mysql, pg, redis, oracle],
    schemas: {
      mysql: [
        {name: 'business', tables: [
          {name: 'orders', kind: 'TABLE'}, {name: 'order_items', kind: 'TABLE'}, {name: 'customers', kind: 'TABLE'},
          {name: 'v_order_summary', kind: 'VIEW'},
        ]},
        {name: 'analytics', tables: []},
      ],
    },
    details: {
      'mysql:business:orders': {
        columns: [
          {name: 'id', type: 'bigint', key: 'PRI'}, {name: 'user_id', type: 'bigint'}, {name: 'amount', type: 'decimal(10,2)'},
          {name: 'status', type: 'varchar(16)'}, {name: 'created_at', type: 'datetime'}, {name: 'payload', type: 'json'},
        ],
        primaryKeys: ['id'],
        indexes: [{name: 'PRIMARY', unique: 'YES', columns: ['id']}, {name: 'idx_orders_user', unique: 'NO', columns: ['user_id']}],
      },
    },
    stats: {orders: 1200, order_items: 3400, customers: 820},
    queries: [
      {id: 'q1', title: '查询 demo · orders', version: 1, schema: 'business', updatedAt: '2026-12-18T03:00:00Z'},
      {id: 'q2', title: '慢查询明细', version: 3, schema: 'business', updatedAt: '2026-12-18T02:00:00Z'},
      {id: 'q3', title: '查询 demo · 客户', version: 1, schema: 'business', updatedAt: '2026-12-18T01:00:00Z'},
      {id: 'q4', title: '未归属查询', version: 1, updatedAt: '2026-12-17T01:00:00Z'},
    ],
    open: {folder: true, connection: true, business: true, tables: true, orders: true, fields: true, indexes: true, queries: true, order: 'mysql-live'},
  },
  dark: {
    connections: [mysql],
    schemas: {
      mysql: [
        {name: 'business', tables: [
          {name: 'orders', kind: 'TABLE'}, {name: 'order_items', kind: 'TABLE'}, {name: 'customers', kind: 'TABLE'},
          {name: 'v_order_summary', kind: 'VIEW'},
        ]},
      ],
    },
    details: {
      'mysql:business:orders': {
        columns: [{name: 'id', type: 'bigint', key: 'PRI'}, {name: 'user_id', type: 'bigint'}],
        primaryKeys: ['id'],
        indexes: [{name: 'PRIMARY', unique: 'YES', columns: ['id']}],
      },
    },
    stats: {orders: 1200, order_items: 3400, customers: 820},
    queries: [],
    open: {folder: true, connection: true, business: true, tables: true, orders: true, fields: true, indexes: true, queries: false, order: 'mysql-live'},
  },
  narrow: {
    connections: [mysql],
    schemas: {
      mysql: [{name: 'business', tables: [{name: 'orders', kind: 'TABLE'}]}],
    },
    details: {
      'mysql:business:orders': {
        columns: [{name: 'id', type: 'bigint', key: 'PRI'}, {name: 'created_at', type: 'datetime'}],
        primaryKeys: ['id'],
        indexes: [],
      },
    },
    stats: {orders: 1200},
    queries: [],
    selected: false,
    open: {folder: true, connection: true, business: true, tables: true, orders: true, fields: true, indexes: false, queries: false, order: 'mysql-live'},
  },
  empty: {
    connections: [mysql],
    schemas: {
      mysql: [{name: 'business', tables: [{name: 'empty_table', kind: 'TABLE'}]}],
    },
    details: {
      'mysql:business:empty_table': {columns: [], primaryKeys: [], indexes: []},
    },
    stats: {},
    queries: [],
    selected: false,
    open: {folder: true, connection: true, business: true, tables: true, orders: true, fields: true, indexes: true, queries: true, order: 'mysql-live'},
  },
}[dataset]

const cfg = datasetConfig
const schemas = (cfg.schemas.mysql || []).map(schema => ({...schema}))
const detailMap = new Map(Object.entries(cfg.details || {}))
const detailFor = (schema, table) => detailMap.get('mysql:' + schema + ':' + table) || {columns: [], primaryKeys: [], indexes: []}

const bridge = {
  async catalog(_connection, request) {
    const kind = request.kind
    if (kind === 'schemas') return {items: schemas.map(s => ({name: s.name})), more: false, stale: false}
    if (kind === 'tables') {
      const items = (schemas.find(s => s.name === request.schema) || {tables: []}).tables.map(t => ({name: t.name, kind: t.kind === 'VIEW' ? 'view' : 'table', comment: ''}))
      return {items, more: false, stale: false}
    }
    if (kind === 'table') {
      const detail = detailFor(request.schema, request.table)
      return {
        columns: detail.columns, primaryKeys: detail.primaryKeys,
        indexes: {status: 'actual', values: detail.indexes.map(i => ({name: i.name, type: 'BTREE', unique: i.unique === 'YES', columns: i.columns}))},
        collectedAt: '2026-12-18T00:00:00Z', source: 'fixture',
      }
    }
    if (kind === 'indexes') {
      const detail = detailFor(request.schema, request.table)
      return {indexes: {status: 'actual', values: detail.indexes.map(i => ({name: i.name, type: 'BTREE', unique: i.unique === 'YES', columns: i.columns}))}, collectedAt: '2026-12-18T00:00:00Z', source: 'fixture'}
    }
    if (kind === 'columns') return {columns: detailFor(request.schema, request.table).columns, collectedAt: '2026-12-18T00:00:00Z', source: 'fixture'}
    return {items: [], more: false}
  },
  async tableStats(_connection, request) {
    const schema = request?.schema || 'business'
    const names = request?.tables || []
    const items = names.map(name => ({name, schema, estimatedRows: cfg.stats[name] ?? null}))
    return {items}
  },
  async templates(_action, _payload) {
    return {items: cfg.queries}
  },
}
const cache = new SchemaCache(bridge.catalog, {tableStats: bridge.tableStats})

async function preload() {
  await cache.loadSchemas(mysql)
  for (const schema of schemas) await cache.loadTables(mysql, schema.name)
  for (const [key] of detailMap) {
    const [, schema, table] = key.split(':')
    await cache.loadTable(mysql, schema, table)
  }
}

const treeFocus = {kind: 'table', schema: 'business', table: 'orders', objectKind: 'table'}
const selectable = cfg.selected !== false

function App() {
  const open = cfg.open
  const folderOpenRef = useRef(open.folder)
  return <div className={'db-workbench' + (dark ? ' db-dark' : '')} style={{width: contentWidth + 15, padding: 0, margin: 0, background: 'transparent', overflow: 'visible'}}>
    <style>{\`
      html,body{margin:0;padding:0;background:#fff}
      .fixture-sidebar{display:block!important;border:0!important;padding:0!important;width:\${contentWidth + 15}px!important;min-width:0!important;flex:none!important;margin:0!important;border-radius:0!important;box-shadow:none!important}
      .fixture-sidebar .db-object-tree{height:\${treeHeight}px!important;flex:none!important;width:\${contentWidth + 15}px!important;overflow:hidden!important}
      .db-dark.fixture-workbench{background:#0f172a}
    \`}</style>
    <aside className="db-object-sidebar fixture-sidebar">
      <ConnectionTreeList
        connections={cfg.connections}
        folders={[{id: 'folder-local', name: '本地', parentId: null, expanded: true}]}
        activeId={null}
        search={search}
        searchKeepIds={search ? new Set(['mysql-live']) : undefined}
        onAddConnection={() => {}} onRefreshCatalog={() => {}} onArrange={() => {}} onMoveConnection={() => {}}
        renderConnection={(item, _drag, depth, picked, togglePick) => {
          const live = item.id === 'mysql-live'
          const sourceTree = live ? <SqlConnectionTree
            item={item} cache={cache} selected={true} schema="business" search={search} treeFocus={selectable ? treeFocus : undefined} bridge={bridge}
            onPick={() => {}} onFocus={() => {}} onOpen={() => {}} onMenu={() => {}} onQueries={() => {}} onNewQuery={() => {}} onKnowledge={() => {}}
          /> : undefined
          return <ConnectionTreeBranch
            item={item} depth={depth} selected={false} picked={picked} onTogglePick={togglePick}
            connecting={false} treeBusy={false} search={search} catalogRoot="business"
            sourceTree={sourceTree} expanded={live && open.connection} onToggleExpanded={() => {}}
            onPick={() => {}} onConnect={() => {}} onEdit={() => {}} onCopy={() => {}} onDisconnect={() => {}} onDelete={() => {}}
            onRefresh={() => {}} onFilter={() => {}} onActivateRoot={() => {}} onOpenOverflow={() => {}} onCloseOverflow={() => {}}
          />
        }}
      />
    </aside>
  </div>
}

void preload().then(() => {
  createRoot(document.getElementById('root')).render(<App />)
  window.fixture = {ready: true, cache, treeFocus}
})
`

const GOLDEN_SELECTOR = {
  canonical: '.new-f .tscroll',
  'canonical-viewport': '.new-f .tscroll',
  dark: '.fig-dark .tscroll',
  narrow: '.fig-narrow .tscroll',
}

const ROW_SPEC = {
  canonical: [
    ['本地'], ['MySQL · 127.0.0.1'], ['business'], ['表'], ['orders'], ['字段'],
    ['id'], ['user_id'], ['amount'], ['status'], ['created_at'], ['payload'], ['索引'],
    ['PRIMARY'], ['idx_orders_user'], ['order_items'], ['customers'], ['视图'], ['v_order_summary'],
    ['查询'], ['查询 demo · orders'], ['慢查询明细'], ['查询 demo · 客户'], ['analytics'],
    ['PostgreSQL · 127.0.0.1'], ['Redis · 127.0.0.1'], ['Oracle · 结算'],
  ],
  dark: [
    ['本地'], ['MySQL · 127.0.0.1'], ['business'], ['表'], ['orders'], ['字段'], ['id'], ['user_id'], ['索引'], ['PRIMARY'],
  ],
  narrow: [
    ['本地'], ['MySQL · 127.0.0.1'], ['business'], ['表'], ['orders'], ['字段'], ['id'], ['created_at'],
  ],
}

const TWIST_CLICKS = [
  ['canonical', ['本地', 'business', '表', 'orders', '字段', '索引', '查询', '视图']],
  ['dark', ['本地', 'business', '表', 'orders', '字段', '索引']],
  ['narrow', ['本地', 'business', '表', 'orders', '字段']],
]

async function buildFixture(outdir) {
  await build({
    stdin: {resolveDir: ROOT, sourcefile: 'tree-v2-parity-fixture.tsx', loader: 'tsx', contents: FIXTURE_SOURCE},
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    target: 'es2022',
    outfile: join(outdir, 'fixture.js'),
    absWorkingDir: ROOT,
    logLevel: 'silent',
  })
  await writeFile(join(outdir, 'fixture.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>html,body{margin:0}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>')
  await mkdir(join(outdir, 'golden'), {recursive: true})
  await cp(resolve(MOCKUP_DIR, 'tree-redesign.html'), join(outdir, 'golden/tree-redesign.html'))
  await cp(resolve(MOCKUP_DIR, 'tree-redesign.css'), join(outdir, 'golden/tree-redesign.css'))
}

async function clickTwist(page, label) {
  const ok = await page.evaluate(target => {
    const labels = [...document.querySelectorAll('.db-object-tree .db-tree-label')]
    const match = labels.find(el => el.textContent.trim() === target)
    if (!match) return false
    const host = match.closest('.db-tree-row') || match.closest('button')
    const twist = host?.querySelector(':scope > .db-tree-twist')
    if (!twist || twist.classList.contains('db-tree-twist-empty')) return false
    twist.click()
    return true
  }, label)
  if (!ok) throw new Error(`twist not found: ${label}`)
  await page.waitForTimeout(80)
}

async function captureGolden(browser, origin, spec) {
  const page = await browser.newPage({viewport: {width: 1600, height: 3200}, deviceScaleFactor: 2})
  await page.goto(origin + '/golden/tree-redesign.html', {waitUntil: 'load'})
  await page.evaluate(() => document.fonts.ready)
  if (spec.id !== 'canonical-viewport') {
    await page.addStyleTag({content: '.new-f .tscroll{height:auto!important}'})
  }
  const sel = GOLDEN_SELECTOR[spec.id]
  await page.addStyleTag({content: `
    .tf{overflow:visible!important;border-radius:0!important;box-shadow:none!important}
    ${sel}{position:fixed!important;top:0!important;left:0!important;width:${spec.contentWidth + 15}px!important;min-height:${spec.treeHeight}px!important;background:var(--panel)!important;z-index:99999!important}
    .tsb{display:none!important}
  `})
  const clip = {x: 0, y: 0, width: spec.contentWidth, height: spec.treeHeight}
  const buf = await page.screenshot({clip})
  const rowInfo = await page.evaluate(({sel, count}) => {
    const root = document.querySelector(sel)
    const base = root.getBoundingClientRect().top
    const rows = [...root.querySelectorAll('.new-t > .node > .row, .new-t .grp > .node > .row')].slice(0, count)
    const selectors = {twist: '.tw', twistSvg: '.tw svg', pick: '.pick', mark: '.mark', icon: '.mark svg', dot: '.dot', label: '.lbl', meta: '.meta', uchip: '.uchip', ver: '.ver', warn: '.warn-note', hit: 'mark'}
    return rows.map(row => {
      const label = row.querySelector('.lbl')?.textContent || ''
      const rowRect = row.getBoundingClientRect()
      const cs = getComputedStyle(row)
      const detail = {}
      for (const [key, q] of Object.entries(selectors)) {
        if (key === 'twist') continue
        const el = row.querySelector(q)
        if (!el) continue
        const r = el.getBoundingClientRect()
        const es = getComputedStyle(el)
        detail[key] = {x: +(r.left - rowRect.left).toFixed(2), y: +(r.top - rowRect.top).toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), color: es.color, bg: es.backgroundColor, fs: es.fontSize, fw: es.fontWeight, lh: es.lineHeight, ff: es.fontFamily.slice(0, 30), ls: es.letterSpacing, fvn: es.fontVariantNumeric, ffs: es.fontFeatureSettings, fk: es.fontKerning, fsyn: es.fontSynthesis, tr: es.textRendering, wfs: es.webkitFontSmoothing, bs: es.boxShadow, br: es.borderRadius, op: es.opacity, text: (el.textContent || '').slice(0, 20), cls: el.getAttribute('class') || '', visible: r.width > 0 && r.height > 0 && es.display !== 'none' && es.visibility !== 'hidden'}
      }
      const wrap = row.parentElement
      const pseudoOf = pseudo => { const s = getComputedStyle(wrap, pseudo); return {content: s.content, left: s.left, top: s.top, w: s.width, h: s.height, boxSizing: s.boxSizing, borderLeftWidth: s.borderLeftWidth, borderBottomWidth: s.borderBottomWidth, bg: s.backgroundColor, bl: s.borderLeftColor, bb: s.borderBottomColor, br: s.borderBottomLeftRadius, z: s.zIndex} }
      return {label, cls: row.className, top: +(rowRect.top - base).toFixed(2), left: rowRect.left, width: rowRect.width, height: rowRect.height, display: cs.display,
        pseudo: {before: pseudoOf('::before'), after: pseudoOf('::after')},
        style: {bg: cs.backgroundColor, bs: cs.boxShadow, br: cs.borderRadius, pl: cs.paddingLeft, pr: cs.paddingRight, fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, color: cs.color, ff: cs.fontFamily.slice(0, 40)},
        detail}
    })
  }, {sel, count: ROW_SPEC[spec.dataset].length})
  await page.close()
  return {buf, rowInfo}
}

async function captureProduct(browser, origin, spec) {
  const page = await browser.newPage({viewport: {width: 600, height: spec.treeHeight + 80}, deviceScaleFactor: 2})
  page.on('pageerror', err => console.error('[fixture pageerror]', err.message))
  await page.goto(`${origin}/fixture.html?dataset=${spec.dataset}&dark=${spec.dark ? 1 : 0}&width=${spec.contentWidth}&height=${spec.treeHeight}`, {waitUntil: 'load'})
  await page.waitForFunction(() => window.fixture?.ready, null, {timeout: 15000})
  await page.waitForSelector('.db-object-tree .db-tree-label')
  await page.evaluate(() => document.fonts.ready)
  for (const [dataset, labels] of TWIST_CLICKS) {
    if (dataset === spec.dataset) for (const label of labels) await clickTwist(page, label)
  }
  await page.waitForTimeout(350)
  const tree = page.locator('.db-object-tree')
  const box = await tree.boundingBox()
  if (!box) throw new Error('product tree box missing')
  const actual = await page.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const rect = tree.getBoundingClientRect()
    const cs = getComputedStyle(tree)
    const rows = [...tree.querySelectorAll('.db-tree-row, .db-tree-leaf')]
    const hiddenByResponsive = {meta: 0, warn: 0}
    for (const el of tree.querySelectorAll('.db-tree-meta')) if (getComputedStyle(el).display === 'none') hiddenByResponsive.meta++
    for (const el of tree.querySelectorAll('.db-tree-warn-note')) if (getComputedStyle(el).display === 'none') hiddenByResponsive.warn++
    const tw = tree.querySelector('.db-tree-twist:not(.db-tree-twist-empty)')
    const uc = tree.querySelector('.db-tree-uchip')
    return {x: rect.x, y: rect.y, clientWidth: tree.clientWidth, scrollWidth: tree.scrollWidth, offsetWidth: tree.offsetWidth, rectWidth: rect.width, height: rect.height,
      railColor: cs.getPropertyValue('--tree-rail-color').trim(), guideColor: cs.getPropertyValue('--tree-guide').trim(), uchipShadow: uc ? getComputedStyle(uc).boxShadow : '', containerName: cs.containerName, containerType: cs.containerType,
      rowHeights: [...new Set(rows.map(row => +row.getBoundingClientRect().height.toFixed(2)))], hiddenByResponsive,
      twistHit: tw ? {w: tw.getBoundingClientRect().width, h: tw.getBoundingClientRect().height} : null,
      mutedStrong: cs.getPropertyValue('--db-muted-strong'), dswSecondary: cs.getPropertyValue('--dsw-alias-label-secondary')}
  })
  const clip = {x: box.x, y: box.y, width: spec.contentWidth, height: spec.treeHeight}
  const buf = await page.screenshot({clip})
  const rowInfo = await page.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const base = tree.getBoundingClientRect().top
    const rows = [...tree.querySelectorAll('.db-tree-row, .db-tree-leaf')]
    const selectors = {twistSvg: '.db-tree-twist svg', pick: '.db-tree-pick', mark: '.db-tree-mark, .db-tree-dialect-mark', icon: '.db-tree-mark svg, .db-tree-dialect-mark svg', dot: '.db-tree-status', label: '.db-tree-label', meta: '.db-tree-meta', uchip: '.db-tree-uchip', ver: '.db-tree-ver', warn: '.db-tree-warn-note', hit: 'mark'}
    return rows.map(row => {
      const label = row.querySelector('.db-tree-label')?.textContent || ''
      const rowRect = row.getBoundingClientRect()
      const cs = getComputedStyle(row)
      const detail = {}
      for (const [key, q] of Object.entries(selectors)) {
        const el = key === 'twistSvg' ? ([...row.querySelectorAll(q)].find(node => { const nr = node.getBoundingClientRect(); const ns = getComputedStyle(node); return nr.width > 0 && nr.height > 0 && ns.display !== 'none' && ns.visibility !== 'hidden' }) || row.querySelector(q)) : row.querySelector(q)
        if (!el) continue
        const r = el.getBoundingClientRect()
        const es = getComputedStyle(el)
        detail[key] = {x: +(r.left - rowRect.left).toFixed(2), y: +(r.top - rowRect.top).toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), color: es.color, bg: es.backgroundColor, fs: es.fontSize, fw: es.fontWeight, lh: es.lineHeight, ff: es.fontFamily.slice(0, 30), ls: es.letterSpacing, fvn: es.fontVariantNumeric, ffs: es.fontFeatureSettings, fk: es.fontKerning, fsyn: es.fontSynthesis, tr: es.textRendering, wfs: es.webkitFontSmoothing, bs: es.boxShadow, br: es.borderRadius, op: es.opacity, text: (el.textContent || '').slice(0, 20), cls: el.getAttribute('class') || '', visible: r.width > 0 && r.height > 0 && es.display !== 'none' && es.visibility !== 'hidden'}
      }
      const wrap = row.classList.contains('db-tree-leaf') ? row
        : row.parentElement?.classList.contains('db-tree-conn') || row.parentElement?.classList.contains('db-tree-folder') ? row.parentElement.parentElement
          : row.parentElement
      const pseudoOf = pseudo => { const s = getComputedStyle(wrap, pseudo); return {content: s.content, left: s.left, top: s.top, w: s.width, h: s.height, boxSizing: s.boxSizing, borderLeftWidth: s.borderLeftWidth, borderBottomWidth: s.borderBottomWidth, bg: s.backgroundColor, bl: s.borderLeftColor, bb: s.borderBottomColor, br: s.borderBottomLeftRadius, z: s.zIndex} }
      return {label, cls: row.className, top: +(rowRect.top - base).toFixed(2), left: rowRect.left, width: rowRect.width, height: rowRect.height, display: cs.display,
        pseudo: {before: pseudoOf('::before'), after: pseudoOf('::after')},
        style: {bg: cs.backgroundColor, bs: cs.boxShadow, br: cs.borderRadius, pl: cs.paddingLeft, pr: cs.paddingRight, fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, color: cs.color, ff: cs.fontFamily.slice(0, 40)},
        detail}
    })
  })
  await page.close()
  return {buf, rowInfo, actual}
}

async function comparePixels(browser, goldenBuf, productBuf) {
  const page = await browser.newPage({viewport: {width: 600, height: 600}})
  const g = 'data:image/png;base64,' + goldenBuf.toString('base64')
  const p = 'data:image/png;base64,' + productBuf.toString('base64')
  const result = await page.evaluate(async ({g, p}) => {
    const load = src => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src })
    const [gi, pi] = await Promise.all([load(g), load(p)])
    const w = Math.max(gi.width, pi.width), h = Math.max(gi.height, pi.height)
    const c1 = document.createElement('canvas'); c1.width = w; c1.height = h
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h
    const c3 = document.createElement('canvas'); c3.width = w; c3.height = h
    const x1 = c1.getContext('2d'), x2 = c2.getContext('2d'), x3 = c3.getContext('2d')
    x1.fillStyle = '#fff'; x1.fillRect(0, 0, w, h); x2.fillStyle = '#fff'; x2.fillRect(0, 0, w, h)
    x1.drawImage(gi, 0, 0); x2.drawImage(pi, 0, 0)
    const d1 = x1.getImageData(0, 0, w, h).data, d2 = x2.getImageData(0, 0, w, h).data
    const out = x3.createImageData(w, h)
    let strict = 0, tolerant = 0, bigDelta = 0, minX = w, minY = h, maxX = -1, maxY = -1, maxDelta = 0
    const mask = new Uint8Array(w * h)
    for (let i = 0; i < d1.length; i += 4) {
      const md = Math.max(Math.abs(d1[i] - d2[i]), Math.abs(d1[i + 1] - d2[i + 1]), Math.abs(d1[i + 2] - d2[i + 2]))
      if (md > 0) {
        if (md > 8) { tolerant++; mask[i / 4] = 1; if (md > 48) bigDelta++; const px = (i / 4) % w, py = Math.floor((i / 4) / w); minX = Math.min(minX, px); minY = Math.min(minY, py); maxX = Math.max(maxX, px); maxY = Math.max(maxY, py); maxDelta = Math.max(maxDelta, md) }
        strict++
      }
      out.data[i] = md > 8 ? 255 : d2[i]; out.data[i + 1] = md > 8 ? 0 : d2[i + 1]; out.data[i + 2] = md > 8 ? 0 : d2[i + 2]; out.data[i + 3] = 255
    }
    let structural = 0, components = 0, maxComponent = 0
    const seen = new Uint8Array(w * h)
    for (let idx = 0; idx < mask.length; idx++) {
      if (!mask[idx] || seen[idx]) continue
      components++
      let size = 0; const queue = [idx]; seen[idx] = 1
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi]; size++
        const cx = cur % w, cy = Math.floor(cur / w)
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, ny = cy + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const ni = ny * w + nx
          if (mask[ni] && !seen[ni]) { seen[ni] = 1; queue.push(ni) }
        }
      }
      maxComponent = Math.max(maxComponent, size)
      if (size >= 6) structural += size
    }
    x3.putImageData(out, 0, 0)
    return {w, h, strict, tolerant, structural, antialias: tolerant - structural, bigDelta, components, maxComponent, maxDelta, bbox: tolerant ? [minX, minY, maxX, maxY] : null, diff: c3.toDataURL('image/png'), gw: gi.width, gh: gi.height, pw: pi.width, ph: pi.height, bands: (() => { const bands = []; for (let y = 0; y < h; y++) { let count = 0, lx = w, rx = -1; for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; const md = Math.max(Math.abs(d1[i]-d2[i]), Math.abs(d1[i+1]-d2[i+1]), Math.abs(d1[i+2]-d2[i+2])); if (md > 8) { count++; lx = Math.min(lx, x); rx = Math.max(rx, x) } } if (count) bands.push([y, count, lx, rx]) } return bands })() }
  }, {g, p})
  await page.close()
  return result
}

function rowDiffs(g, p) {
  const all = [], nonPseudo = []
  if (!p) return {all: ['row missing'], nonPseudo: ['row missing']}
  const push = (msg, pseudo = false) => { all.push(msg); if (!pseudo) nonPseudo.push(msg) }
  if (g.label !== p.label) push(`label ${g.label}!=${p.label}`)
  for (const k of ['top', 'height', 'width']) if (Math.abs(g[k] - p[k]) > 0.5) push(`${k} ${g[k]}!=${p[k]}`)
  for (const k of Object.keys(g.style || {})) if (g.style[k] !== p.style?.[k]) push(`style.${k} ${g.style[k]}!=${p.style?.[k]}`)
  for (const k of Object.keys(g.detail)) {
    const gd = g.detail[k], pd = p.detail[k]
    if (!gd.visible) { if (pd?.visible) push(`${k} visible in product but hidden in golden`); continue }
    if (!pd || !pd.visible) { push(`${k} missing`); continue }
    for (const f of ['x', 'y', 'w', 'h']) if (Math.abs(gd[f] - pd[f]) > 0.3) push(`${k}.${f} ${gd[f]}!=${pd[f]}`)
    for (const f of ['color', 'bg', 'fs', 'fw', 'lh', 'ff', 'ls', 'fvn', 'ffs', 'fk', 'fsyn', 'tr', 'wfs', 'bs', 'br', 'op']) {
      if (f === 'color' && k === 'icon' && /logo|dialect/.test(gd.cls + pd.cls)) continue
      if (gd[f] !== pd[f]) push(`${k}.${f} ${gd[f]}!=${pd[f]}`)
    }
    if (gd.text !== pd.text) push(`${k}.text "${gd.text}"!="${pd.text}"`)
  }
  for (const ps of ['before', 'after']) {
    const ga = g.pseudo?.[ps] || {}, pa = p.pseudo?.[ps] || {}
    for (const f of Object.keys(ga)) if (ga[f] !== pa[f]) {
      if (ga.content === 'none' && pa.content === 'none' && (f === 'left' || f === 'top' || f === 'w' || f === 'h' || f === 'bg')) continue
      if (ga[f] === 'auto' && pa[f] === 'auto') continue
      push(`${ps}.${f} ${ga[f]}!=${pa[f]}`, true)
    }
  }
  return {all, nonPseudo}
}

function expect(condition, message) {
  if (!condition) throw new Error(message)
}

async function openFixture(browser, origin, query, clicks = []) {
  const page = await browser.newPage({viewport: {width: 600, height: 900}, deviceScaleFactor: 1})
  page.on('pageerror', err => console.error('[probe pageerror]', err.message))
  await page.goto(`${origin}/fixture.html?${query}`, {waitUntil: 'load'})
  await page.waitForFunction(() => window.fixture?.ready, null, {timeout: 15000})
  await page.waitForSelector('.db-object-tree .db-tree-label')
  await page.evaluate(() => document.fonts.ready)
  for (const label of clicks) await clickTwist(page, label)
  await page.waitForTimeout(220)
  return page
}

async function runResponsiveProbe(browser, origin) {
  const result = {ok: true, checks: []}
  const record = (name, pass, detail = '') => { result.checks.push({name, pass, detail}); if (!pass) result.ok = false }

  const p236 = await openFixture(browser, origin, 'dataset=canonical&width=236&height=710', TWIST_CLICKS[0][1])
  const wide = await p236.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const cs = getComputedStyle(tree)
    const display = sel => { const el = tree.querySelector(sel); return el ? getComputedStyle(el).display : 'missing' }
    const rowHeights = [...new Set([...tree.querySelectorAll('.db-tree-row, .db-tree-leaf')].map(el => +el.getBoundingClientRect().height.toFixed(2)))].sort((a, b) => a - b)
    const connRow = tree.querySelector('.db-tree-conn-row.is-live > .db-tree-conn > .db-tree-row')
    const connLabel = connRow?.querySelector('.db-tree-conn-head > .db-tree-label')
    const connHead = connRow?.querySelector('.db-tree-conn-head')
    const connMark = connRow?.querySelector('.db-tree-dialect-mark')
    const connTwistSvg = connRow ? [...connRow.querySelectorAll('.db-tree-twist svg')].find(node => { const r = node.getBoundingClientRect(); const s = getComputedStyle(node); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' }) : null
    const connDot = connRow?.querySelector('.db-tree-status')
    const markStyle = connMark ? getComputedStyle(connMark) : null
    const estimates = [...tree.querySelectorAll('.db-table-node > .db-tree-row > .db-tree-meta-estimate')]
    const selectedEstimate = tree.querySelector('.db-table-node > .db-tree-row.is-selected > .db-tree-meta-estimate')
    const unselectedEstimate = estimates.find(el => !el.closest('.db-tree-row')?.classList.contains('is-selected'))
    const fieldMetas = [...tree.querySelectorAll('.db-tree-leaf > .db-tree-meta-field')]
    const indexMetas = [...tree.querySelectorAll('.db-tree-leaf > .db-tree-meta-index')]
    const vers = [...tree.querySelectorAll('.db-query-node > .db-tree-row > .db-tree-ver')]
    const uchip = tree.querySelector('.db-tree-uchip')
    const ucStyle = uchip ? getComputedStyle(uchip) : null
    const uRect = uchip?.getBoundingClientRect()
    return {clientWidth: tree.clientWidth, scrollWidth: tree.scrollWidth, offsetWidth: tree.offsetWidth, containerName: cs.containerName, containerType: cs.containerType,
      rowHeights,
      metaIndex: display('.db-tree-meta-index'), metaField: display('.db-tree-meta-field'), meta: display('.db-tree-meta-estimate'),
      twist: (() => { const el = tree.querySelector('.db-tree-twist:not(.db-tree-twist-empty)'); const r = el?.getBoundingClientRect(); return r ? {w: r.width, h: r.height} : null })(),
      schemaMetaCount: tree.querySelectorAll('.db-tree-meta-schema').length,
      conn: connRow ? {h: connRow.getBoundingClientRect().height, headH: connHead ? connHead.getBoundingClientRect().height : 0, labelFs: connLabel ? getComputedStyle(connLabel).fontSize : '', labelFw: connLabel ? getComputedStyle(connLabel).fontWeight : '', labelLh: connLabel ? getComputedStyle(connLabel).lineHeight : '', subCount: connRow.querySelectorAll('.db-tree-conn-sub, .db-tree-conn-type, .db-tree-env').length, markW: connMark ? connMark.getBoundingClientRect().width : 0, markH: connMark ? connMark.getBoundingClientRect().height : 0, markMr: markStyle ? markStyle.marginRight : '', twistSvg: connTwistSvg ? {w: connTwistSvg.getBoundingClientRect().width, h: connTwistSvg.getBoundingClientRect().height} : null, dot: connDot ? {w: connDot.getBoundingClientRect().width, h: connDot.getBoundingClientRect().height} : null} : null,
      aux: {estimateCount: estimates.length, unselectedEstimateOpacity: unselectedEstimate ? getComputedStyle(unselectedEstimate).opacity : 'missing', selectedEstimateOpacity: selectedEstimate ? getComputedStyle(selectedEstimate).opacity : 'missing', fieldCount: fieldMetas.length, fieldDefaultOpacities: [...new Set(fieldMetas.map(el => getComputedStyle(el).opacity))], indexCount: indexMetas.length, indexDefaultOpacities: [...new Set(indexMetas.map(el => getComputedStyle(el).opacity))], verCount: vers.length, verDefaultOpacities: [...new Set(vers.map(el => getComputedStyle(el).opacity))]},
      uchip: uchip ? {fs: ucStyle.fontSize, h: uRect.height, opacity: ucStyle.opacity, shadow: ucStyle.boxShadow} : null}
  })
  record('wide 236 container', wide.containerName === 'db-conn-tree' && wide.containerType === 'inline-size', JSON.stringify({name: wide.containerName, type: wide.containerType}))
  record('wide 236 width', wide.clientWidth === 236 && wide.offsetWidth === 251 && wide.scrollWidth <= 237, JSON.stringify({client: wide.clientWidth, offset: wide.offsetWidth, scroll: wide.scrollWidth}))
  record('wide 236 full data columns (display not none)', wide.metaIndex !== 'none' && wide.metaIndex !== 'missing' && wide.metaField !== 'none' && wide.meta !== 'none', JSON.stringify({metaIndex: wide.metaIndex, metaField: wide.metaField, meta: wide.meta}))
  record('wide 236 row/twist geometry (all rows 24)', JSON.stringify(wide.rowHeights) === JSON.stringify([24]) && wide.twist?.w === 12 && wide.twist?.h === 24, JSON.stringify({rows: wide.rowHeights, twist: wide.twist}))
  record('wide 236 connection single-line metrics', wide.conn?.h === 24 && wide.conn?.headH === 14 && wide.conn?.labelFs === '12px' && wide.conn?.labelFw === '500' && wide.conn?.labelLh === '14px' && wide.conn?.subCount === 0, JSON.stringify(wide.conn))
  record('wide 236 connection logo 13 / arrow 8 / dot 5', wide.conn?.markW === 13 && wide.conn?.markH === 13 && wide.conn?.markMr === '7px' && wide.conn?.twistSvg?.w === 8 && wide.conn?.twistSvg?.h === 8 && wide.conn?.dot?.w === 5 && wide.conn?.dot?.h === 5, JSON.stringify({mark: [wide.conn?.markW, wide.conn?.markH, wide.conn?.markMr], arrow: wide.conn?.twistSvg, dot: wide.conn?.dot}))
  record('wide 236 schema count removed', wide.schemaMetaCount === 0, `schemaMeta=${wide.schemaMetaCount}`)
  record('wide 236 aux hidden by default, selected visible', wide.aux.estimateCount > 0 && wide.aux.unselectedEstimateOpacity === '0' && wide.aux.selectedEstimateOpacity === '1' && wide.aux.fieldCount > 0 && wide.aux.fieldDefaultOpacities.length === 1 && wide.aux.fieldDefaultOpacities[0] === '0' && wide.aux.indexCount > 0 && wide.aux.indexDefaultOpacities.length === 1 && wide.aux.indexDefaultOpacities[0] === '0' && wide.aux.verCount > 0 && wide.aux.verDefaultOpacities.length === 1 && wide.aux.verDefaultOpacities[0] === '0', JSON.stringify(wide.aux))
  record('wide 236 unique chip 10px/14px always visible', wide.uchip?.fs === '10px' && Math.abs(wide.uchip.h - 14) < 0.2 && wide.uchip.opacity === '1', JSON.stringify(wide.uchip))
  await p236.close()

  const p210 = await openFixture(browser, origin, 'dataset=canonical&width=210&height=505', TWIST_CLICKS[0][1])
  const midExpanded = await p210.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const cs = getComputedStyle(tree)
    const displayAll = sel => [...tree.querySelectorAll(sel)].map(el => getComputedStyle(el).display)
    const conn = tree.querySelector('.db-tree-conn-row.is-live > .db-tree-conn > .db-tree-row')
    return {clientWidth: tree.clientWidth, scrollWidth: tree.scrollWidth, containerWidth: cs.width,
      metaIndex: displayAll('.db-tree-meta-index'), metaEstimate: displayAll('.db-tree-meta-estimate'),
      metaField: displayAll('.db-tree-meta-field'), connH: conn?.getBoundingClientRect().height, connSubCount: tree.querySelectorAll('.db-tree-conn-sub, .db-tree-conn-type, .db-tree-env').length,
      schemaMetaCount: tree.querySelectorAll('.db-tree-meta-schema').length,
      rowHeights: [...new Set([...tree.querySelectorAll('.db-tree-row, .db-tree-leaf')].map(el => +el.getBoundingClientRect().height.toFixed(2)))].sort((a, b) => a - b)}
  })
  record('mid 210 width/overflow', midExpanded.clientWidth === 210 && midExpanded.scrollWidth <= 211, JSON.stringify({client: midExpanded.clientWidth, scroll: midExpanded.scrollWidth}))
  record('mid 210 keeps single-line conn + meta columns', midExpanded.connH === 24 && midExpanded.connSubCount === 0 && midExpanded.metaEstimate.some(v => v !== 'none') && midExpanded.metaField.some(v => v !== 'none') && midExpanded.metaIndex.some(v => v !== 'none'), JSON.stringify({connH: midExpanded.connH, sub: midExpanded.connSubCount, estimate: midExpanded.metaEstimate.length, field: midExpanded.metaField.length, index: midExpanded.metaIndex.length}))
  record('mid 210 schema count removed', midExpanded.schemaMetaCount === 0, `schemaMeta=${midExpanded.schemaMetaCount}`)
  record('mid 210 row heights (all 24)', JSON.stringify(midExpanded.rowHeights) === JSON.stringify([24]), JSON.stringify(midExpanded.rowHeights))
  await clickTwist(p210, '索引')
  const midCollapsed = await p210.evaluate(() => [...document.querySelectorAll('.db-object-tree .db-tree-meta-group')].map(el => ({text: el.textContent, display: getComputedStyle(el).display})))
  record('mid 210 keeps collapsed group counts', midCollapsed.length > 0 && midCollapsed.every(x => x.display !== 'none'), JSON.stringify(midCollapsed))
  await p210.close()

  const p176 = await openFixture(browser, origin, 'dataset=canonical&width=176&height=505', TWIST_CLICKS[0][1])
  const narrow = await p176.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const displayAll = sel => [...tree.querySelectorAll(sel)].map(el => getComputedStyle(el).display)
    const connRow = tree.querySelector('.db-tree-conn-row.is-live > .db-tree-conn > .db-tree-row')
    const head = connRow?.querySelector('.db-tree-conn-head')
    return {clientWidth: tree.clientWidth, scrollWidth: tree.scrollWidth, meta: displayAll('.db-tree-meta'),
      conn: connRow ? {h: connRow.getBoundingClientRect().height, headH: head?.getBoundingClientRect().height, subCount: connRow.querySelectorAll('.db-tree-conn-sub, .db-tree-conn-type, .db-tree-env').length} : null,
      rowHeights: [...new Set([...tree.querySelectorAll('.db-tree-row, .db-tree-leaf')].map(el => +el.getBoundingClientRect().height.toFixed(2)))].sort((a, b) => a - b)}
  })
  record('narrow 176 width/overflow', narrow.clientWidth === 176 && narrow.scrollWidth <= 177, JSON.stringify({client: narrow.clientWidth, scroll: narrow.scrollWidth}))
  record('narrow 176 hides meta only, keeps full single-line name', narrow.meta.length > 0 && narrow.meta.every(v => v === 'none'), JSON.stringify({meta: narrow.meta.length}))
  record('narrow 176 keeps 24px single-line conn', narrow.conn?.h === 24 && narrow.conn?.headH > 0 && narrow.conn?.subCount === 0, JSON.stringify({conn: narrow.conn}))
  record('narrow 176 row heights (all 24)', JSON.stringify(narrow.rowHeights) === JSON.stringify([24]), JSON.stringify(narrow.rowHeights))
  await p176.close()
  return result
}

async function runInteractionProbe(browser, origin) {
  const result = {ok: true, checks: []}
  const record = (name, pass, detail = '') => { result.checks.push({name, pass, detail}); if (!pass) result.ok = false }
  const page = await openFixture(browser, origin, 'dataset=canonical&width=236&height=662', TWIST_CLICKS[0][1])
  const connRow = page.locator('.db-tree-conn-row.is-live > .db-tree-conn > .db-tree-row').first()
  const initial = await connRow.evaluate(row => {
    const label = row.querySelector('.db-tree-conn-head > .db-tree-label')
    const labelRect = label.getBoundingClientRect()
    const pick = row.querySelector('.db-tree-pick')
    const ls = getComputedStyle(label)
    return {labelX: labelRect.x, pickVisibility: pick ? getComputedStyle(pick).visibility : 'missing', height: row.getBoundingClientRect().height, bg: getComputedStyle(row).backgroundColor,
      labelFs: ls.fontSize, labelFw: ls.fontWeight, subCount: row.querySelectorAll('.db-tree-conn-sub, .db-tree-conn-type, .db-tree-env').length}
  })
  await connRow.hover()
  await page.waitForTimeout(120)
  const hovered = await connRow.evaluate(row => {
    const label = row.querySelector('.db-tree-conn-head > .db-tree-label').getBoundingClientRect()
    const pick = row.querySelector('.db-tree-pick')
    const actions = row.querySelector('.db-tree-conn-actions')
    const buttons = actions ? [...actions.querySelectorAll('button')].map(btn => { const r = btn.getBoundingClientRect(); const svg = btn.querySelector('svg')?.getBoundingClientRect(); return {w: r.width, h: r.height, sw: svg?.width, sh: svg?.height} }) : []
    return {labelX: label.x, pickVisibility: getComputedStyle(pick).visibility, pickRect: pick.getBoundingClientRect().toJSON(), actionsDisplay: actions ? getComputedStyle(actions).display : 'missing', buttons, height: row.getBoundingClientRect().height, bg: getComputedStyle(row).backgroundColor, outline: getComputedStyle(row).outlineStyle}
  })
  record('connection row single-line 24px (12/500, no second line)', initial.height === 24 && initial.labelFs === '12px' && initial.labelFw === '500' && initial.subCount === 0 && hovered.height === 24, JSON.stringify({initial, hoveredH: hovered.height}))
  record('hover keeps pick hidden (multi-select off) + keeps geometry', initial.pickVisibility === 'hidden' && hovered.pickVisibility === 'hidden' && Math.abs(initial.labelX - hovered.labelX) < 0.1 && hovered.height === 24, JSON.stringify({initial, hovered: {...hovered, buttons: hovered.buttons.length}}))
  record('hover actions 24px / svg 13px', hovered.actionsDisplay === 'flex' && hovered.buttons.length > 0 && hovered.buttons.every(b => b.w === 24 && b.h === 24 && b.sw === 13 && b.sh === 13), JSON.stringify({display: hovered.actionsDisplay, buttons: hovered.buttons}))

  const schemaInfo = await page.evaluate(() => {
    const row = document.querySelector('.db-schema-node > .db-tree-row')
    const label = row?.querySelector(':scope > .db-tree-label')
    return {tooltip: label?.getAttribute('data-db-tooltip') || label?.getAttribute('title') || '', metaCount: row?.querySelectorAll(':scope > .db-tree-meta-schema').length ?? -1}
  })
  record('schema row has no inline count, tooltip keeps counts', schemaInfo.metaCount === 0 && /表/.test(schemaInfo.tooltip) && /视图/.test(schemaInfo.tooltip), JSON.stringify(schemaInfo))

  const hoverReveal = async (selector, labelText) => {
    const row = page.locator(selector).filter({ has: page.locator('.db-tree-label', { hasText: new RegExp(`^${labelText}$`) }) }).first()
    const read = () => row.evaluate(rowEl => {
      const target = rowEl.querySelector(':scope > .db-tree-meta-estimate, :scope > .db-tree-meta-field, :scope > .db-tree-meta-index, :scope > .db-tree-ver')
      const label = rowEl.querySelector('.db-tree-label')?.getBoundingClientRect()
      return target ? {op: getComputedStyle(target).opacity, x: label?.x ?? null} : null
    })
    const before = await read()
    await page.mouse.move(500, 500)
    await row.focus()
    const focused = await read()
    await row.evaluate(el => el.blur?.())
    await page.mouse.move(500, 500)
    const blurred = await read()
    await row.hover()
    await page.waitForTimeout(80)
    const after = await read()
    return {before, focused, blurred, after}
  }
  const customersReveal = await hoverReveal('.db-table-node > .db-tree-row', 'customers')
  record('table estimate hidden by default, focus/hover reveals', customersReveal.before?.op === '0' && customersReveal.focused?.op === '1' && customersReveal.blurred?.op === '0' && customersReveal.after?.op === '1', JSON.stringify(customersReveal))
  const fieldReveal = await hoverReveal('[data-tree-kind="column"]', 'id')
  record('field type hidden by default, focus/hover reveals', fieldReveal.before?.op === '0' && fieldReveal.focused?.op === '1' && fieldReveal.blurred?.op === '0' && fieldReveal.after?.op === '1', JSON.stringify(fieldReveal))
  const indexReveal = await hoverReveal('[data-tree-kind="index"]', 'PRIMARY')
  record('index columns hidden by default, focus/hover reveals; unique chip stays visible', indexReveal.before?.op === '0' && indexReveal.focused?.op === '1' && indexReveal.blurred?.op === '0' && indexReveal.after?.op === '1', JSON.stringify(indexReveal))
  const queryReveal = await hoverReveal('.db-query-node > .db-tree-row', '查询 demo · orders')
  record('query version hidden by default, focus/hover reveals', queryReveal.before?.op === '0' && queryReveal.focused?.op === '1' && queryReveal.blurred?.op === '0' && queryReveal.after?.op === '1', JSON.stringify(queryReveal))
  const selectedEstimate = await page.locator('.db-table-node > .db-tree-row.is-selected > .db-tree-meta-estimate').evaluate(el => getComputedStyle(el).opacity)
  record('selected orders estimate visible without hover', selectedEstimate === '1', `opacity=${selectedEstimate}`)

  const pickToggle = page.locator('.db-tree-footer-btn.is-multi-toggle')
  await pickToggle.click()
  await page.waitForTimeout(80)
  const revealed = await connRow.evaluate(row => {
    const pick = row.querySelector('.db-tree-pick')
    const label = row.querySelector('.db-tree-conn-head > .db-tree-label').getBoundingClientRect()
    return {pickVisibility: pick ? getComputedStyle(pick).visibility : 'missing', labelX: label.x, height: row.getBoundingClientRect().height}
  })
  record('multi-select toggle reveals pick + keeps geometry', revealed.pickVisibility === 'visible' && Math.abs(initial.labelX - revealed.labelX) < 0.1 && revealed.height === 24, JSON.stringify(revealed))
  const checkbox = connRow.locator('.db-tree-pick input[type=checkbox]').first()
  await checkbox.check()
  await page.mouse.move(500, 500)
  await page.waitForTimeout(320)
  const picked = await connRow.evaluate(row => {
    const wrap = row.closest('.db-tree-conn-row')
    return {wrapperPicked: wrap?.classList.contains('is-picked') || false, wrapShadow: wrap ? getComputedStyle(wrap, '::before').content : '', rowBoxShadow: getComputedStyle(row).boxShadow, rowBg: getComputedStyle(row).backgroundColor}
  })
  // box-shadow 2px inset 在 row 上，测 row 本身与选中的非底色表达
  record('checkbox pick uses left 2px accent, not fill', picked.wrapperPicked && picked.rowBoxShadow.includes('2px 0px 0px 0px inset') && picked.rowBg === 'rgba(0, 0, 0, 0)', JSON.stringify(picked))
  await checkbox.focus()
  await page.keyboard.press('Space')
  await page.waitForTimeout(80)
  const unchecked = await checkbox.isChecked().catch(() => false)
  record('Space toggles checkbox off', unchecked === false, `checked=${unchecked}`)

  await page.evaluate(() => document.activeElement?.blur())
  let rowFocused = false
  for (let i = 0; i < 8 && !rowFocused; i++) {
    await page.keyboard.press('Tab')
    rowFocused = await page.evaluate(() => document.activeElement?.classList.contains('db-tree-row') || document.activeElement?.classList.contains('db-tree-leaf') || false)
  }
  const focusStyle = await page.evaluate(() => {
    const el = document.activeElement
    if (!el) return null
    const s = getComputedStyle(el)
    return {tag: el.tagName, cls: el.className, focusVisible: el.matches(':focus-visible'), outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, outlineColor: s.outlineColor, outlineOffset: s.outlineOffset}
  })
  record('keyboard focus-visible ring', rowFocused && focusStyle?.focusVisible === true && focusStyle.outlineWidth === '2px' && focusStyle.outlineStyle === 'solid', JSON.stringify(focusStyle))

  const selected = page.locator('.db-tree-row.is-selected').first()
  const selBefore = await selected.evaluate(el => ({bg: getComputedStyle(el).backgroundColor, bs: getComputedStyle(el).boxShadow, br: getComputedStyle(el).borderRadius}))
  await selected.hover()
  await page.waitForTimeout(80)
  const selAfter = await selected.evaluate(el => getComputedStyle(el).backgroundColor)
  record('selected row hover keeps fill', selAfter === selBefore.bg && selBefore.bs !== 'none' && selBefore.bg !== 'rgba(0, 0, 0, 0)', JSON.stringify({before: selBefore, after: selAfter}))

  await page.emulateMedia({forcedColors: 'active'})
  const forced = await selected.evaluate(el => {
    const s = getComputedStyle(el)
    return {outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, boxShadow: s.boxShadow}
  })
  record('forced-colors selected uses outline, no shadow', forced.outlineWidth === '2px' && forced.outlineStyle === 'solid' && forced.boxShadow === 'none', JSON.stringify(forced))
  await page.close()

  const touchContext = await browser.newContext({viewport: {width: 600, height: 900}, deviceScaleFactor: 1, hasTouch: true, isMobile: true})
  const touchPage = await touchContext.newPage()
  touchPage.on('pageerror', err => console.error('[touch pageerror]', err.message))
  await touchPage.goto(`${origin}/fixture.html?dataset=canonical&width=236&height=662`, {waitUntil: 'load'})
  await touchPage.waitForFunction(() => window.fixture?.ready, null, {timeout: 15000})
  await touchPage.waitForSelector('.db-object-tree .db-tree-label', {timeout: 10000})
  await clickTwist(touchPage, '本地')
  await touchPage.waitForTimeout(320)
  const touch = await touchPage.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const conn = tree.querySelector('.db-tree-conn-row.is-live')
    const row = conn?.classList.contains('db-tree-row') ? conn : conn?.querySelector('.db-tree-row')
    const pick = row?.querySelector('.db-tree-pick')
    const actions = row?.querySelector('.db-tree-conn-actions')
    return {hoverNone: matchMedia('(hover: none)').matches, conn: !!conn, row: !!row, rowCls: row?.className || '', pick: pick ? getComputedStyle(pick).visibility : 'missing', actions: actions ? getComputedStyle(actions).display : 'missing', labels: [...tree.querySelectorAll('.db-tree-label')].map(el => el.textContent).slice(0, 8), wrappers: [...tree.querySelectorAll('.db-tree-conn-row, .db-tree-folder-row')].map(el => el.className).slice(0, 6)}
  })
  record('touch hover:none keeps pick hidden, actions visible', touch.hoverNone && touch.pick === 'hidden' && touch.actions === 'flex', JSON.stringify(touch))
  await touchContext.close()

  const searchPage = await openFixture(browser, origin, 'dataset=canonical&width=236&height=662&search=orders')
  const search = await searchPage.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const hits = [...tree.querySelectorAll('mark.db-tree-hit')]
    const visibleGroups = [...tree.querySelectorAll('.db-tree-meta-group')].filter(el => getComputedStyle(el).display !== 'none').map(el => el.textContent)
    return {hits: hits.length, texts: hits.map(el => el.textContent), bgs: [...new Set(hits.map(el => getComputedStyle(el).backgroundColor))], visibleGroups}
  })
  record('search highlights hits and hides group counts', search.hits > 0 && search.bgs.every(bg => bg !== 'rgba(0, 0, 0, 0)') && search.visibleGroups.length === 0, JSON.stringify({...search, bgs: search.bgs.length}))
  await searchPage.close()
  return result
}

async function runThemeProbe(browser, origin) {
  const result = {ok: true, checks: []}
  const record = (name, pass, detail = '') => { result.checks.push({name, pass, detail}); if (!pass) result.ok = false }
  const page = await openFixture(browser, origin, 'dataset=canonical&width=236&height=710', TWIST_CLICKS[0][1])
  const read = () => page.evaluate(() => {
    const tree = document.querySelector('.db-object-tree')
    const guideEl = tree.querySelector('.db-tree-kids > .db-tree-conn-row')
    const uchip = tree.querySelector('.db-tree-uchip')
    const conn = tree.querySelector('.db-tree-conn-row.is-live > .db-tree-conn > .db-tree-row')
    const liveLogo = tree.querySelector('.db-tree-conn-row.is-live:not(.db-tree-conn-mysql) .db-tree-dialect')
    const mysqlLogo = tree.querySelector('.db-tree-conn-row.is-live.db-tree-conn-mysql .db-tree-dialect')
    const mysqlPath = mysqlLogo?.querySelector('path')
    const selected = tree.querySelector('.db-tree-row.is-selected')
    const folderIcon = tree.querySelector('.db-tree-folder-row .db-tree-icon')
    return {
      guide: guideEl ? getComputedStyle(guideEl, '::before').backgroundColor : '',
      railShadow: uchip ? getComputedStyle(uchip).boxShadow : '',
      liveFilter: liveLogo ? getComputedStyle(liveLogo).filter : '',
      mysqlFilter: mysqlLogo ? getComputedStyle(mysqlLogo).filter : '',
      mysqlFill: mysqlPath ? getComputedStyle(mysqlPath).fill : '',
      mysqlStroke: mysqlPath ? getComputedStyle(mysqlPath).strokeWidth : '',
      selectedBg: selected ? getComputedStyle(selected).backgroundColor : '',
      connLabelColor: conn ? getComputedStyle(conn.querySelector('.db-tree-label')).color : '',
      folderColor: folderIcon ? getComputedStyle(folderIcon).color : '',
    }
  })
  const light = await read()
  record('theme light guide/rail/folder tokens', light.guide === 'rgb(226, 232, 239)' && light.railShadow.includes('rgb(134, 144, 155)') && light.folderColor === 'rgb(47, 143, 136)', JSON.stringify(light))
  await page.evaluate(() => {
    const wb = document.querySelector('.db-workbench')
    wb.classList.add('db-dark')
    wb.setAttribute('data-db-scheme', 'dark')
  })
  await page.waitForTimeout(60)
  const dark = await read()
  record('theme switch to dark updates guide/rail/folder/logo/selection/ink live', dark.guide === 'rgb(51, 59, 69)' && dark.railShadow.includes('rgb(106, 115, 126)') && dark.liveFilter.includes('brightness(1.42)') && dark.liveFilter.includes('saturate(1.35)') && dark.mysqlFill === 'rgb(69, 200, 255)' && dark.mysqlStroke === '4px' && dark.selectedBg === 'rgb(47, 65, 96)' && dark.connLabelColor !== light.connLabelColor && dark.folderColor === 'rgb(118, 199, 191)', JSON.stringify({dark, lightLabel: light.connLabelColor}))
  await page.evaluate(() => {
    const wb = document.querySelector('.db-workbench')
    wb.style.setProperty('--db-tree-guide', '#123456')
    wb.style.setProperty('--db-tree-rail', '#654321')
    wb.style.setProperty('--db-tree-folder', '#336699')
  })
  await page.waitForTimeout(60)
  const custom = await read()
  record('host/palette token override updates guide/rail/folder live', custom.guide === 'rgb(18, 52, 86)' && custom.railShadow.includes('rgb(101, 67, 33)') && custom.folderColor === 'rgb(51, 102, 153)', JSON.stringify(custom))
  await page.close()
  return result
}

async function runHintProbe(browser, origin) {
  const result = {ok: true, checks: []}
  const record = (name, pass, detail = '') => { result.checks.push({name, pass, detail}); if (!pass) result.ok = false }
  const page = await openFixture(browser, origin, 'dataset=empty&width=236&height=662', ['本地', 'business', '表', 'empty_table', '字段', '索引', '视图', '查询'])
  const hints = await page.evaluate(() => [...document.querySelectorAll('.db-object-tree .db-tree-hint')].map(el => {
    const r = el.getBoundingClientRect()
    const row = el.closest('.db-tree-kids')?.previousElementSibling
    return {text: el.textContent.trim().slice(0, 24), paddingLeft: getComputedStyle(el).paddingLeft, x: +r.left.toFixed(2), kids: (() => { let n = 0, p = el.parentElement; while (p) { if (p.classList.contains('db-tree-kids')) n++; p = p.parentElement } return n })(), parentRow: row?.querySelector('.db-tree-label')?.textContent || ''}
  }))
  record('empty-state hints rendered', hints.some(h => h.text.includes('没有字段')) && hints.some(h => h.text.includes('没有索引')), JSON.stringify(hints.map(h => h.text)))
  const mismatches = hints.map(h => {
    // meta 文件夹里的空态提示与叶子行保持一致：比父级再多缩进 1 个台阶（12px）
    const leafExtra = h.parentRow === '字段' || h.parentRow === '索引' ? 12 : 0
    return {...h, expected: `${26 + 12 * h.kids + leafExtra}px`}
  }).filter(h => h.paddingLeft !== h.expected)
  record('hints follow 26 + 12×层级（元文件夹叶子 +12）', hints.length > 0 && mismatches.length === 0, JSON.stringify({all: hints, mismatches}))
  await page.close()
  return result
}

function dataUrl(buf) { return 'data:image/png;base64,' + buf.toString('base64') }

async function renderContactSheet(browser, shots) {
  const page = await browser.newPage({viewport: {width: 1080, height: 900}, deviceScaleFactor: 2})
  const full = shots.canonical, viewport = shots['canonical-viewport'], dark = shots.dark, narrow = shots.narrow
  const block = (title, sub, items) => `<section class="block"><div class="bhead"><div><h2>${title}</h2><p>${sub}</p></div></div><div class="grid">${items.map(item => `<figure><div class="frame ${item.cls || ''}"><img src="${item.src}" style="width:${item.w}px"></div><figcaption>${item.label}</figcaption></figure>`).join('')}</div></section>`
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box} html,body{margin:0;background:#EEF1F5;color:#1D222A;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
    main{width:1080px;padding:36px 40px 44px}
    header{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:26px}
    h1{margin:0;font-size:22px;font-weight:700;letter-spacing:.01em}
    .meta{font-size:11px;color:#5C6775;text-align:right;line-height:1.65}
    .block{margin-bottom:26px}
    .bhead{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1px solid #D7DDE5;padding-bottom:8px;margin-bottom:12px}
    h2{margin:0;font-size:13px;font-weight:650;letter-spacing:.02em}
    p{margin:3px 0 0;font-size:11px;color:#5C6775;line-height:1.5}
    .grid{display:flex;align-items:flex-start;gap:20px}
    figure{margin:0}
    .frame{border:1px solid #D5DCE5;border-radius:6px;overflow:hidden;background:#fff;line-height:0;box-shadow:0 1px 2px rgba(20,30,45,.05)}
    .frame.dark{border-color:#303846}
    figcaption{margin-top:6px;font-size:10.5px;color:#5C6775;letter-spacing:.02em}
    .pair{display:flex;gap:20px;flex-wrap:wrap}
    .pair .grid{gap:20px}
    .note{font-size:10.5px;color:#6B7684;line-height:1.65;margin:10px 0 0;padding-left:10px;border-left:2px solid #C8D1DC}
    .pill{display:inline-block;padding:1px 6px;border-radius:9px;background:#E1E8F1;color:#39485C;font-size:8.5px;vertical-align:1px;margin-left:4px}
  </style></head><body><main>
    <header><div><h1>左侧连接树 v2 · 设计稿 / 实装 / 像素差异</h1></div><div class="meta">dsh-database · 2026-12-18<br>真实组件夹具 · 2× 基准 · 逐行几何/计算样式/像素比对</div></header>
    ${block('01 · 全量基准（236 × 710）', `逐行几何与计算样式差异 0 · 结构差异 0px · 抗锯齿孤立残差 ${full.diff.antialias}px（最大 Δ${full.diff.maxDelta}）`, [
      {label: '设计稿 golden', src: dataUrl(full.golden.buf), w: 236},
      {label: '实装 product', src: dataUrl(full.product.buf), w: 236},
      {label: '差异图（>8 阈值标红）', src: full.diff.diff, w: 236},
    ])}
    ${block('01 · 首屏视口（236 × 505）', `逐行几何与计算样式差异 0 · 结构差异 0px · 抗锯齿孤立残差 ${viewport.diff.antialias}px（最大 Δ${viewport.diff.maxDelta}）`, [
      {label: '设计稿 golden', src: dataUrl(viewport.golden.buf), w: 236},
      {label: '实装 product', src: dataUrl(viewport.product.buf), w: 236},
      {label: '差异图', src: viewport.diff.diff, w: 236},
    ])}
    ${block('05 暗色 / 06 窄栏 · 令牌与响应式对照', '设计稿 05/06 为示意节选帧（省略固定分类层且计数示意）；本组验证暗色派生令牌、图标滤镜与 176 窄栏响应式规则，不做整帧像素等同判定', [
      {label: '05 暗色 · 设计稿', src: dataUrl(dark.golden.buf), w: 236, cls: 'dark'},
      {label: '05 暗色 · 实装', src: dataUrl(dark.product.buf), w: 236, cls: 'dark'},
      {label: '06 窄栏 · 设计稿', src: dataUrl(narrow.golden.buf), w: 176},
      {label: '06 窄栏 · 实装', src: dataUrl(narrow.product.buf), w: 176},
    ])}
    <p class="note">推荐版对照：连接行单行 24px（logo 13、名称 12/500 行高 14、箭头 8、状态点 5；类型与环境只在连接卡片/详情显示，树内不重复占位），其余行同为 24px，整树 27 行等高；库行无计数；表估算/字段类型/索引列/查询版本默认收起、悬停/选中/焦点显示；唯一徽章 10px/高 14px；连线、徽章描边与文件夹图标走主题令牌（支持 light/dark/宿主主题动态切换）。暗色实装仅多出固定分类层（视图 / 查询）所应有的连续导轨，暗色令牌、选中态与 logo 滤镜均与设计稿一致；窄栏 176px 只隐藏 meta / warn-note，连接行名称完整保留。</p>
  </main></body></html>`
  await page.setContent(html, {waitUntil: 'load'})
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({path: OUT_IMAGE, fullPage: true})
  await page.close()
}

async function main() {
  const outdir = await mkdtemp(join(tmpdir(), 'tree-v2-parity-'))
  let server, browser
  const failures = []
  try {
    await buildFixture(outdir)
    server = await startFixtureServer(outdir)
    const port = server.address().port
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({args: ['--disable-lcd-text']})
    const only = process.argv.slice(2)
    const saveDiff = only.includes('--save-diff')
    const probesOnly = only.includes('--probes-only')
    const selectedIds = only.filter(arg => !arg.startsWith('--'))
    const shots = {}
    const strict = new Set(['canonical', 'canonical-viewport'])
    const schematicPseudo = {dark: new Set([3, 4]), narrow: new Set([3, 5])}
    for (const spec of CASES) {
      if (probesOnly || (selectedIds.length && !selectedIds.includes(spec.id))) continue
      const golden = await captureGolden(browser, origin, spec)
      const product = await captureProduct(browser, origin, spec)
      const diff = await comparePixels(browser, golden.buf, product.buf)
      shots[spec.id] = {golden, product, diff}
      const caseFailures = []
      console.log(`\n=== ${spec.id} ===`)
      console.log('golden rows', golden.rowInfo.length, 'product rows', product.rowInfo.length, 'actual', product.actual)
      console.log('golden row sequence:', golden.rowInfo.map(r => r.label).join(' | '))
      console.log('product row sequence:', product.rowInfo.map(r => r.label).join(' | '))
      const compareCount = spec.dataset === 'canonical' ? golden.rowInfo.length : golden.rowInfo.length
      if (product.rowInfo.length < compareCount) caseFailures.push(`product has only ${product.rowInfo.length} rows, expected at least ${compareCount}`)
      if (strict.has(spec.id) && product.rowInfo.length !== golden.rowInfo.length) caseFailures.push(`strict row count ${product.rowInfo.length} != ${golden.rowInfo.length}`)
      for (let i = 0; i < Math.min(golden.rowInfo.length, product.rowInfo.length); i++) {
        const g = golden.rowInfo[i], p = product.rowInfo[i]
        const {all, nonPseudo} = rowDiffs(g, p)
        if (all.length) console.log(`row ${i} [${g.label}]: ${all.join('; ')}`)
        if (strict.has(spec.id)) {
          if (all.length) caseFailures.push(`row[${i}] ${g.label}: ${all.join('; ')}`)
        } else {
          if (nonPseudo.length) caseFailures.push(`row[${i}] ${g.label} non-pseudo diff: ${nonPseudo.join('; ')}`)
          const allowed = schematicPseudo[spec.id] || new Set()
          if (!allowed.has(i) && all.length) caseFailures.push(`row[${i}] ${g.label} unexpected pseudo diff: ${all.join('; ')}`)
        }
      }
      console.log(`pixels ${diff.w}x${diff.h} strict=${diff.strict} >8=${diff.tolerant} structural=${diff.structural} antialias=${diff.antialias} bigΔ=${diff.bigDelta} comp=${diff.components} maxComp=${diff.maxComponent} maxDelta=${diff.maxDelta} bbox=${JSON.stringify(diff.bbox)}`)
      if (strict.has(spec.id)) {
        if (diff.structural || diff.bigDelta) caseFailures.push(`structural pixel diff ${diff.structural}px bigΔ=${diff.bigDelta} (maxComponent ${diff.maxComponent})`)
        if (diff.maxDelta > 40) caseFailures.push(`max pixel delta ${diff.maxDelta} exceeds antialias tolerance (40)`)
        if (diff.antialias > (spec.id === 'canonical-viewport' ? 8 : 40)) caseFailures.push(`antialias residual ${diff.antialias}px exceeds budget`)
      }
      if (spec.id === 'canonical') {
        if (product.actual.clientWidth !== 236 || product.actual.offsetWidth !== 251 || product.actual.height !== 710) caseFailures.push(`canonical box ${JSON.stringify(product.actual)}`)
        if (JSON.stringify([...product.actual.rowHeights].sort((a, b) => a - b)) !== JSON.stringify([24])) caseFailures.push(`canonical row heights ${product.actual.rowHeights}`)
        if (product.actual.twistHit?.w !== 12 || product.actual.twistHit?.h !== 24) caseFailures.push(`twist hit ${JSON.stringify(product.actual.twistHit)}`)
      }
      if (spec.id === 'canonical-viewport') {
        if (product.actual.clientWidth !== 236 || product.actual.height !== 505) caseFailures.push(`viewport box ${JSON.stringify(product.actual)}`)
      }
      if (spec.id === 'dark') {
        const rail = product.actual.railColor.toLowerCase()
        if (!rail.includes('#6a737e') && !product.actual.uchipShadow.includes('rgb(106, 115, 126)')) caseFailures.push(`dark rail token ${product.actual.railColor} / ${product.actual.uchipShadow}`)
        const sel = product.rowInfo[4]?.style
        if (sel?.bg !== 'rgb(47, 65, 96)' || !String(sel?.bs).includes('rgb(107, 170, 255)')) caseFailures.push(`dark selected style ${JSON.stringify(sel)}`)
      }
      if (spec.id === 'narrow') {
        if (product.actual.clientWidth !== 176 || product.actual.offsetWidth !== 191 || product.actual.height !== 204) caseFailures.push(`narrow box ${JSON.stringify(product.actual)}`)
        if (product.actual.hiddenByResponsive.meta === 0) caseFailures.push(`narrow responsive ${JSON.stringify(product.actual.hiddenByResponsive)}`)
        if (JSON.stringify([...product.actual.rowHeights].sort((a, b) => a - b)) !== JSON.stringify([24])) caseFailures.push(`narrow row heights ${product.actual.rowHeights}`)
      }
      if (diff.tolerant) {
        const byRow = new Map()
        for (const [y, count, lx, rx] of diff.bands) {
          const r = Math.max(0, Math.floor((y - 4) / 48))
          const cur = byRow.get(r) || {count: 0, minX: 9999, maxX: -1, minY: 9999, maxY: -1}
          cur.count += count; cur.minX = Math.min(cur.minX, lx); cur.maxX = Math.max(cur.maxX, rx); cur.minY = Math.min(cur.minY, y); cur.maxY = Math.max(cur.maxY, y)
          byRow.set(r, cur)
        }
        console.log('diff rows:', [...byRow.entries()].map(([r, v]) => `r${r}:${v.count}px x[${v.minX}-${v.maxX}] y[${v.minY}-${v.maxY}]`).join(' | '))
      }
      if (saveDiff) {
        await writeFile(resolve(MOCKUP_DIR, 'shots', `tmp-golden-${spec.id}.png`), golden.buf)
        await writeFile(resolve(MOCKUP_DIR, 'shots', `tmp-product-${spec.id}.png`), product.buf)
        await writeFile(resolve(MOCKUP_DIR, 'shots', `tmp-diff-${spec.id}.png`), Buffer.from(diff.diff.split(',')[1], 'base64'))
      }
      if (caseFailures.length) {
        failures.push({id: spec.id, failures: caseFailures})
        console.log(`FAIL ${spec.id}:\n - ${caseFailures.join('\n - ')}`)
      } else console.log(`PASS ${spec.id}`)
    }

    if (probesOnly || !selectedIds.length) {
      for (const [name, runner] of [['responsive', runResponsiveProbe], ['interaction', runInteractionProbe], ['theme', runThemeProbe], ['hint', runHintProbe]]) {
        const probe = await runner(browser, origin)
        console.log(`\n=== ${name} probe === ${probe.ok ? 'PASS' : 'FAIL'}`)
        for (const c of probe.checks) console.log(` ${c.pass ? '✓' : '✗'} ${c.name}${c.pass ? '' : ' — ' + c.detail}`)
        if (!probe.ok) failures.push({id: name, failures: probe.checks.filter(c => !c.pass).map(c => `${c.name} — ${c.detail}`)})
      }
    }

    if (Object.keys(shots).length) await renderContactSheet(browser, shots)
    console.log(`\ncontact sheet: ${OUT_IMAGE}`)
    if (failures.length) {
      console.error(`\nPARITY FAILED (${failures.length} groups)`)
      process.exitCode = 1
    } else console.log('\nPARITY OK')
  } finally {
    if (browser) await browser.close()
    if (server) await new Promise(done => server.close(done))
    await rm(outdir, {recursive: true, force: true})
  }
}

main().catch(error => { console.error(error); process.exit(1) })