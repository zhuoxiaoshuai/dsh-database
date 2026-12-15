/**
 * m12 Kafka 工作区验收用例（已接真实夹具）
 *
 * 数据来源：scripts/lib/acceptance-shared.mjs 的 createWorkbenchFixture。
 * 该夹具的 mock bridge 没有 `explorer`（Kafka 概览页完全依赖它），因此这里用
 * addInitScript 在页面内拦截 `window.__fixture` 的赋值，在赋值瞬间挂上 explorer。
 * 夹具是纯数据 spec，浏览器里只做查表，不回 Node。
 *
 * 断言口径（E §13）：
 * - 共享刻度一律取 m14 token 在 .db-workbench 上的解析值（--db-row-head / --db-row-height …），
 *   本文件不写任何跨模块高度字面量。
 * - 概览页会同时挂载 Topics / 消费组两份实例（隐藏那份 display:none），因此详情区选择器
 *   统一带 `:visible`，避免命中隐藏实例读到空节点。
 * - runner 不支持按断言切夹具（check.fixture 字段被忽略），F4 改为在 check 内把左树切到
 *   非 SIT 连接再断言。
 * - 左树切根 / 切连接、窄屏抽屉开关、懒挂载的成员页签等操作都写在 check 内。
 */
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'
import { runModule } from './_runner.mjs'

const TOPIC = 'orders'
const GROUPS = { stable: 'g-stable', empty: 'g-empty', dead: 'g-dead' }
const TABS_MIN_PX = 34
const COLLECTED_AT = '2026-11-15T02:00:00.000Z'
const WARNING = '分区分配信息解析失败，已知部分可能不完整。'

const px = value => Number.parseFloat(value || '0')
const near = (actual, expected, tolerance = 1) => Math.abs(actual - expected) <= tolerance

/* ------------------------------------------------------------------ *
 * 夹具数据（纯 JSON，作为 addInitScript 的第二个参数送进浏览器）
 * ------------------------------------------------------------------ */
const groupNode = (id, state, members) => ({ ref: `group:${id}`, title: id, kind: 'group', hasChildren: true, metadata: { groupId: id, state, members } })
const lagSummary = totalLag => ({ totalLag, knownLag: totalLag, knownPartitions: 3, partitionCount: 3, complete: true, abnormalPartitions: 0, uncommittedPartitions: 0 })
const groupSummary = (groupId, totalLag, topics) => ({
  kind: 'group-summary', groupId, ...lagSummary(totalLag), topicCount: topics.length, topics, collectedAt: COLLECTED_AT,
})
const groupTopicRow = (topic, totalLag, assignedPartitions) => ({ topic, assignedPartitions, ...lagSummary(totalLag) })

const SPEC = {
  'list:root': {
    sourceId: 'kafka', complete: true, collectedAt: COLLECTED_AT,
    nodes: [{ ref: `topic:${TOPIC}`, title: TOPIC, kind: 'topic', hasChildren: false, metadata: { partitionCount: 3, replicationFactor: 1, health: '正常' } }],
  },
  'list:folder:groups': {
    sourceId: 'kafka', complete: true, collectedAt: COLLECTED_AT,
    nodes: [groupNode(GROUPS.stable, 'Stable', 2), groupNode(GROUPS.empty, 'Empty', 0), groupNode(GROUPS.dead, 'Dead', 0)],
  },
  [`read:topic:${TOPIC}`]: {
    kind: 'describe', sourceId: 'kafka', topic: TOPIC, collectedAt: COLLECTED_AT,
    partitions: [0, 1, 2].map(partition => ({ partition, leader: 0, replicas: [0], isr: [0], low: '0', high: '120' })),
  },
  [`read:group:${GROUPS.stable}`]: {
    kind: 'group', groupId: GROUPS.stable, state: 'Stable', protocol: 'range', protocolType: 'consumer', complete: true, collectedAt: COLLECTED_AT,
    members: [
      { memberId: 'consumer-1-abc', clientId: 'c1', clientHost: '/10.0.0.1', assignment: { [TOPIC]: [0, 1] }, assignmentKnown: true },
      { memberId: 'consumer-2-def', clientId: 'c2', clientHost: '/10.0.0.2', assignment: { [TOPIC]: [2] }, assignmentKnown: true },
    ],
  },
  [`read:group:${GROUPS.empty}`]: {
    kind: 'group', groupId: GROUPS.empty, state: 'Empty', protocol: '', protocolType: 'consumer', complete: true, collectedAt: COLLECTED_AT, members: [],
  },
  [`read:group:${GROUPS.dead}`]: {
    kind: 'group', groupId: GROUPS.dead, state: 'Dead', protocol: '', protocolType: 'consumer', complete: true, collectedAt: COLLECTED_AT, members: [], warning: WARNING,
  },
  [`read:group-summary:${GROUPS.stable}`]: groupSummary(GROUPS.stable, '0', [groupTopicRow(TOPIC, '0', 3)]),
  [`read:group-summary:${GROUPS.empty}`]: groupSummary(GROUPS.empty, '0', []),
  [`read:group-summary:${GROUPS.dead}`]: groupSummary(GROUPS.dead, '12', [groupTopicRow(TOPIC, '12', 0)]),
}

