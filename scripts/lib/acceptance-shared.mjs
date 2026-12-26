/**
 * 验收夹具的统一真值来源。
 *
 * LA-02（toast × 命令条相交）在三处脚本里各写了一份 fixture 文案，导致同一条断言
 * 出现 10192 / 10950 / 9520 三个数值。文案与相交面积定义只允许在这里定义一次。
 */
export const ACTIVATE_FAILURE_TEXT = '无法保存当前连接：凭证读取失败。'

/** 消息视图的真实容器与本次夹具的固定契约，避免量到已经卸载的结果网格。 */
export const RESULT_MESSAGE_SELECTOR = '.db-query-result-body'

/**
 * GA-06 消息页签：可见 + 非空正文 + 执行回执 + 固定 SQL 契约，四项 AND。
 * 错误视图不属于一次成功的查询消息，即使有文字也必须失败。
 */
export function resultTabsVerdict({ selected, visible, body, hasReceipts, hasSuccessReceipt, hasContractSql, errorView }) {
  const text = String(body || '').trim()
  const conditions = {
    selected: selected === 'true',
    visible: visible === true,
    nonEmpty: text.length > 0,
    receipts: hasReceipts === true,
    successReceipt: hasSuccessReceipt === true,
    contractSql: hasContractSql === true,
    notError: errorView !== true,
  }
  return { pass: Object.values(conditions).every(Boolean), conditions, actual: text }
}

/**
 * 未批准 console.error 白名单。默认不豁免任何错误；只有能证明是夹具噪声的
 * 精确全文正则才可加入，禁止用 /404|network|favicon/ 之类宽泛匹配吞掉真实异常。
 * pageerror 永不适用白名单。
 */
export const BENIGN_CONSOLE_ERROR_PATTERNS = Object.freeze([])

export function isApprovedConsoleNoise(text, patterns = BENIGN_CONSOLE_ERROR_PATTERNS) {
  const value = String(text || '')
  return patterns.some(pattern => (pattern instanceof RegExp ? pattern : new RegExp(pattern)).test(value))
}

/** 每条未批准运行时诊断都成为独立失败项，直接参与报告计数和退出码。 */
export function runtimeFailureItems(diagnostics, { region = 'RUNTIME', dimension = 'interaction' } = {}) {
  return diagnostics
    .filter(item => item.kind === 'pageerror' || item.approved !== true)
    .map((item, index) => ({
      id: `${region}-RUNTIME-${index + 1}`,
      region,
      dimension,
      channel: 'C',
      name: item.kind === 'pageerror' ? '页面运行时异常' : '未批准的 console.error',
      status: 'fail',
      reason: `${item.kind}：${item.text}`,
      expected: item.kind === 'pageerror' ? '无 pageerror' : '无未批准 console.error',
      actual: item.text,
    }))
}

/** 两个 DOMRect（或 {left,top,width,height,right,bottom}）的相交面积。 */
export function overlapArea(a, b) {
  if (!a || !b) return 0
  const aRight = a.right ?? a.left + a.width
  const aBottom = a.bottom ?? a.top + a.height
  const bRight = b.right ?? b.left + b.width
  const bBottom = b.bottom ?? b.top + b.height
  const width = Math.max(0, Math.min(aRight, bRight) - Math.max(a.left, b.left))
  const height = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.top, b.top))
  return width * height
}

/**
 * LA-02 的可遮挡目标清单。
 *
 * 旧判据只测「toast × 命令条」，toast 被移到底部后命令条天然不相交，属于「挪位置换绿灯」。
 * 这里把 toast 可能压住的可视区域全部列出，逐目标出相交面积，判据统一 ≤1px²。
 * `legacy: true` 标记旧判据唯一覆盖的目标，用于区分「新增目标暴露的遗漏」与「回归」。
 */
export const TOAST_OCCLUSION_TARGETS = [
  { id: 'LA-02.1', label: '命令条', selector: '.db-sql-toolbar', legacy: true },
  { id: 'LA-02.2', label: '结果页脚', selector: '.db-query-result-foot' },
  { id: 'LA-02.3', label: '连接状态栏', selector: '.db-shell-status' },
  { id: 'LA-02.4', label: '结果网格可视区', selector: '.db-query-result-grid .db-grid-scroll' },
  { id: 'LA-02.5', label: '编辑器可视区', selector: '.db-editor' },
  { id: 'LA-02.6', label: '查找条', selector: '.db-query-result-search-slot' },
]

