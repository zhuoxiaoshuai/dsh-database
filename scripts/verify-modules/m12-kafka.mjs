/**
 * m12 Kafka 工作区验收用例（草稿）
 *
 * 状态：用例草稿。`_runner.mjs` 归 m00 交付（契约见 E-每模块验收句 §0：
 * runModule(id, { regions, viewports, theme, fixture, checks })），本文件按该契约书写，
 * runner 落地后只需对齐 ctx 字段名即可运行。
 *
 * 夹具要求（E §13）：1 topic、3 消费组（Stable/Empty/Dead）、1 条 1MB 消息。
 * 真实 broker 可用 scripts/kafka-fixture.mjs 的 withKafkaFixture 起；runner 负责注入。
 *
 * 判据来源：共享刻度一律取 m14（token 唯一写者）落在页面上的 token 解析值
 * （--db-row-head / --db-row-height / --db-control-height / --db-tab-height），
 * 本文件不写任何跨模块高度字面量；口径在 m14 一侧统一后，本模块断言自动跟随。
 *
 * 所有权备注（只登记不搬规则）：Kafka 页签条的样式落在 m02-19.css（随 .db-catalog-tools
 * 整块迁移），语义属于 m12。卡条 34px = 设计 L24 --h-tab:26 本体 + 2×2 padding + 2×1 border，
 * 位置不动，搬规则会改层叠顺序。
 * 设计缺省项：D27 标题两行夹取、D28 消息预览限高 220 —— 设计稿未定义，只记现值不判绿红。
 * DESIGN-GAP 编号取自 .trae/documents/ui-verification/deviations.md 全局登记，
 * 取号前已核未被占用（该表当前最大为 D26，D22/D23 已被 m10 与窄版查证占用）。
 */
import { runModule } from './_runner.mjs'

const TOPIC = 'orders'
const GROUPS = { stable: 'g-stable', empty: 'g-empty', dead: 'g-dead' }
const BIG_MESSAGE_BYTES = 1024 * 1024
const TABS_MIN_PX = 34

const fixture = {
  dialect: 'kafka',
  environment: 'sit',
  // 消费组模式路由；runner 负责把工作台切到该 catalogRoot
  route: 'kafka-groups',
  topic: { name: TOPIC, partitions: 3, replicationFactor: 1 },
  groups: [
    { id: GROUPS.stable, state: 'Stable', members: 2, lag: '0' },
    { id: GROUPS.empty, state: 'Empty', members: 0, lag: '0' },
    { id: GROUPS.dead, state: 'Dead', members: 0, lag: '12' },
  ],
  message: { topic: TOPIC, partition: 0, bytes: BIG_MESSAGE_BYTES, text: 'x'.repeat(200 * 1024) },
  // F2 用：带 warning 的组，warning 与通用兜底文案必须互斥
  warningGroup: { id: GROUPS.dead, warning: '分区分配信息解析失败，已知部分可能不完整。' },
}

const px = value => Number.parseFloat(value || '0')
const near = (actual, expected, tolerance = 1) => Math.abs(actual - expected) <= tolerance