/**
 * 页面内拦截器：`window.__fixture` 是宿主每次渲染都重新赋值的普通对象，
 * 用 setter 在赋值瞬间把 explorer 挂到同一个 bridge 上
 * （WorkbenchShell 拿到的就是这个对象引用）。
 */
const patchFixture = (spec) => {
  let real
  const clone = (value) => JSON.parse(JSON.stringify(value))
  Object.defineProperty(window, '__fixture', {
    configurable: true,
    enumerable: true,
    get: () => real,
    set: (value) => {
      real = value
      const bridge = value && value.bridge
      if (!bridge || bridge.__m12Patched) return
      bridge.__m12Patched = true
      window.__reqLog = []
      bridge.explorer = async (connection, action, input) => {
        const query = input || {}
        const key = action === 'read'
          ? `read:${String(query.ref || '')}`
          : (query.parent ? `list:${query.parent}` : 'list:root')
        window.__reqLog.push(key)
        const data = spec[key]
        if (data == null) throw new Error(`m12 夹具未定义 explorer 响应：${key}`)
        return clone(data)
      }
    },
  })
}

/* ------------------------------------------------------------------ *
 * 页面操作助手（窄屏左栏是抽屉；分类列表就是右侧区域的列表态）
 * ------------------------------------------------------------------ */
const reqLog = page => page.evaluate(() => (window.__reqLog || []).slice())

async function waitReq(page, key) {
  await page.waitForFunction(k => (window.__reqLog || []).includes(k), key, { timeout: 10000 })
  await page.waitForTimeout(120)
}

async function drawerOpen(page) {
  const trigger = page.locator('.db-shell .db-connection-trigger')
  if (!(await trigger.count())) return null
  return (await trigger.getAttribute('aria-expanded')) === 'true'
}

async function openLeftNav(page) {
  await page.waitForTimeout(80)
  const state = await drawerOpen(page)
  if (state === null || state) return
  await page.locator('.db-shell .db-connection-trigger').click()
  await page.waitForFunction(() => document.querySelector('.db-shell')?.classList.contains('is-connection-open'), undefined, { timeout: 10000 })
}

async function closeLeftNav(page) {
  if ((await drawerOpen(page)) !== true) return
  await page.locator('.db-connection-backdrop').first().click()
  await page.waitForFunction(() => !document.querySelector('.db-shell')?.classList.contains('is-connection-open'), undefined, { timeout: 10000 })
}

/** 当前分类列表是右侧的 KafkaCatalogList（b9a9555 起取代旧详情搜索树）。 */
const CATALOG_ROWS = '.db-kafka-catalog-list .db-grid tbody tr'

const catalogListShows = (page, id) => page.evaluate(([selector, text]) =>
  [...document.querySelectorAll(selector)].some(row => (row.textContent || '').includes(text)), [CATALOG_ROWS, id])

/** 把 catalogRoot 切到「消费组」（左树根节点只在左栏抽屉里）。 */
async function ensureGroupsRoot(page) {
  if (await catalogListShows(page, GROUPS.stable)) return
  await openLeftNav(page)
  const root = page.locator('.db-object-sidebar .db-tree-label', { hasText: '消费组' }).first()
  // 连接行默认折叠（workbench-shell: expandedIds 初始为空），目录根只在展开后挂载。
  // 真实交互是先展开当前连接，这里不能假设根节点已在 DOM 里。
  if (!(await root.count())) {
    const twist = page.locator('[data-connection-id="kafka-sit"] .db-tree-twist')
    if (await twist.count()) await twist.first().click()
  }
  await root.waitFor({ state: 'visible', timeout: 10000 })
  await root.click()
  await closeLeftNav(page)
  await page.locator(CATALOG_ROWS).first().waitFor({ state: 'visible', timeout: 15000 })
}

