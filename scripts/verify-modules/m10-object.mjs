/**
 * m10 对象页验收（表列表 / 表结构 / 字段页签 / 右侧详情抽屉）
 *
 * 夹具：`createWorkbenchFixture`（scripts/lib/acceptance-shared.mjs）挂真实 `WorkbenchShell`，
 * 只 mock 宿主 bridge。mock 的 catalog 不含「按表返回不同列/索引」的能力，也没有 oracle 连接，
 * 因此本模块用 `page.addInitScript` 在 `window.__fixture` 赋值瞬间包一层 catalog：
 *   - kind=tables  → 返回带 updatedAt / dataBytes / estimatedRows / autoIncrement 的完整记录
 *     （shared 的 catalogFor 只保留 name/kind/comment，日期列会退化成「—」，L3 就测不到裁切）
 *   - kind=table|columns|indexes → 按 connection+schema+table 返回各自的列与索引（F2 需要两表不同）
 * 注入点必须在首屏 catalog 调用之前生效，所以 fixture.build 里包了一层 attach：
 * 首次 attach 时 addInitScript + reload 一次（WeakSet 守卫保证 reset 触发的再次 attach 不重复 reload）。
 *
 * 刻度出处（设计稿，不从现 CSS 倒推）：
 *   密排网格档 表头 27 / 表行 23——ui-redesign-main-v2.html L26 `--h-rhead:27px`、L27 `--row-grid:23px`；
 *     spec-v2 L235 限定作用域 `.db-grid.db-data-grid`（仅结果区），对象列表不属此档。
 *   常规表档 表头 24 / 表行 28——仅见 spec-v2 L236；同文件 L243 自标该档属 DESIGN-GAP（navicat 未逐像素取样、推断值）。
 *     navicat 实测数据表表头 26 > 表行 23，不支持 L236「表头比表行矮（24 < 28）」这条自检特征，故该特征不作判据；
 *     对象页是否要独立常规档仍未裁决（挂 D22/D52），24/28 只报实际值、不进绿红（L1=D52，L2=D61）。
 * 抽屉取值出处：design/object-drawer.html
 *   宽 250 L117、标签列 56 / gap 10 L126、行高 26 L126-128、注释块 ≤79 L131-133
 *
 * 判红归属约定：拿不到节点/前置不满足一律 FAIL 或 NOT-QUANTIFIABLE 并写明原因，
 * 不放宽判据求绿（例如 1280 下右栏是常驻面板，就不把「抽屉已开」当成 F1 通过）。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const TABLE_A = 't_order_detail_snapshot_202401'
const TABLE_B = 't_order_statement_202401'
const ORACLE_TABLE = 'T_ORDER'
const LONG_COMMENT = '订单明细快照表：按订单主键与用户维度冗余的宽表，供实时对账与风控回溯使用；'
  + '每日 02:00 全量重建，保留 90 天滚动窗口，历史分区由调度器自动归档到冷存储，'
  + '写入链路为 binlog 同步，异常时降级为 T+1 批量补数。'

// 常规表档 24/28 是 spec-v2 L236 的推断值、L243 自标 DESIGN-GAP：只报实际值，绝不当硬判据。
// 该口径由 L1（D52）与 L2（D61）各自在 designGaps 里带全理由，不再维护一份无人读的刻度常量。
const DRAWER = { width: 250, label: 56, gap: 10, blockMaxHeight: 79 }

const COLUMNS_A = [
  { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment', comment: '主键' },
  { name: 'order_id', type: 'varchar(64)', nullable: 'NO', key: 'MUL', extra: '', comment: '订单号' },
  { name: 'user_id', type: 'bigint', nullable: 'NO', key: 'MUL', extra: '', comment: '用户 ID' },
  { name: 'amount', type: 'decimal(18,2)', nullable: 'YES', key: '', extra: '', comment: '金额' },
  { name: 'status', type: 'tinyint', nullable: 'NO', key: '', extra: '', comment: '状态' },
  { name: 'remark', type: 'varchar(255)', nullable: 'YES', key: '', extra: '', comment: '备注' },
  { name: 'created_at', type: 'datetime', nullable: 'NO', key: '', extra: '', comment: '创建时间' },
]
const COLUMNS_B = [
  { name: 'id', type: 'bigint', nullable: 'NO', key: 'PRI', extra: 'auto_increment', comment: '主键' },
  { name: 'statement_no', type: 'varchar(64)', nullable: 'NO', key: '', extra: '', comment: '对账单号' },
  { name: 'channel', type: 'varchar(32)', nullable: 'YES', key: '', extra: '', comment: '渠道' },
  { name: 'total_amount', type: 'decimal(18,2)', nullable: 'YES', key: '', extra: '', comment: '总额' },
  { name: 'settled_at', type: 'datetime', nullable: 'YES', key: '', extra: '', comment: '结算时间' },
]
const INDEXES_A = [
  { name: 'PRIMARY', type: 'BTREE', unique: true, columns: ['id'] },
  { name: 'idx_order_user', type: 'BTREE', unique: false, columns: ['order_id', 'user_id'] },
]

const RECORD_A = {
  schema: 'app', name: TABLE_A, kind: 'TABLE', comment: LONG_COMMENT,
  autoIncrement: 48123901, updatedAt: '2026-11-07T16:09:10', dataBytes: 13000000, estimatedRows: 1280000,
}
const RECORD_B = {
  schema: 'app', name: TABLE_B, kind: 'TABLE', comment: '对账单主表',
  autoIncrement: 90211, updatedAt: '2026-11-06T08:12:00', dataBytes: 2400000, estimatedRows: 320000,
}
const RECORD_ORACLE = {
  schema: 'APP', name: ORACLE_TABLE, kind: 'TABLE', comment: 'Oracle 订单主表',
  updatedAt: '2026-11-05T11:00:00', dataBytes: 8100000, estimatedRows: 96000,
}
// 引擎列刻意缺省：抽屉「引擎」走 statText(undefined) → 「—」，C3 需要一个真实的未知值。
const ORACLE_COLUMNS = [
  { name: 'ID', type: 'NUMBER(19)', nullable: 'N', key: 'PRI', extra: '', comment: '主键' },
  { name: 'ORDER_NO', type: 'VARCHAR2(64)', nullable: 'N', key: '', extra: '', comment: '订单号' },
  { name: 'PAYLOAD', type: 'CLOB', nullable: 'Y', key: '', extra: '', comment: '报文' },
]

/** 浏览器内执行：把 __fixture.bridge.catalog 替换成按表返回的版本。纯数据驱动，不回调 Node。 */
const INSTALL_FIXTURE_BRIDGE = (spec) => {
  const norm = (value) => String(value == null ? '' : value).toLowerCase()
  const patch = (bridge) => {
    if (!bridge || bridge.__m10Patched) return
    bridge.__m10Patched = true
    const original = bridge.catalog.bind(bridge)
    bridge.catalog = async (connection, input) => {
      const kind = input && input.kind
      const conn = spec.connections[connection && connection.id]
      if (!conn) return original(connection, input)
      const base = { collectedAt: spec.collectedAt, source: 'm10 fixture' }
      if (kind === 'schemas') return { ...base, items: conn.schemas.map((name) => ({ name })), more: false }
      if (kind === 'tables') return { ...base, items: conn.tables, more: false }
      const detail = spec.details[`${conn.key}|${norm(input && input.schema)}|${norm(input && input.table)}`]
      if (!detail) return original(connection, input)
      return {
        ...base,
        columns: detail.columns,
        indexes: { status: 'actual', values: detail.indexes || [] },
        constraints: { status: 'actual', values: detail.constraints || [] },
        definition: { status: 'actual', values: [] },
      }
    }
  }
  let real
  Object.defineProperty(window, '__fixture', {
    configurable: true,
    get: () => real,
    // Host 每次渲染都会重写 __fixture，但 bridge 是模块级常量：__m10Patched 保证只包一次。
    set: (value) => { real = value; patch(value && value.bridge) },
  })
}