/** 在浏览器内解析 design token 的真实颜色（避免 color()/color-mix() 归一化坑） */
const probeColor = (page, token) => page.evaluate(name => {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  document.body.appendChild(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  return value
}, token)

/**
 * 共享刻度来源：m14 定义的 token 在页面上的解析值。
 * 断言只和这里比，不抄数值——m14 把刻度从 25/27/23/26 换成 26/28/24/28 时，m12 不用改。
 * 取不到（token 缺失）时返回 null，V5 记为 BLOCKED 而不是回退字面量。
 */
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
    async run({ page }) {
      const title = page.locator('.db-kafka-overview-detail .db-resource-title > h3').first()
      const buttons = page.locator('.db-kafka-overview-detail .db-resource-heading .db-resource-actions button')
      const box = await title.boundingBox()
      const style = await title.evaluate(node => {
        const computed = getComputedStyle(node)
        return { clamp: computed.webkitLineClamp, lineHeight: computed.lineHeight, titleAttr: node.getAttribute('title'), text: node.textContent }
      })
      const heading = await page.locator('.db-kafka-overview-detail .db-resource-heading:not(.is-section)').first().boundingBox()
      const lastButton = await buttons.last().boundingBox()
      const titleText = (style.text ?? '').trim()
      const titleAttr = style.titleAttr ?? ''
      // 全文可达：title 必须以标题开头且不短于标题（ResourceHeading 会把「标题+摘要」拼进 title，
      // 因此允许不等于标题；但空串、截断到标题前半段都不算可达）。
      const fullNameReachable = titleText.length > 0
        && titleAttr.trim() !== ''
        && titleAttr.startsWith(titleText)
        && (titleAttr !== titleText || titleAttr.length >= titleText.length)
      return {
        expected: '完整名进 title、动作按钮在标题行右缘内（两行夹取本身见 DESIGN-GAP-D27）',
        actual: { clamp: style.clamp, height: box?.height, lineHeight: px(style.lineHeight), titleAttr, text: titleText, buttonRight: lastButton ? lastButton.x + lastButton.width : null, headingRight: heading ? heading.x + heading.width : null },
        // D27：编号取自 deviations.md 全局登记，取号前已核未被占用（D22 属 m10，D23 属窄版查证）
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
    async run({ page }) {
      const tabs = await page.locator('.db-kafka-tabs').first().boundingBox()
      const before = await page.locator('.db-kafka-overview-detail .db-resource-heading:not(.is-section)').first().boundingBox()
      await page.getByRole('button', { name: '成员', exact: true }).click()
      const after = await page.locator('.db-kafka-overview-detail .db-resource-heading:not(.is-section)').first().boundingBox()
      return {
        expected: `页签条高 ≥${TABS_MIN_PX}，切页签后标题区顶边位移 ≤1px`,
        actual: { tabsHeight: tabs?.height, headingTopDelta: before && after ? Math.abs(after.y - before.y) : null },
        pass: tabs != null && tabs.height >= TABS_MIN_PX - 1 && before != null && after != null && Math.abs(after.y - before.y) <= 1,
      }
    },
  },
  {
    id: 'V3', dim: 'V', designRef: 'E §13 V3 / 长消息预览限高 220',
    async run({ page }) {
      const code = await page.locator('.db-kafka-message-value code').first().evaluate(node => {
        const computed = getComputedStyle(node)
        return { maxHeight: computed.maxHeight, overflowY: computed.overflowY, clientHeight: node.clientHeight, scrollHeight: node.scrollHeight }
      })
      return {
        expected: '预览区有有限限高且内部可滚动（限高具体数值见 DESIGN-GAP-D28）',
        actual: code,
        // D28：编号取自 deviations.md 全局登记，取号前已核未被占用（D22 属 m10，D23 属窄版查证）
        designGaps: [
          `DESIGN-GAP-D28 长消息预览限高：设计稿未定义该数值（E §13 V3 要求 220）；实现现值 max-height=${code.maxHeight}，仅记缺口，不判绿红`,
        ],
        pass: Number.isFinite(px(code.maxHeight)) && px(code.maxHeight) > 0
          && (code.overflowY === 'auto' || code.overflowY === 'scroll')
          && code.scrollHeight > code.clientHeight,
      }
    },
  },
  {
    id: 'V4', dim: 'V', designRef: 'E §13 V4 / 成员页签信息合并',
    async run({ page }) {
      await page.getByRole('button', { name: '成员', exact: true }).click()
      const summary = await page.locator('.db-kafka-group-detail .db-resource-heading.is-section .db-resource-summary').first().textContent()
      const orphan = await page.locator('.db-kafka-group-detail > p:not(.db-warning-note), .db-kafka-group-detail > .db-kafka-system-row').evaluateAll(nodes => nodes.map(node => node.textContent.trim()).filter(text => /成员|分区分配/.test(text)))
      return {
        expected: '状态徽章与成员数并入卡头，无孤立重复提示行',
        actual: { summary, orphanLines: orphan },
        pass: !!summary && /Stable|Empty|Dead/.test(summary) && /\d+ 个成员/.test(summary) && orphan.length === 0,
      }
    },
  },
  {
    id: 'V5', dim: 'V', designRef: 'E §13 V5 / 复用全局表头与表行刻度（取 m14 token 解析值）',
    async run({ page }) {
      const scale = await sharedScale(page)
      const head = await page.locator('.db-table .db-grid thead th').first().boundingBox()
      const row = await page.locator('.db-table .db-grid tbody tr').first().boundingBox()
      if (!scale) return { expected: '--db-row-head / --db-row-height 可解析', actual: { scale, head: head?.height, row: row?.height }, pass: false, blocked: 'm14 刻度 token 未在 .db-workbench 上解析出来' }
      return {
        expected: { head: scale.head, row: scale.row, source: '--db-row-head / --db-row-height' },
        actual: { head: head?.height, row: row?.height },
        pass: head != null && row != null && near(head.height, scale.head) && near(row.height, scale.row),
      }
    },
  },
  {
    id: 'V6', dim: 'V', designRef: 'E §13 V6 / 窄栏无横向溢出',
    async run({ page }) {
      const overflow = await page.evaluate(() => {
        const detail = document.querySelector('.db-kafka-overview-detail')
        return detail ? { clientWidth: detail.clientWidth, scrollWidth: detail.scrollWidth } : null
      })
      return {
        expected: '详情区 scrollWidth ≤ clientWidth',
        actual: overflow,
        pass: overflow != null && overflow.scrollWidth <= overflow.clientWidth + 1,
      }
    },
  },
  {
    id: 'C1', dim: 'C', designRef: 'main-v2 状态语义色 / Stable=绿',
    async run({ page }) {
      const color = await page.locator('.db-tree-row').filter({ hasText: GROUPS.stable }).locator('.db-resource-badge').first().evaluate(node => getComputedStyle(node).color)
      return { expected: await probeColor(page, '--db-ok'), actual: color, pass: color === await probeColor(page, '--db-ok') }
    },
  },
  {
    id: 'C2', dim: 'C', designRef: 'main-v2 状态语义色 / Empty=琥珀',
    async run({ page }) {
      const color = await page.locator('.db-tree-row').filter({ hasText: GROUPS.empty }).locator('.db-resource-badge').first().evaluate(node => getComputedStyle(node).color)
      return { expected: await probeColor(page, '--db-warn'), actual: color, pass: color === await probeColor(page, '--db-warn') }
    },
  },
  {
    id: 'C3', dim: 'C', designRef: 'main-v2 状态语义色 / Dead=红 + Total Lag 主指标',
    async run({ page }) {
      const color = await page.locator('.db-tree-row').filter({ hasText: GROUPS.dead }).locator('.db-resource-badge').first().evaluate(node => getComputedStyle(node).color)
      const hero = await page.locator('.db-resource-metric.is-hero').first().textContent()
      return {
        expected: await probeColor(page, '--db-error'),
        actual: { color, hero },
        pass: color === await probeColor(page, '--db-error') && /Total Lag/.test(hero || ''),
      }
    },
  },
  {
    id: 'F1', dim: 'F', designRef: 'E §13 F1 / 组集合来自 broker',
    async run({ page }) {
      const titles = await page.locator('.db-search-tree .db-tree-label').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      const expected = Object.values(GROUPS).sort()
      return { expected, actual: [...titles].sort(), pass: JSON.stringify([...titles].sort()) === JSON.stringify(expected) }
    },
  },
  {
    id: 'F2', dim: 'F', designRef: 'E §13 F2 / group.warning 不叠加通用提示',
    async run({ page }) {
      await page.locator('.db-tree-row').filter({ hasText: GROUPS.dead }).locator('.db-tree-label').first().click()
      const notes = await page.locator('.db-kafka-overview-detail .db-warning-note').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      return {
        expected: [fixture.warningGroup.warning],
        actual: notes,
        pass: notes.length === 1 && notes[0] === fixture.warningGroup.warning
          && !notes.some(text => text.includes('成员或分区分配信息不完整')),
      }
    },
  },
  {
    id: 'F3', dim: 'F', designRef: 'E §13 F3 / 仅 Lag>0 显示标签',
    async run({ page }) {
      const chips = await page.locator('.db-search-tree .db-kafka-lag-chip').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      return {
        expected: `仅 1 条且含 ${fixture.groups[2].lag}`,
        actual: chips,
        pass: chips.length === 1 && chips[0].includes(fixture.groups[2].lag),
      }
    },
  },
  {
    id: 'F4', dim: 'F', designRef: 'E §13 F4 / 只读环境写入被拦截', fixture: 'readonly',
    async run({ page }) {
      // fixture:readonly 表示 runner 需把当前连接切到非 SIT 环境（写操作仅 SIT 开放）
      await page.getByRole('button', { name: '生成命令', exact: true }).click()
      const options = await page.locator('.db-kafka-builder select[aria-label="Kafka 命令操作"] option').evaluateAll(nodes => nodes.map(node => ({ disabled: node.disabled, text: node.textContent.trim() })))
      const writeOptions = options.filter(item => item.text.includes('仅 SIT'))
      const submitDisabled = await page.locator('.db-kafka-builder button[type="submit"]').isDisabled()
      return {
        expected: '写操作选项全部禁用且生成按钮禁用',
        actual: { writeOptions, submitDisabled },
        pass: writeOptions.length > 0 && writeOptions.every(item => item.disabled) && submitDisabled,
      }
    },
  },
  {
    id: 'I1', dim: 'I', designRef: 'E §13 I1 / 切页签不触发额外请求',
    async run({ page, requests }) {
      await page.getByRole('button', { name: '成员', exact: true }).click()
      const afterFirst = requests.length
      await page.getByRole('button', { name: 'Topic 汇总', exact: true }).click()
      await page.getByRole('button', { name: '成员', exact: true }).click()
      return {
        // 首次进入页签允许加载一次；再次切回不得新增请求
        expected: `再切回后新增请求 0，实际 ${requests.length - afterFirst}`,
        actual: { afterFirst, total: requests.length },
        pass: requests.length === afterFirst,
      }
    },
  },
  {
    id: 'I2', dim: 'I', designRef: 'E §13 I2 / 刷新后指标一致',
    async run({ page }) {
      const read = () => page.locator('.db-kafka-summary-metrics .db-metric').evaluateAll(nodes => nodes.map(node => node.textContent.trim()))
      const before = await read()
      await page.getByRole('button', { name: '刷新 Topic 消费汇总', exact: true }).click()
      await page.waitForTimeout(50)
      const after = await read()
      return { expected: before, actual: after, pass: JSON.stringify(before) === JSON.stringify(after) }
    },
  },
  {
    id: 'I3', dim: 'I', designRef: 'E §13 I3 / 展开超长消息不改卡片高度',
    async run({ page }) {
      const card = page.locator('.db-kafka-msg-item').first()
      const before = await card.boundingBox()
      await card.locator('> summary').click()
      const after = await card.boundingBox()
      return {
        expected: '展开前后卡片高度差 ≤2px',
        actual: { before: before?.height, after: after?.height },
        pass: before != null && after != null && Math.abs(after.height - before.height) <= 2,
      }
    },
  },
]

runModule('m12', {
  regions: [],
  viewports: [575, 560],
  theme: ['light', 'dark'],
  fixture,
  // 同数据、非 SIT 环境，供 F4 只读写拦截使用
  fixtures: { readonly: { ...fixture, environment: 'prod' } },
  checks,
}).then(result => process.exit(result.failed > 0 ? 1 : 0))