/** 详情态与列表态共用右侧区域；回到列表后才能重新选另一行。 */
async function ensureListMode(page) {
  const back = page.getByRole('button', { name: '返回列表', exact: true })
  if (!(await back.isVisible().catch(() => false))) return
  await back.click()
  await page.locator(CATALOG_ROWS).first().waitFor({ state: 'visible', timeout: 10000 })
}

async function selectCatalogRow(page, title, readKey) {
  await ensureListMode(page)
  const row = page.locator(CATALOG_ROWS).filter({ hasText: title }).first()
  await row.waitFor({ state: 'visible', timeout: 10000 })
  // 单击只选中，双击才打开详情（catalog-list.tsx onRowDoubleClick）
  await row.dblclick()
  if (readKey) await waitReq(page, readKey)
  else await page.waitForTimeout(150)
}

const selectGroup = async (page, id) => {
  await ensureGroupsRoot(page)
  await selectCatalogRow(page, id, `read:group:${id}`)
}

const DETAIL = '.db-kafka-overview-detail:visible'
const HEADING = `${DETAIL} .db-resource-heading:not(.is-section)`
const GROUP_TABS = `${DETAIL} .db-kafka-tabs`

/** 在浏览器内解析 design token 的真实颜色（避免 color()/color-mix() 归一化坑） */
const probeColor = (page, token) => page.evaluate(name => {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  // token 定义在 .db-workbench 上，探针必须挂进同一作用域，否则 var() 解析失败会拿到继承色。
  const host = document.querySelector('.db-workbench') || document.body
  host.appendChild(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}, token)

const sharedScale = page => page.evaluate(() => {
  const host = document.querySelector('.db-workbench')
  if (!host) return null
  const style = getComputedStyle(host)
  const read = name => Number.parseFloat(style.getPropertyValue(name).trim())
  const scale = { control: read('--db-control-height'), head: read('--db-row-head'), row: read('--db-row-height'), tab: read('--db-tab-height') }
  return Object.values(scale).every(value => Number.isFinite(value) && value > 0) ? scale : null
})

const checks = [
  {
    id: 'V1', dim: 'V', designRef: 'E §13 V1 / 575·560 窄栏标题',
    expected: '完整名进 title、动作按钮在标题行右缘内（两行夹取见 DESIGN-GAP-D27）',
    // 变异取证：完整名从 title 改挂 data-title，h3 不再有 title 属性 → titleAttr 为空 → 必须红。
    mutate: {
      file: 'src/client/workspace/parts/layout/resource-list.tsx',
      find: '<Title title={titleHover}',
      replace: '<Title data-title={titleHover}',
      description: '标题完整名改挂 data-title（无 title），实测 titleAttr="" → V1 必须红',
    },
    async run({ page }) {
      await selectGroup(page, GROUPS.stable)
      const title = page.locator(`${DETAIL} .db-resource-title > h3`).first()
      // 只量对象标题行的动作区；section 标题（如「Topic 消费汇总」）也有动作按钮，混进来会把边界算错。
      const buttons = page.locator(`${HEADING} .db-resource-actions button`)
      await buttons.first().waitFor({ state: 'visible', timeout: 10000 })
      const box = await title.boundingBox()
      const style = await title.evaluate(node => {
        const computed = getComputedStyle(node)
        return { clamp: computed.webkitLineClamp, lineHeight: computed.lineHeight, titleAttr: node.getAttribute('title'), text: node.textContent }
      })
      const heading = await page.locator(HEADING).first().boundingBox()
      const lastButton = await buttons.last().boundingBox()
      const titleText = (style.text ?? '').trim()
      const titleAttr = style.titleAttr ?? ''
      const fullNameReachable = titleText.length > 0
        && titleAttr.trim() !== ''
        && titleAttr.length >= titleText.length
        && titleAttr.startsWith(titleText)
      return {
        actual: { clamp: style.clamp, height: box?.height, lineHeight: px(style.lineHeight), titleAttr, text: titleText, buttonRight: lastButton ? lastButton.x + lastButton.width : null, headingRight: heading ? heading.x + heading.width : null },
        designGaps: [
          `DESIGN-GAP-D27 Kafka 详情标题两行夹取：设计稿未定义行数与夹取方式；实现现值 -webkit-line-clamp=${style.clamp || 'auto'}，仅记缺口，不判绿红`,
        ],
        pass: fullNameReachable
          && lastButton != null && heading != null && lastButton.x + lastButton.width <= heading.x + heading.width + 1,
      }
    },
  },
  {
    id: 'V2', dim: 'V', designRef: 'E §13 V2 / 分组详情卡条最小高',
    expected: `页签条高 ≥${TABS_MIN_PX}，切页签后标题区顶边位移 ≤1px`,
    // 变异取证：行内把页签条 min-height 从 34 压到 24，实测高度约 30px < 33 → 必须红。
    mutate: {
      file: 'src/client/kafka/overview.tsx',
      find: '<div className="db-catalog-tools db-kafka-tabs" role="group" aria-label={tabGroupLabel}>',
      replace: '<div className="db-catalog-tools db-kafka-tabs" style={{ minHeight: 24 }} role="group" aria-label={tabGroupLabel}>',
      description: '页签条 min-height 34→24（行内覆盖），实测 tabsHeight≈30 < 33 → V2 必须红',
    },
    async run({ page }) {
      await selectGroup(page, GROUPS.stable)
      const tabs = await page.locator(GROUP_TABS).first().boundingBox()
      const before = await page.locator(HEADING).first().boundingBox()
      await page.locator(GROUP_TABS).getByRole('button', { name: '成员', exact: true }).click()
      await waitReq(page, `read:group:${GROUPS.stable}`)
      const after = await page.locator(HEADING).first().boundingBox()
      return {
        actual: { tabsHeight: tabs?.height, headingTopDelta: before && after ? Math.abs(after.y - before.y) : null },
        pass: tabs != null && tabs.height >= TABS_MIN_PX - 1 && before != null && after != null && Math.abs(after.y - before.y) <= 1,
      }
    },
  },
  {
    id: 'V4', dim: 'V', designRef: 'E §13 V4 / 成员页签信息合并',
    expected: '状态徽章与成员数并入卡头，无孤立重复提示行',
    // 变异取证：成员数文案置空，卡头 summary 不再含「N 个成员」→ 必须红。
    mutate: {
      file: 'src/client/kafka/group-detail.tsx',
      find: '  const countText = group?.resultTruncated ? `已显示 ${members.length} 个成员（部分）` : `${members.length} 个成员`',
      replace: "  const countText = ''",
      description: '成员数文案恒为空，实测 summary 缺「N 个成员」→ V4 必须红',
    },
    async run({ page }) {
      await selectGroup(page, GROUPS.stable)
      await page.locator(GROUP_TABS).getByRole('button', { name: '成员', exact: true }).click()
      await waitReq(page, `read:group:${GROUPS.stable}`)
      // b9a9555 起状态徽章与成员数并入表格工具栏摘要（KafkaTableToolbar summary），不再有独立 section 标题。
      const summaryNode = page.locator(`${DETAIL} .db-kfk-status[aria-label="成员概览"]`).first()
      await summaryNode.waitFor({ state: 'visible', timeout: 15000 })
      const summary = (await summaryNode.textContent() ?? '').trim()
      const orphan = await page.evaluate(() => {
        const root = [...document.querySelectorAll('.db-kafka-group-detail')].find(node => node.getClientRects().length > 0)
        if (!root) return null
        return [...root.querySelectorAll(':scope > p:not(.db-warning-note), :scope > .db-kafka-system-row')]
          .map(node => (node.textContent || '').trim())
          .filter(text => /成员|分区分配/.test(text))
      })
      return {
        actual: { summary, orphanLines: orphan },
        pass: orphan != null && !!summary && /稳定|空|异常|Stable|Empty|Dead/.test(summary) && /\d+ 个成员/.test(summary) && orphan.length === 0,
      }
    },
  },
  {
    id: 'V5', dim: 'V', designRef: 'E §13 V5 / 复用全局表头与表行刻度（取 m14 token 解析值）',
    expected: { head: '--db-row-head', row: '--db-row-height' },
    // 变异取证：表头单元格行内撑到 40px，与 --db-row-head 解析值比对必失败 → 必须红。
    mutate: {
      file: 'src/client/workspace/parts/layout/db-table.tsx',
      find: '{columns.map(column => <th key={column.key} className={column.className} style={{ width: column.width, textAlign: column.align }}>',
      replace: '{columns.map(column => <th key={column.key} className={column.className} style={{ width: column.width, textAlign: column.align, height: 40 }}>',
      description: '表头 th 行内高度 40px，实测 head=40 偏离 --db-row-head → V5 必须红',
    },
    async run({ page }) {
      await selectGroup(page, GROUPS.stable)
      await waitReq(page, `read:group-summary:${GROUPS.stable}`)
      // 详情页两个页签正文常驻挂载、只切显隐：必须限定到当前可见的正文，避免量到隐藏表格。
      const visibleTable = `${DETAIL} .db-kafka-tab-body:not([hidden]) .db-table .db-grid`
      const headNode = page.locator(`${visibleTable} thead th`).first()
      await headNode.waitFor({ state: 'visible', timeout: 15000 })
      const scale = await sharedScale(page)
      const head = await headNode.boundingBox()
      const rowNode = page.locator(`${visibleTable} tbody tr`).first()
      const row = await rowNode.boundingBox()
      const rowCells = await rowNode.evaluate(row => ({
        height: Number(row.getBoundingClientRect().height.toFixed(2)),
        cells: [...row.children].map(cell => ({
          height: Number(cell.getBoundingClientRect().height.toFixed(2)),
          text: (cell.textContent || '').trim().slice(0, 12),
          tallest: [...cell.querySelectorAll('*')]
            .map(node => ({ tag: node.tagName, cls: String(node.className || ''), height: Number(node.getBoundingClientRect().height.toFixed(2)) }))
            .sort((a, b) => b.height - a.height)[0] ?? null,
        })),
      }))
      if (!scale) {
        return {
          expected: '--db-row-head / --db-row-height 可解析',
          actual: { scale, head: head?.height, row: row?.height },
          status: 'FAIL',
          reason: 'm14 刻度 token 未在 .db-workbench 上解析出来（sharedScale 返回 null）',
        }
      }
      return {
        expected: { head: scale.head, row: scale.row, source: '--db-row-head / --db-row-height' },
        actual: { head: head?.height, row: row?.height, scale, rowCells },
        pass: head != null && row != null && near(head.height, scale.head) && near(row.height, scale.row),
      }
    },
  },
  {
    id: 'V6', dim: 'V', designRef: 'E §13 V6 / 窄栏无横向溢出',
    expected: '详情区 scrollWidth ≤ clientWidth',
    // 变异取证：页签条强制 1600px 且解除 max-width，详情区 scrollWidth 撑破 clientWidth → 必须红。
    mutate: {
      file: 'src/client/kafka/overview.tsx',
      find: '<div className="db-catalog-tools db-kafka-tabs" role="group" aria-label={tabGroupLabel}>',
      replace: "<div className=\"db-catalog-tools db-kafka-tabs\" style={{ width: 1600, maxWidth: 'none' }} role=\"group\" aria-label={tabGroupLabel}>",
      description: '页签条宽 1600px 且 maxWidth=none，实测 scrollWidth > clientWidth → V6 必须红',
    },
    async run({ page }) {
      await selectGroup(page, GROUPS.stable)
      await waitReq(page, `read:group-summary:${GROUPS.stable}`)
      const overflow = await page.evaluate(() => {
        const detail = [...document.querySelectorAll('.db-kafka-overview-detail')].find(node => node.getClientRects().length > 0)
        return detail ? { clientWidth: detail.clientWidth, scrollWidth: detail.scrollWidth } : null
      })
      return {
        actual: overflow,
        pass: overflow != null && overflow.scrollWidth <= overflow.clientWidth + 1,
      }
    },
  },
  {
    id: 'C1', dim: 'C', designRef: 'main-v2 状态语义色 / Stable=绿',
    expected: 'Stable 徽章文字色 = var(--db-ok)',
    // 变异取证：Stable 色调 ok→warn，徽章像素读数为 --db-warn ≠ --db-ok → 必须红。
    mutate: {
      file: 'src/client/kafka/group-summary.ts',
      find: "{ stable: 'ok', empty: 'warn', dead: 'error' }",
      replace: "{ stable: 'warn', empty: 'warn', dead: 'error' }",
      description: 'Stable 色调映射改为 warn，实测徽章色 = --db-warn → C1 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await ensureListMode(page)
      const color = await page.locator(CATALOG_ROWS).filter({ hasText: GROUPS.stable }).locator('.db-resource-badge').first()
        .evaluate(node => getComputedStyle(node).color)
      const ok = await probeColor(page, '--db-ok')
      return { expected: ok, actual: color, pass: color === ok }
    },
  },
  {
    id: 'C2', dim: 'C', designRef: 'main-v2 状态语义色 / Empty=琥珀',
    expected: 'Empty 徽章文字色 = var(--db-warn)',
    // 变异取证：Empty 色调 warn→ok，徽章像素读数为 --db-ok ≠ --db-warn → 必须红。
    mutate: {
      file: 'src/client/kafka/group-summary.ts',
      find: "{ stable: 'ok', empty: 'warn', dead: 'error' }",
      replace: "{ stable: 'ok', empty: 'ok', dead: 'error' }",
      description: 'Empty 色调映射改为 ok，实测徽章色 = --db-ok → C2 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await ensureListMode(page)
      const color = await page.locator(CATALOG_ROWS).filter({ hasText: GROUPS.empty }).locator('.db-resource-badge').first()
        .evaluate(node => getComputedStyle(node).color)
      const warn = await probeColor(page, '--db-warn')
      return { expected: warn, actual: color, pass: color === warn }
    },
  },
  {
    id: 'C3', dim: 'C', designRef: 'main-v2 状态语义色 / Dead=红 + Total Lag 主指标',
    expected: 'Dead 徽章文字色 = var(--db-error)，且总积压（Total Lag）为主指标',
    // 变异取证：Dead 色调 error→warn，徽章像素读数为 --db-warn ≠ --db-error → 必须红。
    mutate: {
      file: 'src/client/kafka/group-summary.ts',
      find: "{ stable: 'ok', empty: 'warn', dead: 'error' }",
      replace: "{ stable: 'ok', empty: 'warn', dead: 'warn' }",
      description: 'Dead 色调映射改为 warn，实测徽章色 = --db-warn ≠ --db-error → C3 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await ensureListMode(page)
      const color = await page.locator(CATALOG_ROWS).filter({ hasText: GROUPS.dead }).locator('.db-resource-badge').first()
        .evaluate(node => getComputedStyle(node).color)
      await selectGroup(page, GROUPS.dead)
      await waitReq(page, `read:group-summary:${GROUPS.dead}`)
      await page.locator(GROUP_TABS).getByRole('button', { name: 'Topic 汇总', exact: true }).click()
      const heroNode = page.locator(`${DETAIL} .db-kfk-hero`).first()
      await heroNode.waitFor({ state: 'visible', timeout: 15000 })
      const hero = (await heroNode.textContent() ?? '').trim()
      const error = await probeColor(page, '--db-error')
      return { expected: error, actual: { color, hero }, pass: color === error && /积压|Total Lag/.test(hero) }
    },
  },
  {
    id: 'F1', dim: 'F', designRef: 'E §13 F1 / 组集合来自 broker',
    expected: Object.values(GROUPS).sort(),
    // 变异取证：左树消费组只渲染前 2 个，标签集合缺一个 → 集合比对必须红。
    mutate: {
      file: 'src/client/kafka/catalog-list.tsx',
      find: 'const rowsNow = dataMode === mode ? visible : []',
      replace: 'const rowsNow = dataMode === mode ? visible.slice(0, 2) : []',
      description: '消费组列表只渲染前 2 行，实测标签集合少于 3 个 → F1 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await ensureListMode(page)
      const titles = await page.locator(`${CATALOG_ROWS} td:first-child`)
        .evaluateAll(nodes => nodes.map(node => (node.textContent || '').trim()))
      const expected = Object.values(GROUPS).sort()
      return { expected, actual: [...titles].sort(), pass: JSON.stringify([...titles].sort()) === JSON.stringify(expected) }
    },
  },
  {
    id: 'F2', dim: 'F', designRef: 'E §13 F2 / group.warning 不叠加通用提示',
    expected: [WARNING],
    // 变异取证：在 detail.warning 之外恒叠加一条警告，实测 .db-warning-note 数量变 2 → 必须红。
    mutate: {
      file: 'src/client/kafka/group-detail.tsx',
      find: '      ? <p className="db-warning-note">{group.warning}</p>',
      replace: '      ? <><p className="db-warning-note">{group.warning}</p><p className="db-warning-note">重复警告</p></>',
      description: '成员面板警告行后追加第二条 .db-warning-note，实测 notes.length=2 → F2 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await selectGroup(page, GROUPS.dead)
      const notes = await page.locator(`${DETAIL} .db-warning-note`).evaluateAll(nodes => nodes.map(node => (node.textContent || '').trim()))
      return {
        actual: notes,
        pass: notes.length === 1 && notes[0] === WARNING && !notes.some(text => text.includes('成员或分区分配信息不完整')),
      }
    },
  },
  {
    id: 'F3', dim: 'F', designRef: 'E §13 F3 / 仅 Lag>0 显示标签',
    expected: '仅 1 条且含 12',
    // 变异取证：把「Lag>0 才显示」改成恒真，Lag=0 的组也会出标签 → 必须红。
    // 取证强度备注（2026-11-15 实测）：这条的红不是读数型证据——刀让 Lag chip 在 Lag=0 的组上也常显，
    // 点击被遮挡的树节点等 30s 超时而判 FAIL，属于超时型证据。它与「读数确实变了」的条目不等价，
    // 只能证明「实现被改坏后该断言会红」，不能给出改坏后的指标读数，复核时按较低强度采信。
    mutate: {
      file: 'src/client/kafka/catalog-list.tsx',
      find: "if (text === '0') return <span className=\"db-kafka-lag-zero\">0</span>",
      replace: "if (false) return <span className=\"db-kafka-lag-zero\">0</span>",
      description: 'Lag 标签恒显示（零积压也出数字）→ 3 个组都出积压单元格 → F3 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await ensureListMode(page)
      // 目录统计与列表同源，进列表即自动拉取各组汇总，无需额外的「刷新本页消费汇总」按钮。
      await waitReq(page, `read:group-summary:${GROUPS.dead}`)
      const chips = await page.locator(`${CATALOG_ROWS} .db-kfk-lag`).evaluateAll(nodes => nodes.map(node => (node.textContent || '').trim()))
      return { actual: chips, pass: chips.length === 1 && chips[0].includes('12') }
    },
  },
  {
    id: 'F4', dim: 'F', designRef: 'E §13 F4 / 只读环境写入被拦截（非 SIT 连接）',
    // 口径修正：只读环境禁的是「写类型」，读类型（peek/describe 等）仍应可用。
    // command-builder.tsx L160/L179 的 writeDisabled 只对写 kind 为真，
    // 按「只读＝全面禁用」判红属于断言写错。
    expected: '只读环境下写类型选项全部禁用、读类型仍可选且可生成',
    // 变异取证：撤掉选项级写禁用（改回恒不禁用）→ 写类型不再灰 → 必须红。
    mutate: {
      file: 'src/client/kafka/command-builder.tsx',
      find: "disabled={'write' in item && connection.environment !== 'sit'}",
      replace: 'disabled={false}',
      description: '非 SIT 连接不再禁用写类型选项 → F4 必须红',
    },
    async run({ page }) {
      // runner 不支持按断言切夹具，这里自己在左树切到 prod 连接。
      await openLeftNav(page)
      await page.locator('[data-connection-id="kafka-prod"] .db-tree-label').first().click()
      await closeLeftNav(page)
      // 「修复左树点击被吞与对象页签不可达」后，点连接行不切 active；
      // Kafka 属对象列表族，外层条有全局「对象」页签，点它才让目标工作区成为可见 scope。
      const prodHome = page.locator('.db-shell .db-shell-pane > .db-task-strip .db-query-tab[data-tab-kind="objects"]').first()
      await prodHome.waitFor({ state: 'visible', timeout: 10000 })
      await prodHome.locator('button[role=tab]').click({ timeout: 5000 })
      await page.waitForFunction(name => [...document.querySelectorAll('.db-shell-status-name')]
        .some(node => node.getClientRects().length > 0 && (node.textContent || '').trim() === name), 'Kafka Prod', { timeout: 15000 })
      await page.locator('.db-task-actions.is-new button:visible').first().click()
      const trigger = page.getByRole('tab', { name: '构建模式', exact: true })
      await trigger.waitFor({ state: 'visible', timeout: 15000 })
      await trigger.click()
      await page.locator('.db-kfk-build').waitFor({ state: 'visible', timeout: 10000 })
      const options = await page.locator('.db-kfk-build select[aria-label="Kafka 命令操作"] option')
        .evaluateAll(nodes => nodes.map(node => ({ disabled: node.disabled, text: (node.textContent || '').trim() })))
      // 写类型在选项文案里带「仅 SIT」标记；其余为读类型。
      const writeOptions = options.filter(item => item.text.includes('仅 SIT'))
      const readOptions = options.filter(item => !item.text.includes('仅 SIT'))
      const submitDisabled = await page.locator('.db-kfk-build').getByRole('button', { name: '生成草稿', exact: true }).isDisabled()
      const readsUsable = readOptions.length > 0 && readOptions.some(item => !item.disabled)
      return {
        actual: { writeOptions, readOptions, submitDisabled },
        pass: writeOptions.length > 0 && writeOptions.every(item => item.disabled) && readsUsable && !submitDisabled,
      }
    },
    // 后续 I1/I2 仍按 SIT 连接断言：把可见 scope 切回 kafka-sit，避免 F4 的连接切换污染下一轮。
    restore: async ({ page }) => {
      await openLeftNav(page)
      await page.locator('[data-connection-id="kafka-sit"] .db-tree-label').first().click()
      await closeLeftNav(page)
      const sitHome = page.locator('.db-shell .db-shell-pane > .db-task-strip .db-query-tab[data-tab-kind="objects"]').first()
      if (await sitHome.count()) await sitHome.locator('button[role=tab]').click({ timeout: 5000 })
    },
  },
  {
    id: 'I1', dim: 'I', designRef: 'E §13 I1 / 切页签不触发额外请求',
    expected: '再次切回后新增 explorer 请求 0',
    // 变异取证：成员面板 key 绑页签，切走再切回会重挂载并重新请求 → 新增请求数 > 0 → 必须红。
    mutate: {
      file: 'src/client/kafka/overview.tsx',
      find: '<KafkaGroupMembers key={groupId} bridge={bridge}',
      replace: '<KafkaGroupMembers key={`${groupId}:${groupTab}`} bridge={bridge}',
      description: '成员面板 key 含页签，切回即重挂载发请求，实测 added>0 → I1 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await selectGroup(page, GROUPS.stable)
      await waitReq(page, `read:group-summary:${GROUPS.stable}`)
      await page.locator(GROUP_TABS).getByRole('button', { name: '成员', exact: true }).click()
      await waitReq(page, `read:group:${GROUPS.stable}`)
      const afterFirst = (await reqLog(page)).length
      await page.locator(GROUP_TABS).getByRole('button', { name: 'Topic 汇总', exact: true }).click()
      await page.locator(GROUP_TABS).getByRole('button', { name: '成员', exact: true }).click()
      await page.waitForTimeout(300)
      const total = (await reqLog(page)).length
      return {
        expected: `再切回后新增请求 0，实际 ${total - afterFirst}`,
        actual: { afterFirst, total, added: total - afterFirst },
        pass: total === afterFirst,
      }
    },
  },
  {
    id: 'I2', dim: 'I', designRef: 'E §13 I2 / 刷新后指标一致',
    expected: '刷新前后指标条文本一致',
    // 变异取证：刷新命中 version>0 分支时把 topicCount 清 0，实测刷新前后指标条文本不同 → 必须红。
    mutate: {
      file: 'src/client/kafka/use-kafka-inspection.ts',
      find: '        setValue(result as T)',
      replace: '        setValue(version > 0 ? Object.assign({}, result as object, { topicCount: 0 }) as T : result as T)',
      description: '刷新后指标 topicCount 被清 0，实测 before≠after（Topic 数 1→0）→ I2 必须红',
    },
    async run({ page }) {
      await ensureGroupsRoot(page)
      await selectGroup(page, GROUPS.stable)
      await waitReq(page, `read:group-summary:${GROUPS.stable}`)
      // 指标条在两个页签都常驻挂载：先切到 Topic 汇总，保证指标与刷新按钮来自同一实例。
      await page.locator(GROUP_TABS).getByRole('button', { name: 'Topic 汇总', exact: true }).click()
      const scope = `${DETAIL} .db-kafka-tab-body:not([hidden])`
      const read = () => page.locator(`${scope} .db-kfk-status`).evaluateAll(nodes => nodes.map(node => (node.textContent || '').trim()))
      await page.locator(`${scope} .db-kfk-status`).first().waitFor({ state: 'visible', timeout: 15000 })
      const before = await read()
      const beforeCount = (await reqLog(page)).length
      await page.locator(`${scope} .db-kafka-table-toolbar`).getByRole('button', { name: '刷新', exact: true }).click()
      await page.waitForFunction(count => (window.__reqLog || []).length > count, beforeCount, { timeout: 10000 })
      await page.waitForTimeout(250)
      const after = await read()
      return { expected: before, actual: after, pass: before.length > 0 && JSON.stringify(before) === JSON.stringify(after) }
    },
  },
]

await runModule('m12', {
  regions: [],
  viewports: [{ width: 575, height: 900 }, { width: 560, height: 900 }],
  theme: ['light', 'dark'],
  timeout: 40000,
  fixture: {
    async build() {
      const base = await createWorkbenchFixture({
        // 由用例自己控制左栏抽屉，避免默认打开的覆盖层挡住右侧操作
        drawerNarrow: 'closed',
        schemas: ['app'],
        connections: [
          fixtureConnection({ id: 'kafka-sit', name: 'Kafka SIT', dialect: 'kafka' }),
          { ...fixtureConnection({ id: 'kafka-prod', name: 'Kafka Prod', dialect: 'kafka' }), environment: 'prod' },
        ],
      })
      const booted = new WeakSet()
      return {
        ...base,
        async attach(page) {
          base.attach(page)
          if (booted.has(page)) return
          booted.add(page)
          // addInitScript 只对之后的导航生效，而 runner 在第一次 goto 之后才 attach。
          await page.addInitScript(patchFixture, SPEC)
          await page.reload({ waitUntil: 'load' })
          await page.waitForSelector('[data-instance=main]', { timeout: 20000 })
        },
      }
    },
  },
  checks,
})