const PATCH_SPEC = {
  collectedAt: '2026-11-15 10:00:00',
  connections: {
    'c-mysql': { key: 'mysql', schemas: ['app'], tables: [RECORD_A, RECORD_B] },
    'c-oracle': { key: 'oracle', schemas: ['APP'], tables: [RECORD_ORACLE] },
  },
  details: {
    // key 必须全小写：浏览器侧用 norm() 归一化 schema/table 后查表（Oracle 表名是大小写混排）。
    [`mysql|app|${TABLE_A.toLowerCase()}`]: { columns: COLUMNS_A, indexes: INDEXES_A },
    [`mysql|app|${TABLE_B.toLowerCase()}`]: { columns: COLUMNS_B, indexes: [] },
    [`oracle|app|${ORACLE_TABLE.toLowerCase()}`]: { columns: ORACLE_COLUMNS, indexes: [] },
  },
}

/** 颜色取真实像素（color()/color-mix()/oklch() 经 canvas 归一化后再比较）。 */
const RESOLVE_COLOR = `(input) => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = '#000'
  ctx.fillStyle = input
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (a / 255).toFixed(3) + ')'
}`

/** 取 token 解析值与元素实际色，两侧都过同一套 canvas 归一化，避免 rgb()/rgba() 串格式误判。 */
const READ_COLOR = `(selector, token) => {
  const resolve = ${RESOLVE_COLOR}
  const host = document.querySelector('.db-workbench') || document.documentElement
  const node = document.querySelector(selector)
  if (!node) return null
  return {
    actual: resolve(getComputedStyle(node).color),
    expect: resolve(getComputedStyle(host).getPropertyValue(token).trim()),
  }
}`

const ok = (pass, actual, expected, extra = {}) => ({ pass, actual, expected, ...extra })

/* ---------------- 页面准备（每条断言都从整页复位后的干净页面起跑） ---------------- */

/**
 * fixtureConnection 默认 activeTabId='q1'，首屏落在 SQL 页签，对象首页是隐藏的。
 * 所有对象页断言都得先把外层唯一的「对象」页签点亮，否则 .db-object-list 存在但不可见，
 * waitForSelector 默认等 visible 会直接超时（不是页面没渲染）。
 */
async function activateHome(page) {
  // 外层页签条（aria-label="查询页签"）里唯一的「对象」页签；不受详情抽屉里的「对象」页签干扰。
  const tab = page.locator('.db-query-tabs[aria-label="查询页签"] [role="tab"]', { hasText: '对象' }).first()
  if (await tab.count()) await tab.click()
  else await page.locator('.db-query-tab[data-tab-kind="objects"]', { hasText: '对象' }).first().click()
  // 不能用 waitForSelector：切过连接后 DOM 里会同时留下上一个连接的隐藏列表，
  // waitForSelector 只认「第一个匹配元素」，会对着隐藏行空等到超时。
  await page.waitForFunction(
    () => [...document.querySelectorAll('.db-object-list tbody tr')].some(row => row.checkVisibility()),
    null,
    { timeout: 15000 },
  )
}

const waitList = async (page) => { await activateHome(page) }

/** 打开对象页抽屉并切到「对象」段；窄容器下抽屉默认关闭，需要点工具栏「详情」。 */
async function openFacts(page) {
  await waitList(page)
  await page.locator('.db-object-list tbody tr').first().click()
  const detail = page.locator('.db-object-home-detail').first()
  if (await detail.getAttribute('aria-hidden') === 'true') {
    await page.getByRole('button', { name: '打开对象详情' }).click()
    await page.waitForFunction(() => document.querySelector('.db-object-home-detail')?.getAttribute('aria-hidden') !== 'true')
  }
  // 抽屉内的「对象」页签：外层也有一个同名的全局对象页签，必须限定在抽屉页签条里。
  await page.locator('.db-detail-tab', { hasText: '对象' }).first().click()
  await page.waitForSelector('.db-detail-object dl > div')
}