export const OCCLUSION_TOLERANCE_PX2 = 1

/**
 * D8 裁决（2026-11-14）：允许 toast 只遮结果网格可视区，固定条一律 0px²。
 * 理由：1024×775 下纵向被命令条/编辑器/网格/查找条/页脚/状态栏连续占满，33px 浮层必然压中一段；
 * 下移只是把面积从查找条搬到网格，属于搬家。因此固定条保持严格，网格改为附加条件。
 */
export const TOAST_FIXED_TARGETS = [
  { id: 'LA-02.1', label: '命令条', selector: '.db-sql-toolbar', legacy: true },
  { id: 'LA-02.6', label: '查找条', selector: '.db-query-result-search-slot' },
  { id: 'LA-02.2', label: '结果页脚', selector: '.db-query-result-foot' },
  { id: 'LA-02.3', label: '连接状态栏', selector: '.db-shell-status' },
]

/** 网格可视区允许相交，但不得盖列头 / 滚动条，且 toast 必须可关闭。 */
export const TOAST_GRID_TARGET = { id: 'LA-02.4', label: '结果网格可视区', selector: '.db-query-result-grid .db-grid-scroll' }
/** toast 底边距视口底沿用 80（状态栏 + 页脚 + 查找条 + 间距的近似值，容差 1；判定只看是否遮挡）。 */
export const TOAST_BOTTOM_OFFSET = 80
export const TOAST_BOTTOM_TOLERANCE_PX = 1

/**
 * 逐目标计算 toast 的相交面积。
 * @param toastRect toast 的矩形；缺失时返回全 null 的报告，由调用方判失败。
 * @param targets [{ id, label, legacy?, rect: 矩形|null }]
 */
export function summarizeOcclusion(toastRect, targets) {
  const rows = targets.map(target => ({
    id: target.id,
    label: target.label,
    legacy: target.legacy === true,
    rect: target.rect || null,
    area: toastRect && target.rect ? Math.round(overlapArea(toastRect, target.rect) * 10) / 10 : null,
  }))
  const blocked = rows.filter(row => row.area !== null && row.area > OCCLUSION_TOLERANCE_PX2)
  return {
    rows,
    pass: !!toastRect && blocked.length === 0,
    blocked,
    // 旧判据目标全绿、但新增目标有相交 → 属于原判据遗漏，不是本次引入的缺陷。
    legacyMissed: blocked.length > 0 && !blocked.some(row => row.legacy),
  }
}

/** 渲染成「命令条=0px²；结果页脚=0px²；…」的一行文本。 */
export function formatOcclusion(rows) {
  return rows
    .map(row => `${row.label}=${row.area === null ? '缺失（该页无此容器）' : `${row.area}px²`}`)
    .join('；')
}

/**
 * B13a：Esc 必须是「清空 + 关闭 + 焦点回网格 + Ctrl+F 可重开」四个条件同时成立（AND）。
 * 旧判据 `!visible || value === ''` 是 OR，会让「只清空不关闭」误判为通过。
 */
export function escClosePass({ visible, value, onGrid, reopened }) {
  return visible === false && (value === '' || value === null) && onGrid === true && reopened === true
}

/** B13b：清除按钮只清空，不关闭；值清空、焦点仍在输入框、查找条仍可见（三项 AND）。 */
export function clearKeepPass({ visible, value, focusInInput }) {
  return visible === true && value === '' && focusInInput === true
}

/**
 * 模块验收夹具基座（m00 交付，唯一实现，模块只消费不得另写一套）。
 *
 * 用法（三步）：
 *   const fixture = { build: () => createWorkbenchFixture({ connections, folders, schemas, tables, queries, sql }) }
 *   checks 里用 ctx.page / ctx.fixture；需要跨断言清理时在 check 上写 `restore: async ({ page }) => …`，
 *   或给 fixture 统一写 `afterEach`，runner 每条断言结束都会强制调用（失败即记 FAIL，不许静默）。
 *
 * 挂的是真实组件 WorkbenchShell（左树 + 右侧 SQL 工作台），mock 的只有宿主 bridge：
 * 因此 m01/m02（左树）与 m04/m06（命令条/结果区）共用同一份夹具，不再各写一套。
 */
const FIXTURE_HTML = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
  '<link rel="stylesheet" href="/fixture.css">' +
  // 验收测的是最终态，不是过渡帧：宿主的 --db-transition 会让点击/悬停后的颜色停在中间值，
  // 造成「同一颜色判成不同」的假红。统一关掉过渡与动画，一处生效，不必每份用例自己 sleep。
  '<style>html,body,#app{height:100%;margin:0}' +
  '*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:0s!important;animation-delay:0s!important}</style>' +
  '</head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'

function fixtureSource(data) {
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import './src/client/style.css'
import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
import { ConnectionForm } from './src/client/workspace/connection/connection-form.tsx'
import { useWorkbenchTheme } from './src/client/workspace/parts/theme/use-workbench-theme.ts'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const DATA = ${JSON.stringify(data)}
const result = { columns: DATA.result.columns, rows: DATA.result.rows, truncated: false, elapsedMs: 4, ...(DATA.result.sqlSource ? { sqlSource: DATA.result.sqlSource } : {}) }
let templateFailures = 0

function catalogFor(input) {
  const base = { collectedAt: '2026-11-15', source: 'verify fixture' }
  const kind = input && input.kind
  if (kind === 'schemas') return { ...base, items: DATA.schemas.map((name) => ({ name })), more: false }
  if (kind === 'tables') {
    const schema = input && input.schema
    const items = DATA.tableList.filter((item) => !schema || item.schema === schema)
      .map((item) => ({ name: item.name, kind: item.kind || 'TABLE', comment: item.comment || '' }))
    return { ...base, items, more: false }
  }
  return { ...base, columns: DATA.columns, indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, definition: { status: 'actual', values: [] } }
}

const bridge = {
  conversationId: 'verify-fixture',
  tables: () => [],
  execute: async () => result,
  // 人工 SQL 通道契约（宿主 query.mjs:executeManualSql L306-330）：多语句按条执行并回传 { ...最后一条, batch }。
  // 夹具此前不看语句数、恒回一份结果，导致「两条语句 → 结果1/结果2」在夹具里永远测不出来。
  // 只有用例显式声明 statementCount>1 才按契约回 batch，其它模块的初始态不受影响。
  executeManual: async (_connection, sql) => {
    const parts = DATA.statementCount > 1 ? String(sql || '').split(';').map((item) => item.trim()).filter(Boolean) : []
    if (parts.length < 2) return result
    const batch = parts.map((text) => ({ ...result, sql: text }))
    return { ...batch[batch.length - 1], sql, batch }
  },
  executeText: async () => ({ result: { type: 'string', value: 'PONG' } }),
  catalog: async (_connection, input) => {
    // 明细层（表列表/列/索引）可按声明延迟，用来稳定复现「读取中」加载态；连接级目录（schemas）不延迟，避免拖慢全批。
    const kind = input && input.kind
    if (kind !== 'schemas' && DATA.catalogDelay) {
      await new Promise((done) => setTimeout(done, DATA.catalogDelay))
    }
    return catalogFor(input)
  },
  browse: async () => ({ ...result, generatedSql: 'SELECT 1' }),
  // Redis 工作区（搜索树）的对象通道：只有声明 redisKeys 的模块才会渲染出非空 Key 列表，
  // 其它模块不声明则返回空集，不改变它们的初始态。
  explorer: async (_connection, action) => action === 'list'
    ? { nodes: (DATA.redisKeys || []).map((title) => ({ title })), nextCursor: '0' }
    : { nodes: [], nextCursor: '0' },
  redis: async () => ({ type: 'string', value: '' }),
  // 维护能力默认「可开但无列级权限」，只有用例显式声明 result.editable 时才下发逐列可编辑，
  // 否则会把其他模块的「只读结果」场景一起打开，改变它们原本测的初始态。
  maintenance: async (_connection, input) => input && input.kind === 'capability'
    ? (DATA.result.editable
      ? { id: 'cap', source: 'query', schema: input.schema || 'app', table: 'orders',
        canEnable: true, canInsert: false, canUpdate: true, canDelete: false,
        primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [], insertColumns: [], updateColumns: [],
        columns: (input.resultColumns || DATA.result.columns).map((name) => ({ resultColumn: name, sourceColumn: name, editable: true })) }
      : { id: 'cap', source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true, primaryKeys: ['id'], resultPrimaryKeys: ['id'], columns: [] })
    : { enabled: !!(input && input.enabled) },
  templates: async (action, input) => {
    // F6「加载失败后重试恢复」：只失败一次，第二次调用正常返回。
    if (templateFailures > 0) {
      templateFailures -= 1
      throw new Error('模板加载失败（夹具注入，仅一次）')
    }
    if (action === 'template-search' || action === 'knowledge-search') return { items: DATA.queryItems }
    if (DATA.boundQueries && action === 'knowledge-template-get') {
      const row = DATA.queryItems.find(item => item.id === input.id)
      if (!row || row.archived) throw new Error('模板不属于此连接。')
      if (!input.latest) return row
      return DATA.queryItems.find(item => (item.lineageId || item.id) === (row.lineageId || row.id))
    }
    if (DATA.boundQueries && action === 'knowledge-template-publish') {
      if (input.publishAction === 'create') {
        const created = { id: crypto.randomUUID(), title: input.title, version: 1, originalSql: input.sql }
        DATA.queryItems.unshift(created)
        return created
      }
      const row = DATA.queryItems.find(item => item.id === input.targetId)
      if (!row) throw new Error('找不到保存目标')
      const lineageId = row.lineageId || row.id
      if (row.version !== input.expectedVersion || DATA.queryItems.some(item => item.lineageId === lineageId && item.version > row.version)) throw new Error('版本已更新')
      const next = { ...row, lineageId, id: crypto.randomUUID(), originalSql: input.sql, version: row.version + 1 }
      DATA.queryItems.unshift(next)
      return next
    }
    if (action === 'template-get') return DATA.queryItems[0] || null
    if (action === 'template-tidy-get' || action === 'knowledge-tidy-get') return { tidy: null }
    return { items: [] }
  },
  /**
   * 执行总线。**execution-wait 必须是长轮询语义**：真实宿主会阻塞到 revision 变化才回；
   * useExecutionItems 是「while 未中断 → await execution-wait」的循环，
   * 若夹具立即 resolve，该循环退化成零延迟微任务死循环，主线程被饿死（页面假死、evaluate 超时）。
   * 这里按「挂住 2s 再回同一 revision」实现：既不复位成忙等，也不会让等待方永久挂死。
   */
  executions: (action, input, signal) => {
    if (action !== 'execution-wait') return Promise.resolve({ items: [], events: [] })
    const revision = (input && input.revision) || 0
    return new Promise((resolve) => {
      const finish = () => { clearTimeout(timer); resolve({ revision, items: [], events: [] }) }
      const timer = setTimeout(finish, 2000)
      if (signal && typeof signal.addEventListener === 'function') {
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      }
    })
  },
}

/**
 * 走真实入口新建一个空查询页签：点页签条左侧的「＋」。
 * 新 shell 的页签是受控 prop，运行期往连接上追加 queryTabs 不会进页签条，
 * 所以空态/切页签这类场景只能通过产品自身的入口制造。
 *
 * 入口只剩一个动作，点下去直接建页签；仍保留菜单兜底（源侧动作多于一个时会弹菜单）。
 */
const openNewQuery = () => new Promise((resolve) => {
  const trigger = [...document.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === '新建任务')
  if (!trigger) { resolve(false); return }
  const count = () => document.querySelectorAll('.db-query-tabs [role=tab]').length
  const before = count()
  trigger.click()
  let tries = 0
  const timer = setInterval(() => {
    const item = [...document.querySelectorAll('[role=menuitem]')].find((node) => (node.textContent || '').trim() === '新建查询')
    if (item) { clearInterval(timer); item.click(); setTimeout(() => resolve(true), 120); return }
    if (count() > before) { clearInterval(timer); resolve(true); return }
    if (++tries > 40) { clearInterval(timer); resolve(false) }
  }, 25)
})

/**
 * 宿主壳只在宽视口存在：真机 1024 下工作台左侧另有 281px 外壳，夹具必须还原这段 inset，
 * 否则结果框会比真机宽 281px，宽预算类断言永远走「预算够」分支。
 * 窄视口（575 等）没有这段壳，inset 归零，否则会把窄栏场景也一起压窄。
 */
function useWorkbenchInset() {
  const target = DATA.workbenchInsetLeft || 0
  const [inset, setInset] = React.useState(() => (window.innerWidth >= 1024 ? target : 0))
  React.useEffect(() => {
    const sync = () => setInset(window.innerWidth >= 1024 ? target : 0)
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [target])
  return inset
}

function Host() {
  const theme = useWorkbenchTheme()
  const inset = useWorkbenchInset()
  const [rows, setRows] = React.useState(DATA.connections)
  const [folders, setFolders] = React.useState(DATA.folders)
  const [activeId, setActiveId] = React.useState(DATA.connections[0].id)
  const [adding, setAdding] = React.useState(false)
  const [emptyTab, setEmptyTab] = React.useState(false)
  // calls 必须跨渲染保持同一引用：window.__fixture 每次渲染都会被重建，若 calls 跟着重建，
  // 读计数类断言（如 A26「双击后隔 300ms 取数」）会被「选中某行导致工作区重渲染」清零，
  // 误读成回调没触发。用 ref 持有后，计数只由用例显式 reset 归零。
  const callsRef = React.useRef(null)
  if (!callsRef.current) callsRef.current = { connect: 0, pick: 0 }
  // 场景 B（无结果集空态）：派生出一份多一个空 SQL 页签并激活它的连接列表，reset 即恢复。
  const view = React.useMemo(() => {
    if (!emptyTab) return rows
    return rows.map((row) => row.id === activeId
      ? { ...row, workbench: { ...(row.workbench || {}), queryTabs: [...((row.workbench || {}).queryTabs || []), { id: 'q-empty', name: '查询 2', sql: '' }], activeTabId: 'q-empty' } }
      : row)
  }, [rows, emptyTab, activeId])
  const active = view.find((row) => row.id === activeId) || view[0]
  const patch = (id, value) => setRows((list) => list.map((row) => row.id === id ? { ...row, workbench: { ...(row.workbench || {}), ...value } } : row))

  // 新 WorkbenchShell 的查询页签是受控 prop：连接上的 workbench.queryTabs 不再自动播种，
  // 不显式传入 tabs 时右侧工作区整块不渲染（夹具初版因此所有 UI 断言空转）。
  // 页签 id 加连接前缀：多连接夹具里每个连接都可能有自己的 q1。
  const persistedTabs = React.useMemo(() => DATA.connections.flatMap((row) => {
    const tabs = (row.workbench && row.workbench.queryTabs) || []
    return tabs.map((tab) => ({
      id: row.id + ':' + tab.id, name: tab.name, sql: tab.sql, binding: tab.binding,
      target: { connectionId: row.id, schema: (row.workbench && row.workbench.schema) || 'app' },
    }))
  }), [])
  const persistedActiveTabId = React.useMemo(() => {
    const row = DATA.connections.find((item) => item.workbench && item.workbench.queryTabs && item.workbench.queryTabs.length) || DATA.connections[0]
    if (!row || !row.workbench || !row.workbench.queryTabs) return undefined
    const tab = row.workbench.queryTabs.find((item) => item.id === row.workbench.activeTabId) || row.workbench.queryTabs[0]
    return tab ? row.id + ':' + tab.id : undefined
  }, [])

  // 场景 A：夹具负责执行初始 SQL 并停在指定结果页签（断言不在首屏时自己点运行）。
  React.useEffect(() => {
    // 量具同步点：autoRun（含 activateResult 的延迟点击）全部落地后才置 done。
    window.__fixtureAutoRun = DATA.autoRun ? 'running' : 'done'
    if (!DATA.autoRun) return
    // 点击后等两帧再报完成：让 React 提交这次激活，断言不会读到上一帧。
    const finish = () => requestAnimationFrame(() => requestAnimationFrame(() => { window.__fixtureAutoRun = 'done' }))
    let tries = 0
    let activate = null
    const runTimer = setInterval(() => {
      const button = [...document.querySelectorAll('.db-sql-toolbar button')].find((node) => (node.textContent || '').trim() === '运行')
      if (button) {
        button.click()
        clearInterval(runTimer)
        let attempts = 0
        activate = setInterval(() => {
          const tabs = [...document.querySelectorAll('.db-query-result-tabs [role=tab]')]
          const target = tabs.find((node) => (node.textContent || '').trim() === (DATA.activateResult || '结果2'))
          if (target) { target.click(); clearInterval(activate); finish() } else if (++attempts > 60) { clearInterval(activate); finish() }
        }, 100)
      } else if (++tries > 60) { clearInterval(runTimer); finish() }
    }, 100)
    return () => { clearInterval(runTimer); if (activate) clearInterval(activate) }
  }, [])

  // 窄视口（<640）左栏是抽屉且默认关闭。默认替用例打开，因为多数断言要量左树；
  // 但抽屉是**覆盖层**，会挡住右侧工具栏的点击，所以测 SQL 工具条的模块要显式
  // 声明 drawerNarrow:'closed'，否则每次 click 都会被抽屉拦截到 30s 超时。
  React.useEffect(() => {
    if (${JSON.stringify(data.drawerNarrow ?? 'open')} === 'closed') return undefined
    const openIfNarrow = () => {
      if (window.innerWidth >= 640) return
      let tries = 0
      let clicked = false
      const tick = setInterval(() => {
        const trigger = document.querySelector('.db-connection-trigger')
        if (!trigger) { if (++tries > 40) clearInterval(tick); return }
        if (trigger.getAttribute('aria-expanded') === 'true' || clicked) {
          if (trigger.getAttribute('aria-expanded') === 'true' || ++tries > 40) clearInterval(tick)
          return
        }
        clicked = true
        trigger.click()
      }, 50)
    }
    openIfNarrow()
    window.addEventListener('resize', openIfNarrow)
    return () => window.removeEventListener('resize', openIfNarrow)
  }, [])

  window.__fixture = {
    data: DATA,
    bridge,
    // 调用计数：双击连接等「有没有触发回调」类断言只认计数，不认视觉变化（视觉可能被别的原因改变）。
    calls: callsRef.current,
    setTheme: (mode) => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
    // 空态：走真实入口新开一个空查询页签并激活（旧写法改 state 追加 q-empty，新 shell 已不再读取）。
    emptyState: () => openNewQuery(),
    reset: () => setEmptyTab(false),
    // 模拟连接列表刷新（新的 connections/folders 引用），用于验证一次性定位不会在刷新后重放。
    removeConnection: id => setRows(list => list.filter(row => row.id !== id)),
    refreshConnections: () => { setRows(list => [...list]); setFolders(list => [...list]) },
    // F6 用：武装「下一次 template-search 失败」，注入点在页面内，避免夹具重启。
    failTemplatesOnce: () => { templateFailures = 1 },
    /**
     * I3 用：制造真实的页签往返（切到另一个页签再切回原页签）。
     * 只点真实页签按钮，不伪造事件——断言要证明「切走再切回后补全仍可用」，
     * 场景本身也必须是真实交互路径，否则等于自己给自己搭假场景。
     *
     * 注意：新 shell 的页签来自受控 tabs prop，运行期往连接上追加 queryTabs 不会出现在页签条；
     * 只有一个页签时先走真实入口「＋」补一个，再做切走/切回。
     */
    switchTab: async () => {
      if (document.querySelectorAll('.db-query-tabs [role=tab]').length < 2) {
        if (!(await openNewQuery())) return false
        await new Promise((done) => setTimeout(done, 250))
      }
      return new Promise((resolve) => {
      const tabs = () => [...document.querySelectorAll('.db-query-tabs [role=tab]')]
      const activeText = () => (tabs().find(node => node.getAttribute('aria-selected') === 'true')?.textContent || '').trim()
      const origin = activeText()
      const away = tabs().find(node => (node.textContent || '').trim() !== origin)
      if (!origin || !away) { resolve(false); return }
      const awayText = (away.textContent || '').trim()
      away.click()
      let triesAway = 0
      const waitAway = setInterval(() => {
        // 必须观察到「真的切走了」，否则 resolve(false)，不能靠「点过就算成功」。
        if (activeText() !== awayText) {
          if (++triesAway > 60) { clearInterval(waitAway); resolve(false) }
          return
        }
        clearInterval(waitAway)
        tabs().find(node => (node.textContent || '').trim() === origin)?.click()
        let triesBack = 0
        const waitBack = setInterval(() => {
          if (activeText() === origin) { clearInterval(waitBack); resolve(true); return }
          if (++triesBack > 60) { clearInterval(waitBack); resolve(false) }
        }, 50)
      }, 50)
      })
    },
  }

  return <div className={'db-workbench' + (theme.dark ? ' db-dark' : '')} {...theme.attributes} style={{ ...theme.style, marginLeft: inset, width: inset ? 'calc(100% - ' + inset + 'px)' : '100%', height: '100%' }} data-instance="main">
    <WorkbenchShell bridge={bridge} connection={active} connections={view} folders={folders} tabs={persistedTabs} activeTabId={persistedActiveTabId}
      onPick={(id) => { window.__fixture.calls.pick += 1; setActiveId(id) }} onAdd={() => setAdding(true)} onEdit={() => setAdding(true)} onCopy={() => {}}
      onConnect={() => { window.__fixture.calls.connect += 1 }} onDisconnect={() => {}} onDelete={() => {}} onUnavailable={() => {}}
      onVisibleSchemas={async () => {}} onWorkbench={patch}
      onArrange={(nextConnections, nextFolders) => { setRows(nextConnections); setFolders(nextFolders) }} />
    {adding && <ConnectionForm bridge={bridge} onClose={() => setAdding(false)} onConnected={() => setAdding(false)} />}
  </div>
}

createRoot(document.getElementById('app')).render(<Host />)
`
}

/** 夹具连接：一次写全必需字段，避免每个模块各拼一份（health/generation/workbench 缺一就会被外壳判离线）。 */
export function fixtureConnection({ id, name, dialect = 'mysql', database = 'app', folderId, live = true, sql = 'SELECT 1', queryTabs } = {}) {
  const base = { id, generation: 'g1', name, dialect, environment: 'sit', database, live, health: 'ready' }
  if (folderId) base.folderId = folderId
  if (dialect !== 'mysql') return base
  return {
    ...base,
    databases: ['app'],
    workbench: { schema: database, queryTabs: queryTabs ?? [{ id: 'q1', name: '查询 1', sql }], activeTabId: 'q1' },
  }
}

/** 表既支持 { app: ['orders', …] } 映射（m04 断言按库取数），也支持扁平数组。 */
function flattenTables(tables) {
  if (Array.isArray(tables)) return tables.map((item) => (typeof item === 'string' ? { name: item } : item))
  return Object.entries(tables ?? {}).flatMap(([schema, list]) => (list ?? []).map((item) => (typeof item === 'string' ? { schema, name: item } : { schema, ...item })))
}

function normalizeFixtureData(data = {}) {
  const rows = data.result ?? data.rows
  const result = Array.isArray(rows)
    ? { columns: ['id', 'name'], rows }
    : rows && rows.columns
      ? rows
      : { columns: ['id', 'name'], rows: Array.from({ length: Number(rows ?? 1) }, (_, index) => [String(index + 1), `记录 ${index + 1}`]) }
  const queryItems = (data.queries ?? []).map((item, index) => typeof item === 'string'
    ? { id: `query-${index + 1}`, title: item, sql: 'SELECT 1', version: 'v1' }
    : { id: `query-${index + 1}`, version: 'v1', ...item })
  return {
    folders: [],
    connections: [],
    schemas: ['app'],
    columns: [{ name: 'id', type: 'bigint', key: 'PRI', comment: '' }],
    ...data,
    tableList: flattenTables(data.tables),
    queryItems,
    result,
  }
}

/**
 * 起一个真实工作台夹具宿主，返回 { url, cleanup, setTheme }。
 * @param {object} data { connections, folders?, schemas?, tables?, queries?, columns?, result? }
 */
export async function createWorkbenchFixture(data) {
  const [{ build }, { startFixtureServer }, fs, os, path] = await Promise.all([
    import('esbuild'),
    import('./fixture-server.mjs'),
    import('node:fs/promises'),
    import('node:os'),
    import('node:path'),
  ])
  const root = path.resolve(import.meta.dirname, '..', '..')
  const outdir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-verify-fixture-'))
  await build({
    stdin: { resolveDir: root, sourcefile: 'verify-fixture.tsx', loader: 'tsx', contents: fixtureSource(normalizeFixtureData(data)) },
    bundle: true,
    format: 'esm',
    outdir,
    entryNames: 'fixture',
    assetNames: 'fixture',
    logLevel: 'silent',
  })
  await fs.writeFile(path.join(outdir, 'index.html'), FIXTURE_HTML)
  const server = await startFixtureServer(outdir)
  const { port } = server.address()
  let attached = null
  return {
    // 原样带回夹具声明（m04 等断言要读 fixture.tables / fixture.queries），并补上宿主能力。
    ...data,
    url: `http://127.0.0.1:${port}/`,
    ready: data.ready,
    attach(page) {
      attached = page
    },
    page() {
      return attached
    },
    async setTheme(page, theme) {
      await page.evaluate((mode) => {
        window.__themeSample = { value: '', stable: 0 }
        window.__fixture.setTheme(mode)
      }, theme === 'dark' ? 'dark' : 'light')
      // 主题切换带 CSS 过渡（--db-transition 140ms），固定 sleep 会采样到中间色 → 颜色断言假红。
      // 判据：宿主底色连续两次采样一致，且页面上没有仍在跑的颜色过渡（CSSTransition）。
      await page.waitForFunction(() => {
        const host = document.querySelector('[data-db-theme-mode]') || document.querySelector('.db-workbench')
        if (!host) return false
        const value = getComputedStyle(host).backgroundColor
        const state = window.__themeSample || (window.__themeSample = { value: '', stable: 0 })
        if (state.value === value) state.stable += 1
        else { state.value = value; state.stable = 0 }
        const running = (document.getAnimations ? document.getAnimations() : [])
          .filter((item) => item.constructor && item.constructor.name === 'CSSTransition' && item.playState === 'running')
        return state.stable >= 2 && running.length === 0
      }, undefined, { polling: 50, timeout: 4000 }).catch(() => {})
    },
    /** 场景 B：新开一个空 SQL 页签并激活（无结果集），afterEach 自动切回场景 A。 */
    async emptyState() {
      if (!attached) throw new Error('夹具尚未 attach 页面，emptyState 不可用')
      await attached.evaluate(() => window.__fixture.emptyState())
      await attached.waitForTimeout(300)
      return true
    },
    /** F6：武装下一次 template-search 失败（作用在页面内，不清空已渲染结果）。 */
    async failTemplatesOnce() {
      if (!attached) throw new Error('夹具尚未 attach 页面，failTemplatesOnce 不可用')
      await attached.evaluate(() => window.__fixture.failTemplatesOnce())
      return true
    },
    /** I3：真实页签往返（查询 1 → 查询 2 → 查询 1），返回是否切换成功。 */
    async switchTab() {
      if (!attached) throw new Error('夹具尚未 attach 页面，switchTab 不可用')
      const ok = await attached.evaluate(() => window.__fixture.switchTab())
      await attached.waitForTimeout(200)
      return ok === true
    },
    // 框架兜底的场景清理：每条断言结束都调，回到场景 A（丢掉临时空态页签）。
    async afterEach() {
      if (attached) await attached.evaluate(() => window.__fixture?.reset?.())
    },
    /**
     * 整页复位：每条断言开始前都是**同一份初始 DOM**。
     * 「忘了切回」这类假绿比写错断言更难查，所以不靠用例自觉——折叠状态、临时空态、
     * 已删除的结果集，一律由复位清掉。复位后重挂 attach（autoRun 等页面内钩子会自动重跑）。
     */
    async reset() {
      if (!attached) return
      await attached.goto(this.url, { waitUntil: 'load' })
      await attached.waitForSelector(this.ready ?? '[data-instance=main]', { timeout: 20000 })
      // attach 在模块里可以是 async（重载后要补做场景准备）：不 await 会让它的 rejection 变成未捕获异常。
      await this.attach(attached)
    },
    async cleanup() {
      await new Promise((done) => server.close(done))
      await fs.rm(outdir, { recursive: true, force: true })
    },
  }
}