/**
 * 按表名精确定位列表行。
 * 不能用 hasText: 'T_ORDER'：Playwright 的 hasText 是大小写不敏感的子串匹配，
 * Oracle 的 T_ORDER 会把 t_order_detail_snapshot_202401 一起命中，再 .first() 就点到隐藏行上。
 * 这里锚定名称列按钮的完整文本，并只取可见行（切过连接后隐藏列表仍留在 DOM 里）。
 */
const rowByName = (page, table) => page.locator('.db-object-list tbody tr:visible')
  .filter({ has: page.locator('.db-text-button', { hasText: new RegExp(`^${table}$`) }) })

/**
 * 右栏是否处于「抽屉」形态。
 * 直接读 class 会踩时序：首帧 split 宽度还没被 usePanelSize 量出来，is-object-compact 尚未挂上，
 * 会把 575 误判成非抽屉，F1/I1 就整条落成 NOT-QUANTIFIABLE（假性测不了）。
 */
async function isCompact(page) {
  await page.waitForFunction(
    () => (document.querySelector('.db-object-home-split')?.getBoundingClientRect().width ?? 0) > 100,
    null,
    { timeout: 8000 },
  )
  await page.waitForTimeout(120)
  return (await page.locator('.db-object-home.is-object-compact').count()) > 0
}

/** 打开某张表的对象页签（双击列表行），返回该页签的定位器。 */
async function openObjectTab(page, table) {
  await waitList(page)
  await rowByName(page, table).first().dblclick()
  const tab = page.locator('.db-object-tab:visible', { hasText: table }).first()
  await tab.waitFor({ state: 'visible', timeout: 10000 })
  return tab
}

/** 切到某个子页签并等表格落定。 */
async function openSub(tab, label) {
  await tab.locator('.db-object-subnav .db-result-tabs button', { hasText: label }).first().click()
  await tab.locator('.db-meta-pane .db-grid tbody tr').first().waitFor({ state: 'visible' })
}

/** 左树切连接（窄视口左树在覆盖层抽屉里，必须先把抽屉打开再点，点完再收起）。 */
async function switchConnection(page, name) {
  const trigger = page.locator('.db-connection-trigger').first()
  const narrow = await trigger.count() > 0
  // 不能靠 row.isVisible() 判断：抽屉里的行在 translateX 之外仍算 visible，
  // 但 Playwright 点不到（被裁剪），会一直等到超时。
  if (narrow && await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  await page.locator('.db-tree-row', { hasText: name }).first().click()
  await page.waitForTimeout(150)
  if (narrow && await trigger.getAttribute('aria-expanded') === 'true') {
    // 抽屉打开后触发器被覆盖层压住，点它必然等不到「可接收事件」，用 Esc 收起。
    await page.keyboard.press('Escape')
    await page.waitForFunction(
      () => document.querySelector('.db-connection-trigger')?.getAttribute('aria-expanded') !== 'true',
      null,
      { timeout: 5000 },
    ).catch(() => {})
  }
  // 切连接只换 shell 的当前连接，不会自动回到「表」首页（上一个连接的当前页签仍占位），
  // 必须显式点亮首页再等列表，否则会对着隐藏的 .db-object-list 空等超时。
  await activateHome(page)
}

export const checks = [
  // ---------- layout 6 ----------
  {
    // 常规表档 24 是推断值（spec-v2 L243 DESIGN-GAP）：本 check 只报实际值，走 DESIGN-GAP 桶，不判绿红。
    // 装置契约（_runner.mjs）：缺口只能走 run() 返回的 designGaps 数组（L516）+ 显式 status 前缀 DESIGN-GAP（L45）；
    // check 级 designGap 会被判 GAP-FIELD-LOST（L511-514），而 pass:null 会被 L46 当成 FAIL，不是「不计」。
    id: 'L1', dim: 'layout', expected: '对象列表表头高度（常规表档推断 24px，DESIGN-GAP-D52：仅报值）',
    async run({ page }) {
      await waitList(page)
      const h = await page.evaluate(() => document.querySelector('.db-object-list thead th').getBoundingClientRect().height)
      return {
        status: 'DESIGN-GAP-D52',
        actual: h,
        expected: 24,
        designGaps: [`DESIGN-GAP-D52 对象列表刻度套错档：常规表档推断 24/28 属 DESIGN-GAP（spec-v2 L243），实测表头 ${h}px 仅记值，不判绿红`],
      }
    },
  },
  {
    // 判据回正（2026-11-15）：先前按 spec-v2 L236 的「表头比表行矮」判硬关系，依据不足，撤。
    // ① 27/23 有 token 出处（main-v2 L26 --h-rhead:27 / L27 --row-grid:23）；
    // ② 28/24 只见 spec-v2 L236，而同一份稿 L243 自标 DESIGN-GAP，写明 navicat 未逐像素取样、属推断；
    // ③ navicat 实测数据表表头 26 > 表行 23，不支持「表头比表行矮」这条自检特征；
    // ④ 对象页是否要独立的常规档仍未裁决（挂 D22/D52）。
    // 故与 L1 同口径：走 DESIGN-GAP 桶，实测值照常进报告，不判绿红、不进 gate 阻塞清单。
    // 装置契约同 L1：缺口只能走 run() 返回的 designGaps 数组 + status 前缀 DESIGN-GAP；check 级 designGap 会判 GAP-FIELD-LOST。
    id: 'L2', dim: 'layout', expected: '对象列表表头/表行刻度（常规表档 24/28 属 DESIGN-GAP-D61：仅报值）',
    async run({ page }) {
      await waitList(page)
      const m = await page.evaluate(() => {
        const head = document.querySelector('.db-object-list thead th')
        const row = document.querySelector('.db-object-list tbody tr')
        if (!head || !row) return null
        return { head: head.getBoundingClientRect().height, row: row.getBoundingClientRect().height }
      })
      if (!m) {
        return {
          status: 'DESIGN-GAP-D61', actual: null, expected: '常规表档 24/28（推断值，仅报值）',
          designGaps: ['DESIGN-GAP-D61 对象列表常规表档：对象列表表头或数据行不存在（页面未就绪），本轮取不到刻度读数，仅记缺口'],
        }
      }
      const note = `DESIGN-GAP-D61 对象列表常规表档自检特征不作判据：` +
        `① 实测刻度 ${m.head}/${m.row} 有 token 出处（main-v2 L26 --h-rhead:27 / L27 --row-grid:23）；` +
        `② 28/24 只见 spec-v2 L236，同稿 L243 自标 DESIGN-GAP（navicat 对象列表未逐像素取样、按一致性推断，取样后需回填）；` +
        `③ navicat 实测数据表表头 26 > 表行 23，不支持 L236「表头比表行矮」这条自检特征；` +
        `④ 对象页是否要独立常规档仍未裁决（挂 D22/D52）。实测 head=${m.head}px / row=${m.row}px，仅记值，不判绿红`
      return { status: 'DESIGN-GAP-D61', actual: m, expected: '常规表档 24/28（推断值，仅报值）', designGaps: [note] }
    },
  },
  {
    id: 'L3', dim: 'layout', expected: '修改日期列宽 136px 且本地化日期文本未被裁切',
    // 变异取证：列宽 136→128，宽度读数偏离 136，日期文本同时被裁切 → 必须红。
    mutate: {
      file: 'src/client/object-home.tsx',
      find: "  { id: 'updatedAt', label: '修改日期', width: 136, minWidth: 100 },",
      replace: "  { id: 'updatedAt', label: '修改日期', width: 128, minWidth: 100 },",
      description: '修改日期列宽 136→128，实测 th 宽度 128 且日期裁切 → L3 必须红',
    },
    async run({ page }) {
      await waitList(page)
      const box = await page.evaluate(() => {
        const th = document.querySelector('.db-object-list thead th:nth-child(3)')
        const td = document.querySelector('.db-object-list tbody td:nth-child(3)')
        if (!th || !td) return null
        return { width: th.getBoundingClientRect().width, client: td.clientWidth, scroll: td.scrollWidth, text: td.textContent.trim() }
      })
      if (!box) return { pass: false, actual: null, expected: '对象列表存在', reason: '找不到列表单元格' }
      const noClip = box.scroll <= box.client + 1
      return ok(Math.abs(box.width - 136) <= 1 && noClip, box, { width: 136, noClip: true })
    },
  },
  {
    id: 'L4', dim: 'layout', expected: '抽屉标签列固定 56px（grid 第一轨）',
    // 变异取证：行内把 grid 首轨改成 96px，实测 track 读数 96 ≠ 56 → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: '      <div><dt>名称</dt><dd>{String(selected.name)}</dd></div>',
      replace: "      <div style={{ gridTemplateColumns: '96px 1fr' }}><dt>名称</dt><dd>{String(selected.name)}</dd></div>",
      description: '标签列轨道 56→96（行内覆盖），实测 gridTemplateColumns 首轨 96px → L4 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      const m = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div')
        return row ? { track: getComputedStyle(row).gridTemplateColumns.split(' ')[0], width: row.getBoundingClientRect().width } : null
      })
      if (!m) return { pass: false, actual: null, expected: '对象信息行存在', reason: '未渲染 .db-detail-object dl>div' }
      return ok(Math.abs(parseFloat(m.track) - DRAWER.label) <= 1, m, { track: DRAWER.label })
    },
  },
  {
    id: 'L5', dim: 'layout', expected: '值列左对齐、宽度 = 行宽 - 56 - 10，且不横向溢出',
    // 变异取证：值列改成右对齐，实测 textAlign=right 不在 [left,start] 内 → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: '<dd>{String(selected.name)}</dd>',
      replace: "<dd style={{ textAlign: 'right' }}>{String(selected.name)}</dd>",
      description: '值列行内改为右对齐，实测 dd textAlign=right → L5 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      const m = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div')
        const dd = row && row.querySelector('dd')
        if (!row || !dd) return null
        return {
          align: getComputedStyle(dd).textAlign,
          rowWidth: row.getBoundingClientRect().width,
          ddWidth: dd.getBoundingClientRect().width,
          overflow: dd.scrollWidth > dd.clientWidth + 1,
        }
      })
      if (!m) return { pass: false, actual: null, expected: '对象信息行存在', reason: '未渲染 .db-detail-object dl>div' }
      const expectWidth = m.rowWidth - DRAWER.label - DRAWER.gap
      const pass = ['left', 'start'].includes(m.align) && Math.abs(m.ddWidth - expectWidth) <= 2 && !m.overflow
      return ok(pass, m, { align: 'left', width: expectWidth, overflow: false })
    },
  },
  {
    id: 'L6', dim: 'layout', expected: '长注释整行块高度 ≤79px（3 行 × 20 + dt 18 + 1）',
    // 变异取证：解除注释 dd 的 3 行夹取，长注释整行撑开，行高读数 >79px → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: "<dd title={comment || undefined}>{comment || '—'}</dd>",
      replace: "<dd style={{ WebkitLineClamp: 'unset', overflow: 'visible' }} title={comment || undefined}>{comment || '—'}</dd>",
      description: '注释值取消 3 行夹取，实测 is-block 行高超过 79px → L6 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      const m = await page.evaluate(() => {
        const row = document.querySelector('.db-detail-object dl > div.is-block')
        if (!row) return null
        const dd = row.querySelector('dd')
        const style = dd ? getComputedStyle(dd) : null
        return { height: row.getBoundingClientRect().height, lineHeight: style?.lineHeight, clamp: style?.webkitLineClamp, text: (dd?.textContent || '').length }
      })
      if (!m) return { pass: false, actual: null, expected: '存在 is-block 注释行', reason: '未渲染 is-block 注释行' }
      return ok(m.height <= DRAWER.blockMaxHeight + 1, m, `<=${DRAWER.blockMaxHeight}`)
    },
  },
  // ---------- color 3 ----------
  {
    id: 'C1', dim: 'color', expected: '标签文字色 = --db-muted（真实像素比对）',
    // 变异取证：dt 行内改用正文色 --db-text，像素读数不再等于 --db-muted → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: '<div><dt>名称</dt>',
      replace: "<div><dt style={{ color: 'var(--db-text)' }}>名称</dt>",
      description: '标签 dt 行内改用 --db-text，像素比对 muted 失败 → C1 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      const m = await page.evaluate(`(${READ_COLOR})('.db-detail-object dl dt', '--db-muted')`)
      if (!m) return { pass: false, actual: null, expected: '存在 dt', reason: '未渲染 dt' }
      return ok(m.actual === m.expect, m, m.expect)
    },
  },
  {
    id: 'C2', dim: 'color', expected: '值文字色 = --db-text（真实像素比对）',
    // 变异取证：首个 dd 行内改用 --db-muted，像素读数不再等于 --db-text → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: '<dd>{String(selected.name)}</dd>',
      replace: "<dd style={{ color: 'var(--db-muted)' }}>{String(selected.name)}</dd>",
      description: '值 dd 行内改用 --db-muted，像素比对 text 失败 → C2 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      const m = await page.evaluate(`(${READ_COLOR})('.db-detail-object dl dd', '--db-text')`)
      if (!m) return { pass: false, actual: null, expected: '存在 dd', reason: '未渲染 dd' }
      return ok(m.actual === m.expect, m, m.expect)
    },
  },
  {
    id: 'C3', dim: 'color', expected: '未知值「—」用 --db-muted，与正文色可区分',
    // 变异取证：去掉 .db-stat-null 后 C3 只能落到 dd 继承色 --db-text，与 --db-muted 不再区分 → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: 'return <span className="db-stat-null" title="统计未知">—</span>',
      replace: 'return <span title="统计未知">—</span>',
      description: '未知占位去掉 .db-stat-null，实测落到 --db-text，与正文不可区分 → C3 必须红',
    },
    async run({ page }) {
      await openFacts(page)
      // 「—」由 statText 渲染成 .db-stat-null（style.css L711 才挂 --db-muted），
      // 量 dd 继承色会永远等于 --db-text，等于测错节点，因此取到真正承载文字的占位元素。
      const m = await page.evaluate(`(() => {
        const resolve = ${RESOLVE_COLOR}
        const host = document.querySelector('.db-workbench') || document.documentElement
        const nodes = [...document.querySelectorAll('.db-detail-object dl dd')]
        const unknown = nodes.find(n => n.textContent.trim() === '—')
        if (!unknown) return null
        const target = unknown.querySelector('.db-stat-null') || unknown
        return {
          node: target.className || 'dd',
          actual: resolve(getComputedStyle(target).color),
          expect: resolve(getComputedStyle(host).getPropertyValue('--db-muted').trim()),
          text: resolve(getComputedStyle(host).getPropertyValue('--db-text').trim()),
        }
      })()`)
      if (!m) {
        return {
          status: 'NOT-QUANTIFIABLE',
          actual: '夹具选中的对象七项元信息全部有值，界面不渲染「—」',
          reason: '夹具前置不足：需要在对象段渲染一个未知值才能比较占位色',
        }
      }
      return ok(m.actual === m.expect && m.actual !== m.text, m, { actual: m.expect, differsFromText: true })
    },
  },
  // ---------- function 5 ----------
  {
    id: 'F1', dim: 'function',
    // 设计依据：design/object-drawer.html §04 L424 字段焦点抽屉内容「属性（类型、可空）→ 说明（注释）」；
    // §10 L449-450「不新增可点击元素，不动交互」→ 字段焦点沿用既有左树字段选中，不存在「点对象页签字段表格行」这一新交互。
    designRef: 'design/object-drawer.html L424 / L449',
    expected: '左树选中字段后，右栏字段详情显示 类型=bigint / 可空=否 / 注释=主键（窄栏经「打开对象详情」展开）',
    // 变异取证：可空判定把不可空（NO）也渲染成「是」，nullable 读数由「否」变「是」 → 必须红。
    mutate: {
      file: 'src/client/field-detail-pane.tsx',
      find: "const nullLabel = nullable === true || String(nullable).toUpperCase() === 'YES' ? '是' : nullable === false || String(nullable).toUpperCase() === 'NO' ? '否' : String(nullable ?? '')",
      replace: "const nullLabel = nullable === true || String(nullable).toUpperCase() === 'YES' ? '是' : nullable === false || String(nullable).toUpperCase() === 'NO' ? '是' : String(nullable ?? '')",
      description: '不可空（NO）也渲染成「是」，实测 nullable=是 ≠ 否 → F1 必须红',
    },
    async run({ page }) {
      await waitList(page)
      // 左树在窄栏是覆盖层抽屉：先打开，选完字段再收起（Escape，触发器可能被遮罩压住）。
      const trigger = page.locator('.db-connection-trigger').first()
      const narrow = (await trigger.count()) > 0
      if (narrow && (await trigger.getAttribute('aria-expanded')) !== 'true') {
        await trigger.click()
        await page.waitForFunction(() => document.querySelector('.db-shell')?.classList.contains('is-connection-open'), null, { timeout: 10000 })
      }
      const tree = page.locator('.db-conn-tree:visible').first()
      // 左树层级：库(app) → 表 → 「字段」分组 → 字段叶子。逐层展开；
      // 下层的扭转按钮要等上层目录异步回来后才有，所以这里 waitFor 而不是 count。
      const expand = async (label) => {
        const twist = tree.locator(`.db-tree-twist[aria-label="${label}"]`).first()
        try {
          // 已展开的层没有扭转按钮：短超时探测即可，不要在这里耗掉整条断言的预算。
          await twist.waitFor({ state: 'visible', timeout: 2000 })
        } catch {
          return false
        }
        await twist.click()
        await page.waitForTimeout(150)
        return true
      }
      await expand('展开 mysql-app')
      await expand('展开 app')
      // 表/视图是常驻分类层，表节点在「表」分组下；必须先展开分组才可见。
      await expand('展开表')
      const tableRow = tree.locator('.db-tree-row')
        .filter({ has: page.locator('.db-tree-label', { hasText: new RegExp(`^${TABLE_A}$`) }) })
        .first()
      try {
        // 展开库之后表目录是异步拉取的，必须等节点出现，不能立刻 count。
        await tableRow.waitFor({ state: 'visible', timeout: 15000 })
      } catch (error) {
        // 取不到节点时给出左树快照，避免只留一句 timeout 无法定位是前置还是选择器问题。
        const dump = await page.evaluate(() => {
          const side = document.querySelector('.db-object-sidebar')
          const titles = side ? [...side.querySelectorAll('[title]')].map(node => node.getAttribute('title')).slice(0, 24) : null
          return {
            shell: document.querySelector('.db-shell')?.className ?? null,
            sidebar: side?.className ?? null,
            rows: side?.querySelectorAll('.db-tree-row').length ?? 0,
            leaves: side?.querySelectorAll('.db-tree-leaf').length ?? 0,
            schemas: side?.querySelectorAll('.db-schema-node').length ?? 0,
            expanded: side ? [...side.querySelectorAll('.db-tree-row')].map(node => node.getAttribute('aria-expanded')).slice(0, 12) : null,
            titles,
            labels: side ? [...side.querySelectorAll('.db-tree-label')].slice(0, 20).map(node => node.textContent.trim()) : null,
          }
        })
        return { pass: false, actual: dump, expected: '左树中存在目标表节点', reason: `左树未渲染目标表：${error.message.split('\n')[0]}` }
      }
      await tableRow.click()
      await expand(`展开 ${TABLE_A}`)
      await expand('展开字段')
      // 注意：本项目树的叶子标签只有 `data-title`（table-tree-node.tsx L156 / L184 均为 `data-title={…}`）；
      // `title` 只在真正被裁切时由布局测量补上，而那套测量只挂在表行标签上（L126 ref={labelRef} + L63/L68），叶子没有。
      // 所以这里必须用 [data-title=…]：写成 [title=…] 会 0 命中并空等到超时。
      // 这是今天第三次 title / data-title 混淆（另见 m09 I6、m13 十二条），下一个人改选择器先看这三行。
      const leaf = tree.locator('.db-tree-leaf')
        .filter({ has: page.locator('.db-tree-label[data-title="id"]') })
        .first()
      await leaf.waitFor({ state: 'visible', timeout: 15000 })
      await leaf.click()
      if (narrow) await page.keyboard.press('Escape')
      // 窄栏右栏是抽屉，设计只定义抽屉内容、不定义自动打开，因此这里由用户点「打开对象详情」展开。
      if (await isCompact(page)) {
        const drawer = page.locator('.db-object-home-detail').first()
        if ((await drawer.getAttribute('aria-hidden')) === 'true') {
          await page.getByRole('button', { name: '打开对象详情' }).click()
          await page.waitForFunction(() => document.querySelector('.db-object-home-detail')?.getAttribute('aria-hidden') !== 'true', null, { timeout: 10000 })
        }
      }
      const tab = page.getByRole('tab', { name: '字段', exact: true })
      if (await tab.count()) await tab.click()
      await page.waitForSelector('.db-field-detail-pane dl.db-resource-metadata > div', { timeout: 15000 })
      const actual = await page.evaluate(() => {
        const pane = document.querySelector('.db-field-detail-pane')
        const rows = [...(pane?.querySelectorAll('dl.db-resource-metadata > div') ?? [])].map(node => ({
          label: node.querySelector('dt')?.textContent?.trim() ?? '',
          value: node.querySelector('dd')?.textContent?.trim() ?? '',
        }))
        const pick = label => rows.find(row => row.label === label)?.value ?? null
        return { title: pane?.querySelector('h3')?.textContent?.trim() ?? null, type: pick('类型'), nullable: pick('可空'), comment: pick('注释'), rows: rows.map(row => `${row.label}=${row.value}`) }
      })
      return ok(
        actual.title === 'id' && actual.type === 'bigint' && actual.nullable === '否' && actual.comment === '主键',
        actual,
        { title: 'id', type: 'bigint', nullable: '否', comment: '主键' },
      )
    },
  },
  {
    id: 'F2', dim: 'function', expected: '切换目标表后字段页签展示新表的列，不残留上一张表的列',
    // 变异取证：字段列恒按 TABLE_A 读取，切到 TABLE_B 后仍拿到 A 的列 → 必须红。
    mutate: {
      file: 'src/client/object-workspace.tsx',
      find: '        ? columnsOnly ? await cache.loadColumns(connection, schema, table, {refresh})',
      replace: "        ? columnsOnly ? await cache.loadColumns(connection, schema, 't_order_detail_snapshot_202401', {refresh})",
      description: '字段列恒读 t_order_detail_snapshot_202401，切表后 after 仍是 A 的列 → F2 必须红',
    },
    async run({ page }) {
      const tabA = await openObjectTab(page, TABLE_A)
      await openSub(tabA, '字段')
      const before = await tabA.locator('.db-meta-pane .db-grid tbody tr td:first-child').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      const tabB = await openObjectTab(page, TABLE_B)
      await openSub(tabB, '字段')
      const after = await tabB.locator('.db-meta-pane .db-grid tbody tr td:first-child').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      const expectedB = COLUMNS_B.map(column => column.name)
      const stale = JSON.stringify(before) === JSON.stringify(after)
      return ok(!stale && JSON.stringify(after) === JSON.stringify(expectedB), { before, after, expectedB }, { before: COLUMNS_A.map(c => c.name), after: expectedB })
    },
  },
  {
    id: 'F3', dim: 'function', expected: 'Oracle 表结构探测失败时虚拟列显示未知，不抛错、不阻断列表',
    async run({ page }) {
      await waitList(page)
      let m = null
      try {
        await switchConnection(page, 'oracle-dev')
        const tab = await openObjectTab(page, ORACLE_TABLE)
        await openSub(tab, '字段')
        m = await page.evaluate(() => ({
          error: !!document.querySelector('.db-object-tab .db-resource-error, .db-object-tab [role="alert"]'),
          rows: [...document.querySelectorAll('.db-object-tab .db-meta-pane .db-grid tbody tr')].filter(node => node.checkVisibility()).length,
          virtualHost: document.querySelectorAll('.db-object-tab [data-virtual], .db-object-tab .db-column-virtual').length,
        }))
      } finally {
        // 切连接是本条断言自造的页面状态，必须在本条内还回去，
        // 否则后面按 mysql 夹具写的断言会在错误连接上跑（首轮 F4/F5 就是这么被拖成超时的）。
        await switchConnection(page, 'mysql-app').catch(() => {})
      }
      // 「虚拟列显示未知」在对象页没有展示位：字段表 6 列里没有虚拟列，src/client 全仓也无 virtual 渲染。
      // 可观测的只有「不抛错、不阻断列表」，而这一半在夹具里必然成立（mock 返回的是宿主降级后的列），
      // 单独判绿等于自证，因此这里如实记 NOT-QUANTIFIABLE 并写明观测缺口。
      return {
        status: m && !m.error && m.rows > 0 ? 'NOT-QUANTIFIABLE' : 'FAIL',
        actual: { ...(m || {}), oracleColumns: ORACLE_COLUMNS.length },
        reason: m && !m.error && m.rows > 0
          ? '对象页无虚拟列展示位（字段表固定 6 列），「未知」状态无可观测差异；夹具只能模拟宿主已降级的输出'
          : 'Oracle 连接下对象页字段页签报错或没有列',
      }
    },
  },
  {
    id: 'F4', dim: 'function', expected: '索引页签的列名来自索引字典，多列以逗号拼接且不为空',
    // 变异取证：只拼第一列，多列索引不再出现逗号 → F4 必须红。
    mutate: {
      file: 'src/client/catalog-indexes.ts',
      find: "columns: item.columns.join(', '),",
      replace: "columns: item.columns.slice(0, 1).join(', '),",
      description: '索引列只拼第一列 → F4 必须红',
    },
    async run({ page }) {
      const tab = await openObjectTab(page, TABLE_A)
      await openSub(tab, '索引')
      const rows = await tab.locator('.db-meta-pane .db-grid tbody tr').evaluateAll(nodes => nodes.map(tr => [...tr.children].map(td => td.textContent.trim())))
      const hasColumns = rows.some(cells => cells.length > 3 && cells.some(value => /^[^,\s]+(,\s*[^,\s]+)+$/.test(value)))
      return ok(hasColumns, rows.slice(0, 3), '至少一行多列索引以逗号拼接')
    },
  },
  {
    id: 'F5', dim: 'function', expected: '字段页签点刷新，行数与列名保持不变',
    // 变异取证：刷新按钮改成清空结构，刷新后行数归 0，before ≠ after → 必须红。
    mutate: {
      file: 'src/client/object-workspace.tsx',
      find: "        {id:'refresh',label:'刷新',disabled:metaBusy||!connection.live,onClick:()=>void loadMeta(true, true)},",
      replace: "        {id:'refresh',label:'刷新',disabled:metaBusy||!connection.live,onClick:()=>setDetail(undefined)},",
      description: '刷新按钮改为清空 detail，实测刷新后 tbody 行数 0 → F5 必须红',
    },
    async run({ page }) {
      const tab = await openObjectTab(page, TABLE_A)
      await openSub(tab, '字段')
      const read = () => tab.locator('.db-meta-pane .db-grid tbody tr').evaluateAll(nodes => nodes.map(tr => tr.children[0].textContent.trim()))
      const before = await read()
      await tab.locator('.db-meta-pane').getByRole('button', { name: '刷新', exact: true }).click()
      await page.waitForTimeout(800)
      const after = await read()
      return ok(before.length > 0 && JSON.stringify(before) === JSON.stringify(after), { before, after }, before)
    },
  },
  // ---------- interaction 3 ----------
  {
    id: 'I1', dim: 'interaction', expected: '窄栏打开抽屉后按 Esc 关闭（aria-hidden=true 且宽度归零）',
    // 变异取证：抽屉关闭回调置空，Esc 走 useDialog→close 后不再 setOpen(false) → aria-hidden 不翻 true、宽度不归零。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: '  useDrawerFocus(compact && open, detailRef, triggerRef, () => setOpen(false))',
      replace: '  useDrawerFocus(compact && open, detailRef, triggerRef, () => {})',
      description: '抽屉关闭回调置空，Esc 后 aria-hidden 仍为 false → I1 必须红',
    },
    async run({ page }) {
      await waitList(page)
      const compact = await isCompact(page)
      if (!compact) {
        return { status: 'NOT-QUANTIFIABLE', actual: { compact }, reason: '容器 ≥760 时右栏常驻、没有抽屉开合语义，Esc 不参与' }
      }
      await page.locator('.db-object-list tbody tr').first().click()
      await page.getByRole('button', { name: '打开对象详情' }).click()
      await page.waitForFunction(() => document.querySelector('.db-object-home-detail')?.getAttribute('aria-hidden') !== 'true')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      const m = await page.evaluate(() => {
        const pane = document.querySelector('.db-object-home-detail')
        return pane ? { hidden: pane.getAttribute('aria-hidden'), width: pane.getBoundingClientRect().width } : null
      })
      return ok(!!m && m.hidden === 'true' && Math.round(m.width) === 0, m, { hidden: 'true', width: 0 })
    },
  },
  {
    id: 'I2', dim: 'interaction', expected: '拖动宽度手柄 +60px，抽屉宽度同步 +60px（±1），不越出视口',
    // 变异取证：拖拽位移方向取反，左拖 60px 后宽度变化 -60，delta 不再是 +60 → 必须红。
    mutate: {
      file: 'src/client/object-detail-pane.tsx',
      find: 'origin + (start.clientX - next.clientX)',
      replace: 'origin - (start.clientX - next.clientX)',
      description: '拖拽位移方向取反，实测 delta=-60 ≠ +60 → I2 必须红（1280 档可测，窄栏仍 NOT-QUANTIFIABLE）',
    },
    async run({ page, viewport }) {
      await waitList(page)
      const handle = page.locator('.db-object-home-resizer')
      if (await handle.count() === 0 || !(await handle.first().isVisible())) {
        return {
          status: 'NOT-QUANTIFIABLE',
          actual: { handle: await handle.count() },
          reason: `容器 ${viewport.width}px < 760 时右栏退化为抽屉，style.css L733 直接 display:none 拖拽缝，不存在可拖目标`,
        }
      }
      const before = await page.locator('.db-object-home-detail').first().evaluate(node => node.getBoundingClientRect().width)
      const point = await handle.first().evaluate(node => {
        const rect = node.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      })
      await page.mouse.move(point.x, point.y)
      await page.mouse.down()
      await page.mouse.move(point.x - 60, point.y, { steps: 6 })
      await page.mouse.up()
      const after = await page.locator('.db-object-home-detail').first().evaluate(node => node.getBoundingClientRect().width)
      return ok(Math.abs((after - before) - 60) <= 1, { before, after, delta: after - before }, 60)
    },
  },
  {
    id: 'I3', dim: 'interaction', expected: '字段名按钮可用 Tab 聚焦，聚焦后可见焦点环',
    // 变异取证：字段名按钮加 tabIndex=-1 移出 Tab 序列，循环 40 次也到不了目标 → reached 恒 false。
    mutate: {
      file: 'src/client/object-workspace.tsx',
      find: '\r\n          <td><button className="db-text-button" title={String(column.name)} onContextMenu=',
      replace: '\r\n          <td><button className="db-text-button" tabIndex={-1} title={String(column.name)} onContextMenu=',
      description: '字段名按钮 tabIndex=-1 不可 Tab 聚焦，实测 reached=false → I3 必须红',
    },
    async run({ page }) {
      const tab = await openObjectTab(page, TABLE_A)
      await openSub(tab, '字段')
      const button = tab.locator('.db-meta-pane .db-grid tbody tr').first().locator('.db-text-button')
      // :focus-visible 只对键盘路径生效，programmatic focus() 恒不命中，
      // 所以必须真的用 Tab 走到目标（断言原话就是「可用 Tab 聚焦」）。
      await tab.locator('.db-object-subnav .db-result-tabs button').first().focus()
      let reached = false
      for (let index = 0; index < 40 && !reached; index += 1) {
        await page.keyboard.press('Tab')
        reached = await button.evaluate(node => document.activeElement === node)
      }
      const style = reached
        ? await button.evaluate(node => { const computed = getComputedStyle(node); return { outlineStyle: computed.outlineStyle, outlineWidth: computed.outlineWidth } })
        : null
      return ok(reached && style?.outlineStyle !== 'none', { reached, ...(style || {}) }, { reached: true, outlineStyle: '≠none' })
    },
  },
]

export const moduleSpec = {
  id: 'm10',
  name: '对象页与对象详情抽屉',
  regions: [],
  viewports: [
    { width: 575, label: '575 右栏真实宽度' },
    { width: 720, label: '720' },
    { width: 1280, label: '1280' },
  ],
  theme: ['light', 'dark'],
  fixture: {
    route: 'object',
    schema: 'app',
    object: TABLE_A,
    /**
     * build 必须是函数（runner 只认 fixture.build）。
     * 首次 attach 时注入 catalog 包装并 reload：addInitScript 只对之后的导航生效，
     * 而 runner 在首屏 goto 之后才 attach，不 reload 就会错过首屏 catalog 调用。
     */
    async build() {
      const base = await createWorkbenchFixture({
        connections: [
          fixtureConnection({ id: 'c-mysql', name: 'mysql-app', dialect: 'mysql', database: 'app' }),
          {
            ...fixtureConnection({ id: 'c-oracle', name: 'oracle-dev', dialect: 'oracle', database: 'APP' }),
            databases: ['APP'],
            workbench: { schema: 'APP' },
          },
        ],
        schemas: ['app'],
        tables: [RECORD_A, RECORD_B],
        columns: COLUMNS_A,
        // 窄视口左树是覆盖层抽屉，默认打开会挡住对象列表的点击，必须显式关闭。
        drawerNarrow: 'closed',
      })
      const booted = new WeakSet()
      return {
        ...base,
        async attach(page) {
          base.attach(page)
          if (booted.has(page)) return
          booted.add(page)
          await page.addInitScript(INSTALL_FIXTURE_BRIDGE, PATCH_SPEC)
          await page.reload({ waitUntil: 'load' })
          await page.waitForSelector('[data-instance=main]', { timeout: 20000 })
        },
      }
    },
    cases: [
      { id: 'table-default', object: TABLE_A },
      { id: 'table-switch', object: TABLE_B },
      { id: 'oracle-virtual', dialect: 'oracle', object: ORACLE_TABLE },
    ],
  },
  checks,
}

await runModule(moduleSpec.id, moduleSpec)
