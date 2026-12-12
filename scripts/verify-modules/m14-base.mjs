/**
 * m14 全局主题与基础件 · verify 用例草稿（20 条：V6 / C9 / F3 / I2）
 *
 * 计数说明：E §15 登记 19 条（C8）。新增的 m14-C9 是「结果未知」告警条的跨模块共有判据
 * （m08-C2 / m13-V3 同一实现落在 m14-37 分片），不计入 E §15 的 19 条，需 Leader 同步
 * modules.json 的 assertions 与 E §15 表头。
 *
 * 契约与归属：
 * - 本次只写用例，不写 runner。`_runner.mjs`（含夹具注入、浏览器启动、断言汇总、退出码）归 m00，
 *   契约见 `.trae/documents/ui-verification/stage-c/E-每模块验收句.md` §0：
 *   `runModule(id, { regions, viewports, theme, fixture, checks })`。
 * - 公共判据不在这里重复实现（SC-11/SC-12/SC-13）；本文件只声明断言与测量。
 * - 夹具 `.db-base-*` 节点由本模块自建，约定见 FIXTURE_DOM（runner 注入后必须存在这些节点）。
 *
 * 口径（Leader 已裁定，2026-11-15）：
 * - 刻度：一律以设计稿为唯一来源 → 控件 25/窄屏 24、表行 23、表头 27、页签 26；
 *   m14 任务卡与 E §15 里的「26/28/24/28」「按钮 26/24」均无设计出处，已作废。
 * - 页级标题：设计稿未定义该元素，记 DESIGN-GAP-D21，不判绿红，实现保留 16/650；
 *   只保留比值护栏 ≥1.33，避免后续被降到与正文同高。
 * - 圆角：以设计稿为准 3 / 2 / 6；E §15 V3 的「仅 4/6 两档、浮层不用圆角」判为笔误，由设计侧回写。
 * - 间距（V4）：裸 `0` 与 `0px` 同为设计值（main-v2 L148 `.btn{padding:0 8px}`、L277 `.badge{padding:0 4px}`），
 *   旧量具只收 `\d+px` 丢掉裸 0，导致照设计写 0 被判假红；输入件因设计三稿无独立控件间距定义，
 *   已从 V4 移出并作废留痕（见 V4 designGaps），不判绿也不改实现。
 * - 没有设计依据的一律不许改实现；SCALE 保持单一常量，口径再变只改这一处。
 */

import { runModule } from './_runner.mjs'
import { contrastEvaluator } from '../lib/color.mjs'
import { summarizeVisibleOverflow } from '../lib/visible-overflow.mjs'
import { UI } from '../lib/ui-contract.mjs'

export const MODULE_ID = 'm14'

/**
 * 刻度目标值。来源全部是设计稿原文，逐项贴行号：
 * - 控件高 25（主稿）/ 24（窄屏）：main-v2 L24 `--h-ctl:25px`；narrow-v2 L21 `--h-ctl:24px`；
 *   spec-v2 L105「控件高度 25」、L212「按钮 / 输入：25（主稿），24（窄屏图标按钮）」。
 * - 表行高 23：main-v2 L25 `--row-grid:23px`；narrow-v2 L22 同值；spec-v2 L214「网格行：23」。
 *   渲染高 = calc(--row-grid - 1px) = 22，1px 下边框含在 23 内（main-v2 L238 同算法）。
 * - 表头高 27：main-v2 L24 `--h-rhead:27px`；spec-v2 L104、L214、L245。
 * - 页签高 26：main-v2 L24 `--h-tab:26px`；narrow-v2 L21 同值；spec-v2 L103、L213。
 * - 按钮：主按钮/输入 25 = `--h-ctl`（main-v2 L144 `.btn`）；次级 ghost 24（main-v2 L79 `.ghost-btn`）；
 *   图标按钮 25（main-v2 L81 `.icon-btn`）。E §15 V2 的「26/24」无设计出处，已作废。
 * - 页级标题：**设计稿未定义**（12.5 是面板标题/品牌名，main-v2 L66、spec-v2 L185，不复用）。
 *   记 `DESIGN-GAP-D21`，不判绿红；只保留护栏「页级标题 / 正文 ≥ 1.33」（已落地排版规则，16/12 = 1.333），
 *   防止后续被降到与正文同高。
 * 同族但**不得与本组混用**：结果子页签容器 25（spec-v2 L213/L243）、树行 20（main-v2 L25）、
 * 状态栏 21（main-v2 L23）。窄屏档不改变表行/表头/页签，仅控件与图标按钮降到 24。
 */
export const SCALE = Object.freeze({
  bodyFontMin: 12,
  bodyFontMax: 13,
  controlHeight: UI.control.height,
  controlHeightNarrow: UI.control.inline,
  tableRow: UI.grid.row,
  tableHead: UI.grid.head,
  tabHeight: UI.tabs.strip,
  primaryButton: UI.control.height,
  secondaryButton: UI.control.secondary,
  ghostButton: UI.control.ghost,
  iconButton: UI.control.icon,
  iconButtonNarrow: UI.control.iconNarrow,
  /** 护栏：页级标题与正文的字号比下限（16/12 = 1.333）；标题目标值本身见 DESIGN-GAP-D21。 */
  titleBodyRatioMin: 1.33,
  subTabContainer: UI.resultHead,
  treeRow: UI.sidebar.treeRow,
  statusBar: UI.status.height,
})

/** 设计稿窄屏板的宽度（narrow-v2 通栏 575）；≤ 此宽度按窄屏档取值。 */
const NARROW_MAX_WIDTH = 575

/** 圆角契约见 scripts/lib/ui-contract.mjs（唯一真源）。 */
const RADIUS = UI.radius

/**
 * 间距判据：不再使用「4 的倍数」这类自造规则（E §15 V4 作废）。
 * 口径改为「实测值必须能在设计稿同一件的声明里找到」——只映射同件选择器，不映射数值。
 * 设计稿里根本没声明该件间距时记红（找不到 = 真红），不从白名单兜底。
 *
 * 输入件（`.db-workbench input:not([type=checkbox])`）不在映射表里：设计三稿都没有
 * 「独立带边框输入控件」的间距声明——main-v2 L121 / L446 的 input 都是夹在
 * `.side-search` / `.fb-field` 复合壳里的无边框子件（自身不声明 padding），
 * 带边框那层是壳（L119 `padding:0 6px` / L443 `padding:0 5px`）。设计里的复合壳
 * 已由 m01 的搜索框断言覆盖（`.db-sidebar-search>.db-catalog-search` padding 0 6 / gap 5），
 * 本模块的输入件是全局基础控件，没有对应设计元素 → 从 V4 移出并作废留痕（见 V4 designGaps）。
 */
const DESIGN_COUNTERPARTS = Object.freeze({
  primary: ['.btn'],
  empty: ['.rs-body'],
  badgeOk: ['.badge', '.badge.ok'],
})
/** 设计稿文件名（m14 全组设计取值的同一基准）。 */
const DESIGN_FILE = Object.freeze(['.trae', 'documents', 'ui-redesign-main-v2.html'])
const SPACING_DECL = /(?:^|[;{])\s*(?:padding(?:-top|-right|-bottom|-left)?|gap|row-gap|column-gap)\s*:\s*([^;}]+)/g
/** 值序列里的 px 分量（保留原口径：calc/var 里出现的 px 也照收）。 */
const SPACING_PX = /-?[\d.]+px/g
let designRuleCache = null

/**
 * 取一条间距声明里的数值：px 分量 + 裸 `0`。
 *
 * 设计原文大量写 `padding:0 8px`（main-v2 L148 `.btn` / L277 `.badge`），
 * 旧实现只匹配 `-?[\d.]+px`，裸 0 被丢掉 → 设计值集变成 {8} / {4}，
 * 产品照设计原文写 0 反被判「不在设计声明里」（假红）。
 *
 * 裸 0 只在 `${property}:` 的值序列里按空白 token 判定，不做全文件扫描：
 * - `0.5px` 是一个 token，不会拆出裸 0；
 * - `0px` 走 px 分支（同样得 0）；
 * - `-4px` 走 px 分支保留负值；
 * - `var(--gap-0)` 整 token 不等于 `0`，不受影响。
 */
function spacingValuesOf(declarationValue) {
  const values = new Set()
  for (const token of declarationValue.trim().split(/\s+/)) {
    if (token === '0') values.add(0)
  }
  for (const px of declarationValue.match(SPACING_PX) || []) values.add(Math.round(parseFloat(px)))
  return values
}

/** 读设计稿里的 CSS 规则（选择器列表 + 声明体），供 V4 做同件取值对账。 */
async function designRules() {
  if (designRuleCache) return designRuleCache
  const [fs, path] = await Promise.all([import('node:fs/promises'), import('node:path')])
  const html = await fs.readFile(path.join(import.meta.dirname, '..', '..', ...DESIGN_FILE), 'utf8')
  designRuleCache = [...html.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1].split(',').map((item) => item.trim().replace(/\s+/g, ' ')),
    body: match[2],
  }))
  return designRuleCache
}

/** 取同件选择器声明里出现过的全部间距数值（px + 裸 0）。 */
function designSpacingValues(rules, selectors) {
  const bodies = rules.filter((rule) => selectors.some((name) => rule.selectors.includes(name))).map((rule) => rule.body)
  const values = new Set()
  for (const body of bodies) {
    for (const match of body.matchAll(SPACING_DECL)) {
      for (const value of spacingValuesOf(match[1])) values.add(value)
    }
  }
  return { values, bodies }
}

/** 对比度门槛；--db-placeholder 为 E §15 具名豁免项。 */
const CONTRAST_MIN = 4.5

const VIEWPORTS = Object.freeze([
  { name: 'wide', width: 1280, height: 800 },
  { name: 'narrow', width: 575, height: 800 },
])

const THEMES = Object.freeze(['light', 'dark'])

const REGIONS = Object.freeze(['R-M01', 'R-M03', 'R-M04'])

/**
 * 基础件选择器。DOM 契约：
 * - `[data-base-part]` 由夹具渲染，每个基础件至少一个实例；
 * - `.db-base-text-sample` 普通正文、`.db-base-selected-row` 行选中底；
 * - 页级标题直接复用产品真实标题类 `.db-resource-heading h3`，避免量到夹具默认字号（UA 16px）造成假信号；
 * - `.db-base-dialog-open` 打开一个 SC-04 弹窗用于 F2。
 */
const PART = Object.freeze({
  root: '.db-workbench',
  text: '.db-base-text-sample',
  pageTitle: '.db-resource-heading h3',
  primary: '.db-primary',
  secondary: '.db-btn',
  ghost: '.db-workbench .db-text-button',
  iconButton: '.db-icon-button',
  input: '.db-workbench input:not([type=checkbox])',
  tab: '[role=tab]',
  tableHead: '.db-grid th',
  tableRow: '.db-grid tbody tr',
  // 行选中底上的次级强文字：必须落在真实 `.db-object-list tr.is-active` 里，
  // 才会同时命中 --db-row-sel 底色与 --db-muted-strong 文字色；单独一个自定义类量不到配色。
  selectedRow: '.db-object-list tbody tr.is-active .db-text-button',
  empty: '.db-empty-state',
  error: '.db-resource-error',
  badgeOk: '.db-resource-badge.is-ok',
  badgeWarn: '.db-resource-badge.is-warn',
  badgeError: '.db-resource-badge.is-error',
  badgeInfo: '.db-resource-badge.is-info',
  loading: '.db-empty-state[aria-busy]',
  warnNote: 'p.db-warning-note, aside.db-warning-note',
})

/** 夹具必须提供的节点（runner 注入后自检，缺节点直接判红，不静默跳过）。 */
export const FIXTURE_DOM = Object.freeze([
  PART.text, PART.pageTitle, PART.primary, PART.secondary, PART.ghost, PART.iconButton, PART.input,
  PART.tab, PART.tableHead, PART.tableRow, PART.selectedRow, PART.empty, PART.error,
  PART.badgeOk, PART.badgeWarn, PART.badgeError, PART.badgeInfo, PART.loading, PART.warnNote,
])

/** C 组：8 组关键对比度，均取自真实渲染（前景元素 vs 最近不透明祖先底色）。 */
const CONTRAST_PAIRS = Object.freeze([
  { id: 'm14-C1', selector: PART.text, label: '正文 on 面板', designRef: 'main-v2 L12/L10（--db-text on --db-panel）' },
  { id: 'm14-C2', selector: PART.empty, label: '次级文字 on 面板', designRef: 'main-v2 L12（--db-muted on --db-panel）' },
  { id: 'm14-C3', selector: PART.selectedRow, label: '行选中底上的次级强文字', designRef: 'main-v2 L11/L12（--db-muted-strong on --db-row-sel）' },
  { id: 'm14-C4', selector: PART.primary, label: '主按钮文字 on 强调底', designRef: 'main-v2 L14（--db-on-accent on --db-accent）' },
  { id: 'm14-C5', selector: PART.badgeOk, label: '成功徽标', designRef: 'theme-tokens --db-ok + color-mix(--db-ok, --db-panel)' },
  { id: 'm14-C6', selector: PART.badgeWarn, label: '警告徽标', designRef: 'theme-tokens --db-warn + color-mix(--db-warn, --db-panel)' },
  { id: 'm14-C7', selector: PART.badgeError, label: '错误徽标', designRef: 'theme-tokens --db-error + color-mix(--db-error, --db-panel)' },
  { id: 'm14-C8', selector: PART.badgeInfo, label: '信息徽标', designRef: 'theme-tokens --db-info + color-mix(--db-info, --db-panel)' },
])

/** 每个 check 的变异验证方案：改坏 → 期望哪条变红。与 MUTATION_SPECS 一一对应，20/20 已落刀。 */
const MUTATION_PLAN = Object.freeze({
  'm14-V1': '把 --db-row-head 27→33（.db-grid th 高度取该 token）→ V1 表头高不符',
  'm14-V2': '把按钮基础件高度 +3（主/次按钮 25→28）→ V2 高度不符',
  'm14-V3': '把图标按钮圆角 var(--db-radius-control) 改 8 → V3 红',
  'm14-V4': '把主按钮 padding:0 8px 改 0 7px → V4 红',
  'm14-V5': '把空态固定 40px 宽 + 文本不换行并裁切 → dx>1，V5 红',
  'm14-V6': '删掉深色块里的 --db-info → 仅浅色键集合多一项，V6 红',
  'm14-C1': '把浅色 --db-text 调成 #8A968F（2.99:1）→ C1 红',
  'm14-C2': '把浅色 --db-muted 调成 #9AA79F（2.43:1）→ C2 红',
  'm14-C3': '把选中行次级强文字改成 --db-row-sel（与底色同值）→ C3 红',
  'm14-C4': '把主按钮文字改成 --db-accent（与强调底同值）→ C4 红',
  'm14-C5': '把成功徽标文字改成 --db-panel（贴近底色）→ C5 红',
  'm14-C6': '把警告徽标文字改成 --db-panel（贴近底色）→ C6 红',
  'm14-C7': '把错误徽标文字改成 --db-panel（贴近底色）→ C7 红',
  'm14-C8': '把信息徽标文字改成 --db-panel（贴近底色）→ C8 红',
  'm14-C9': '把块级告警条左边框 2px 改 1px → C9 红',
  'm14-F1': '把空态文字色写成深色专属取值 #FFFFFF → 浅色下命中跨主题残留，F1 红',
  'm14-F2': '把 Esc 键名判断改错（EscapeKey）→ 弹窗不关闭，F2 红',
  'm14-F3': '把 loading 态的 aria-busy 恒设为 undefined → 加载态节点消失，F3 红',
  'm14-I1': '把全局 focus-visible 轮廓改成 outline:none → I1 红',
  'm14-I2': '把 reduced-motion 下的 ::before animation:none 改回 db-spin → I2 红',
})

/**
 * 可直接落刀的具体变异点：runner 的 --mutate 只跑带 mutate 的断言，其余留在 UNVERIFIED 桶。
 * 本轮补齐 20/20，刀一律落在「决定该读数的实现」上，按读数类型分三类：
 * - 几何/字号（V1/V2/V3）：读数来自 computed style 或 rect → 刀落在消费 token 的规则或 token 本身；
 * - 对比度（C1–C8）：读数来自前景色 vs 最近不透明祖先底色 → 刀落在该件的颜色声明。
 *   不能落在 --db-warn-tint 这类「同时决定期望值与实测值」的 token 上：改了会两边一起动，断言照样绿；
 * - 结构/交互（F1/F2/F3/I1/I2、V5/V6/C9）：刀落在 TSX/TS 真实分支或规则声明上。
 * V5 是「无溢出」护栏，靠给空态加固定窄宽 + nowrap + overflow:hidden 造出真实内容溢出，
 * 不是改命令或翻已 display:none 的可见性。
 * file 必须是夹具真正加载的运行时产物：style.css / theme.css，或夹具直接 import 的 .ts(x)。
 */
const MUTATION_SPECS = Object.freeze({
  'm14-V1': {
    file: 'src/client/style.css',
    find: `--db-row-head:${UI.grid.head}px`,
    replace: `--db-row-head:${UI.grid.head + 6}px`,
    description: `表头 token ${UI.grid.head}→${UI.grid.head + 6}（.db-grid th 的 height 取该 token）→ V1 表头高 ${UI.grid.head + 6}≠${UI.grid.head}`,
  },
  'm14-V2': {
    file: 'src/client/style.css',
    find: 'min-height:var(--db-control-height);height:var(--db-control-height);line-height:1.4',
    replace: 'min-height:calc(var(--db-control-height) + 3px);height:calc(var(--db-control-height) + 3px);line-height:1.4',
    description: '按钮基础件高度 +3（主/次按钮 25→28、窄屏 24→27）→ V2 高度不符',
  },
  'm14-V3': {
    file: 'src/client/style.css',
    find: '.db-workbench .db-icon-button{width:25px;height:25px;border-radius:var(--db-radius-control)',
    replace: '.db-workbench .db-icon-button{width:25px;height:25px;border-radius:8px',
    description: '图标按钮圆角 3→8 → V3 圆角不符',
  },
  'm14-V4': {
    file: 'src/client/style.css',
    find: '.db-workbench .db-danger-button{display:inline-flex;align-items:center;gap:4px;border-style:solid;min-height:var(--db-control-height);height:var(--db-control-height);line-height:1.4;padding:0 8px;',
    replace: '.db-workbench .db-danger-button{display:inline-flex;align-items:center;gap:4px;border-style:solid;min-height:var(--db-control-height);height:var(--db-control-height);line-height:1.4;padding:0 7px;',
    description: '把主按钮 padding:0 8px 改 0 7px（7 不在设计稿 .btn 的 {0,4,8}）→ V4 红',
  },
  'm14-V5': {
    file: 'src/client/style.css',
    find: '.db-empty-state{display:flex;align-items:center;gap:9px;flex-wrap:wrap;min-height:28px;padding:10px;',
    replace: '.db-empty-state{display:flex;align-items:center;gap:9px;flex-wrap:wrap;width:40px;white-space:nowrap;overflow:hidden;min-height:28px;padding:10px;',
    description: '空态压到 40px 宽 + 文本不换行并裁切 → 内容溢出 dx>1，V5 红',
  },
  'm14-V6': {
    file: 'src/client/theme.css',
    find: '--db-info:#79BCF2;',
    replace: '',
    description: '删掉深色 token 块里的 --db-info → 仅浅色键集合多一项，V6 红',
  },
  'm14-C1': {
    file: 'src/client/workspace/parts/theme/theme-tokens.ts',
    find: "'--db-text': '#283546'",
    replace: "'--db-text': '#8A968F'",
    description: '浅色 --db-text 调成 #8A968F（对面板 2.99:1）→ C1 红',
  },
  'm14-C2': {
    file: 'src/client/workspace/parts/theme/theme-tokens.ts',
    find: "'--db-muted': '#5F6B78'",
    replace: "'--db-muted': '#9AA79F'",
    description: '浅色 --db-muted 调成 #9AA79F（对面板 2.43:1）→ C2 红',
  },
  'm14-C3': {
    file: 'src/client/style.css',
    find: '.db-object-list tbody tr.is-active .db-text-button{color:var(--db-muted-strong)}',
    replace: '.db-object-list tbody tr.is-active .db-text-button{color:var(--db-row-sel)}',
    description: '选中行文字改用行选中底色（同值）→ C3 对比度 1.00',
  },
  'm14-C4': {
    file: 'src/client/style.css',
    find: '.db-workbench .db-primary{background:var(--db-accent);border-color:var(--db-accent);color:var(--db-on-accent)',
    replace: '.db-workbench .db-primary{background:var(--db-accent);border-color:var(--db-accent);color:var(--db-accent)',
    description: '主按钮文字改用强调底色（同值）→ C4 对比度 1.00',
  },
  'm14-C5': {
    file: 'src/client/style.css',
    find: '.db-resource-badge.is-ok{color:var(--db-ok);background:color-mix(in srgb,var(--db-ok) var(--db-state-mix),var(--db-panel))}',
    replace: '.db-resource-badge.is-ok{color:var(--db-panel);background:color-mix(in srgb,var(--db-ok) var(--db-state-mix),var(--db-panel))}',
    description: '成功徽标文字改用 --db-panel（贴近底色）→ C5 红',
  },
  'm14-C6': {
    file: 'src/client/style.css',
    find: '.db-resource-badge.is-warn{color:var(--db-warn);background:color-mix(in srgb,var(--db-warn) var(--db-state-mix),var(--db-panel))}',
    replace: '.db-resource-badge.is-warn{color:var(--db-panel);background:color-mix(in srgb,var(--db-warn) var(--db-state-mix),var(--db-panel))}',
    description: '警告徽标文字改用 --db-panel（贴近底色）→ C6 红',
  },
  'm14-C7': {
    file: 'src/client/style.css',
    find: '.db-resource-badge.is-error{color:var(--db-error);background:color-mix(in srgb,var(--db-error) var(--db-state-mix),var(--db-panel))}',
    replace: '.db-resource-badge.is-error{color:var(--db-panel);background:color-mix(in srgb,var(--db-error) var(--db-state-mix),var(--db-panel))}',
    description: '错误徽标文字改用 --db-panel（贴近底色）→ C7 红',
  },
  'm14-C8': {
    file: 'src/client/style.css',
    find: '.db-resource-badge.is-info{color:var(--db-info);background:color-mix(in srgb,var(--db-info) var(--db-state-mix),var(--db-panel))}',
    replace: '.db-resource-badge.is-info{color:var(--db-panel);background:color-mix(in srgb,var(--db-info) var(--db-state-mix),var(--db-panel))}',
    description: '信息徽标文字改用 --db-panel（贴近底色）→ C8 红',
  },
  'm14-C9': {
    file: 'src/client/style.css',
    find: 'border:1px solid var(--db-warn);border-left-width:2px;background:var(--db-warn-tint)}',
    replace: 'border:1px solid var(--db-warn);border-left-width:1px;background:var(--db-warn-tint)}',
    description: '块级告警条左侧指示条 2px→1px → C9 左边框不符',
  },
  'm14-F1': {
    file: 'src/client/style.css',
    find: '.db-workbench .db-dialect{color:var(--db-muted);font-weight:400}',
    replace: '.db-workbench .db-dialect{color:#FFFFFF;font-weight:400}',
    description: '空态/方言共用的文字色写成深色专属值 #FFFFFF → 浅色下命中跨主题残留，F1 红',
  },
  'm14-F2': {
    file: 'src/client/workspace/parts/overlay/dialog.ts',
    find: "if(event.key==='Escape'){",
    replace: "if(event.key==='EscapeKey'){",
    description: 'Esc 键名判断改错（永不命中）→ 弹窗不关闭，F2 红',
  },
  'm14-F3': {
    file: 'src/client/workspace/parts/feedback/empty-state.tsx',
    find: 'aria-busy={loading||undefined}',
    replace: 'aria-busy={undefined}',
    description: '加载态不再输出 aria-busy → .db-empty-state[aria-busy] 节点消失，F3 红',
  },
  'm14-I1': {
    file: 'src/client/style.css',
    find: ':where(.db-workbench) :where(button):focus-visible,:where(.db-workbench) :where(input):focus-visible,:where(.db-workbench) :where(select):focus-visible{outline:2px solid var(--db-accent);outline-offset:2px}',
    replace: ':where(.db-workbench) :where(button):focus-visible,:where(.db-workbench) :where(input):focus-visible,:where(.db-workbench) :where(select):focus-visible{outline:none;outline-offset:2px}',
    description: '全局焦点环 outline:none（夹具内无其他焦点环来源）→ I1 红',
  },
  'm14-I2': {
    file: 'src/client/style.css',
    find: '@media(prefers-reduced-motion:reduce){.db-workbench .db-empty-state[aria-busy]::before,.db-workbench pre.db-cell-detail[aria-busy]::before{animation:none}}',
    replace: '@media(prefers-reduced-motion:reduce){.db-workbench .db-empty-state[aria-busy]::before,.db-workbench pre.db-cell-detail[aria-busy]::before{animation:db-spin .9s linear infinite}}',
    description: '降级模式下把加载转圈动画放回来（animation-name 非 none、时长 .9s）→ I2 红',
  },
})

/**
 * 读取 CSSOM 里浅色/深色两份 token 声明，返回 { light, dark } 两份「变量名 → 原值」。
 * 跨源样式表读不到 cssRules，按浏览器边界跳过（不是吞错）。
 */
const READ_TOKEN_RULES = () => {
  const collect = (isDark) => {
    const out = {}
    for (const sheet of document.styleSheets) {
      let rules
      try {
        rules = [...sheet.cssRules]
      } catch {
        continue
      }
      for (const rule of rules) {
        const selector = rule.selectorText || ''
        if (!selector.includes('.db-workbench')) continue
        // 只采集生成器产出的 token 块（theme.css 的 :where(...)）：分片里的几何 token 只声明一次，
        // 若一并采集会被误判成「仅浅色声明的键」，V6 假红。
        if (!selector.trim().startsWith(':where(')) continue
        if (/dark/i.test(selector) !== isDark) continue
        for (const prop of [...rule.style]) if (prop.startsWith('--db-')) out[prop] = rule.style.getPropertyValue(prop).trim()
      }
    }
    return out
  }
  return { light: collect(false), dark: collect(true) }
}

/** 取首个可见实例的几何与样式；不存在返回 null，由调用方判红而不是静默通过。 */
const READ_PART = (selector, props) => {
  const el = [...document.querySelectorAll(selector)].find((node) => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
  if (!el) return null
  const style = getComputedStyle(el)
  const rect = el.getBoundingClientRect()
  const picked = {}
  for (const prop of props) picked[prop] = style.getPropertyValue(prop)
  return {
    width: rect.width,
    height: rect.height,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    style: picked,
  }
}

/**
 * 前景色 vs 最近不透明祖先底色的 WCAG 对比度。
 * 解析/亮度/比值全部来自 scripts/lib/color.mjs —— 这里不留第二份实现。
 */
const READ_CONTRAST = contrastEvaluator()

/** 断言封装：runner 负责汇总与退出码，这里只给出 { expected, actual, pass }。 */
function assertion(id, dim, designRef, expected, run) {
  return { id, dim, designRef, mutation: MUTATION_PLAN[id], mutate: MUTATION_SPECS[id], expected, run }
}

function ok(actual, pass) {
  return { actual, pass }
}

const checks = [
  assertion('m14-V1', 'layout', 'main-v2 L24（--h-ctl:25 / --h-rhead:27）L25（--row-grid:23）L238；narrow-v2 L21/L22；spec-v2 L104/L105/L214；页级标题目标值缺失见 DESIGN-GAP-D21，仅保留比值护栏 ≥1.33（16/12）', '正文 12–13px；控件 25（窄屏 24）；表行 23；表头 27；页级标题/正文 ≥1.33（目标值记 DESIGN-GAP-D21，不判绿红）', async (ctx) => {
    const controlHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.controlHeightNarrow : SCALE.controlHeight
    const facts = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return { fontSize: parseFloat(style.fontSize), fontWeight: Number(style.fontWeight), height: el.getBoundingClientRect().height }
      }
      const root = document.querySelector(selectors.root)
      const token = (name) => (root ? getComputedStyle(root).getPropertyValue(name).trim() : '')
      return {
        body: read(selectors.text),
        title: read(selectors.pageTitle),
        input: read(selectors.input),
        row: read(selectors.tableRow),
        head: read(selectors.tableHead),
        tokens: { control: token('--db-control-height'), row: token('--db-row-height'), head: token('--db-row-head'), tab: token('--db-tab-height') },
      }
    }, PART)
    const problems = []
    if (!facts.body) problems.push('缺正文样本节点')
    else if (facts.body.fontSize < SCALE.bodyFontMin || facts.body.fontSize > SCALE.bodyFontMax) problems.push(`正文 ${facts.body.fontSize}px`)
    // 页级标题：设计稿未定义目标字号 → 只判比值护栏，不判具体值。
    const ratio = facts.title && facts.body ? facts.title.fontSize / facts.body.fontSize : null
    if (ratio === null) problems.push('缺节点，无法计算页级标题/正文比值')
    else if (ratio < SCALE.titleBodyRatioMin) problems.push(`页级标题/正文 ${ratio.toFixed(3)} < ${SCALE.titleBodyRatioMin}`)
    const designGaps = [facts.title
      ? `DESIGN-GAP-D21 页级标题：设计稿未定义该元素目标字号（12.5 属面板标题/品牌名，不复用）；实现现值 ${facts.title.fontSize}px/${facts.title.fontWeight}，仅记缺口，不判绿红`
      : 'DESIGN-GAP-D21 页级标题：缺 .db-resource-heading h3，无法记录实现现值']
    if (!facts.input) problems.push('缺输入节点')
    else if (Math.round(facts.input.height) !== controlHeight) problems.push(`控件高 ${facts.input.height}px≠${controlHeight}`)
    if (!facts.row) problems.push('缺表行节点')
    else if (Math.round(facts.row.height) !== SCALE.tableRow) problems.push(`表行高 ${facts.row.height}px≠${SCALE.tableRow}`)
    if (!facts.head) problems.push('缺表头节点')
    else if (Math.round(facts.head.height) !== SCALE.tableHead) problems.push(`表头高 ${facts.head.height}px≠${SCALE.tableHead}`)
    const tokenText = `token 控件${facts.tokens.control}/行${facts.tokens.row}/表头${facts.tokens.head}/页签${facts.tokens.tab}`
    return {
      actual: `${problems.length ? problems.join('；') : '可判项全部命中'}（${tokenText}；标题/正文比 ${ratio === null ? '不可算' : ratio.toFixed(3)}）`,
      pass: problems.length === 0,
      // designGaps 由 runner 单独列示：不计入 pass、不计入 FAIL，也不能顶替绿（E §0 词汇表之外的 DESIGN-GAP 桶）。
      designGaps,
    }
  }),

  assertion('m14-V2', 'layout', 'main-v2 L144（.btn = --h-ctl 25）L79（.ghost-btn 24）L81（.icon-btn 25）L24（--h-tab:26）；narrow-v2 L21（--h-ctl:24）；spec-v2 L103/L212/L213', '主按钮 25（窄屏 24）；次按钮 25（窄屏 24）；ghost 24；图标按钮 25（窄屏 24）；输入 25（窄屏 24）；页签 26', async (ctx) => {
    const controlHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.controlHeightNarrow : SCALE.controlHeight
    const iconHeight = ctx.viewport.width <= NARROW_MAX_WIDTH ? SCALE.iconButtonNarrow : SCALE.iconButton
    const heights = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        return el ? Math.round(el.getBoundingClientRect().height * 100) / 100 : null
      }
      return {
        primary: read(selectors.primary),
        secondary: read(selectors.secondary),
        ghost: read(selectors.ghost),
        iconButton: read(selectors.iconButton),
        input: read(selectors.input),
        tab: read(selectors.tab),
      }
    }, PART)
    const expected = { primary: controlHeight, secondary: controlHeight, ghost: SCALE.ghostButton, iconButton: iconHeight, input: controlHeight, tab: SCALE.tabHeight }
    const offenders = Object.entries(heights).filter(([key, value]) => value !== expected[key]).map(([key, value]) => `${key} ${value}≠${expected[key]}`)
    return ok(offenders.length ? offenders.join('；') : JSON.stringify(heights), offenders.length === 0)
  }),

  assertion('m14-V3', 'layout', 'main-v2 L27（--r:3 / --r-float:2 / --r-board:6）+ L49；页签圆角未定义见 DESIGN-GAP', '主按钮/次按钮/图标按钮/输入圆角 3；页签方角单列 DESIGN-GAP（浮层 2 与面板 6 无基础件夹具，归 m04 浮层断言）', async (ctx) => {
    const radii = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        return el ? parseFloat(getComputedStyle(el).borderTopLeftRadius) : null
      }
      return { primary: read(selectors.primary), secondary: read(selectors.secondary), iconButton: read(selectors.iconButton), input: read(selectors.input), tab: read(selectors.tab) }
    }, PART)
    // 页签不并入控件圆角：设计稿只对按钮/输入给了 --db-radius-control，页签是方角。
    const tabRadius = radii.tab
    delete radii.tab
    const offenders = Object.entries(radii).filter(([, value]) => value !== RADIUS.control).map(([key, value]) => `${key} ${value}`)
    return {
      actual: offenders.length ? offenders.join('；') : JSON.stringify(radii),
      pass: offenders.length === 0,
      designGaps: [`DESIGN-GAP 页签圆角：设计稿未定义页签圆角取值，实现方角（${tabRadius}px）保留，不按控件 3px 判红`],
    }
  }),

  assertion('m14-V4', 'layout', 'main-v2 同件声明（.btn L148 `padding:0 8px;gap:4px` / .rs-body L405 `padding:10px;gap:9px` / .badge L277 `padding:0 4px`）；裸 0 与 0px 同为合法设计值；独立输入件无设计出处已从本组移出；E §15 V4「4 的倍数」作废', '实测 padding/gap 必须出现在设计稿同件选择器的间距声明里（裸 0 计入设计值）；设计稿未声明该件间距记红；独立输入件不在本组（设计三稿无出处，见 DESIGN-GAP 留痕）', async (ctx) => {
    const rules = await designRules()
    const spacing = await ctx.page.evaluate((selectors) => {
      const read = (key, selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return {
          key,
          selector,
          padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((v) => parseFloat(v) || 0),
          gap: parseFloat(style.rowGap) || 0,
          columnGap: parseFloat(style.columnGap) || 0,
        }
      }
      return [
        read('primary', selectors.primary),
        read('empty', selectors.empty),
        read('badgeOk', selectors.badgeOk),
      ].filter(Boolean)
    }, PART)
    const byKey = new Map(spacing.map((item) => [item.key, item]))
    const lines = []
    let failed = 0
    for (const [key, counterparts] of Object.entries(DESIGN_COUNTERPARTS)) {
      const item = byKey.get(key)
      if (!item) {
        failed += 1
        lines.push(`${PART[key]} 取不到可见节点`)
        continue
      }
      const { values } = designSpacingValues(rules, counterparts)
      if (!values.size) {
        failed += 1
        lines.push(`${item.selector} 设计稿未声明该件间距（${counterparts.join(' ')}）`)
        continue
      }
      const design = [...values].sort((a, b) => a - b).join('/')
      const measured = [...new Set([...item.padding, item.gap, item.columnGap].map((v) => Math.round(v)))].sort((a, b) => a - b)
      const missing = measured.filter((v) => !values.has(v))
      if (missing.length) {
        failed += 1
        lines.push(`${item.selector} 设计 ${design} ⊉ 实测 ${measured.join('/')}（缺 ${missing.join('/')}）`)
      } else {
        lines.push(`${item.selector} 设计 ${design} ⊇ 实测 ${measured.join('/')}`)
      }
    }
    return {
      actual: lines.join('；'),
      pass: failed === 0,
      // 输入件作废留痕：不计入本组判据，也不顶替绿（DESIGN-GAP 桶单列）。
      designGaps: ['DESIGN-GAP 独立输入控件间距：设计三稿（main-v2 / narrow-v2 / spec-v2）无该独立控件的间距定义，该项已从 V4 移出并作废留痕，实现现值 0/8，无设计依据'],
    }
  }),

  assertion('m14-V5', 'layout', 'R-M01/R-M03/R-M04 判据（575 基础件不换行）', '各档视口下基础件无横向/纵向溢出（575 为主战场）', async (ctx) => {
    const overflow = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        if (style.visibility !== 'visible' || style.display === 'none' || (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null
        return { selector, dx: el.scrollWidth - el.clientWidth, dy: el.scrollHeight - el.clientHeight }
      }
      // 不过滤 null：四件缺一即红，不能用空数组伪造“无溢出”。
      return { primary: read(selectors.primary), input: read(selectors.input), badgeOk: read(selectors.badgeOk), empty: read(selectors.empty) }
    }, PART)
    return summarizeVisibleOverflow(overflow, { primary: PART.primary, input: PART.input, badgeOk: PART.badgeOk, empty: PART.empty })
  }),

  assertion('m14-V6', 'color', 'theme-tokens.ts（shared + light/dark 一一对应）', '浅色与深色 token 键集合完全一致', async (ctx) => {
    const rules = await ctx.page.evaluate(READ_TOKEN_RULES)
    const light = Object.keys(rules.light).sort()
    const dark = Object.keys(rules.dark).sort()
    const onlyLight = light.filter((key) => !dark.includes(key))
    const onlyDark = dark.filter((key) => !light.includes(key))
    const empty = light.length === 0 || dark.length === 0
    const pass = !empty && onlyLight.length === 0 && onlyDark.length === 0
    return ok(empty ? '未从 CSSOM 读到 token 规则' : `light ${light.length} / dark ${dark.length}；仅浅色 ${onlyLight.join(',') || '无'}；仅深色 ${onlyDark.join(',') || '无'}`, pass)
  }),

  ...CONTRAST_PAIRS.map((pair) => assertion(pair.id, 'color', pair.designRef, `${pair.label} 对比度 ≥${CONTRAST_MIN}`, async (ctx) => {
    const sample = await ctx.page.evaluate(READ_CONTRAST, pair.selector)
    if (!sample || !Number.isFinite(sample.ratio)) return ok(`缺节点或颜色不可解析 ${pair.selector}`, false)
    return ok(`${sample.ratio.toFixed(2)}（${pair.selector}，字 ${sample.foreground} / 底 ${sample.background}）`, sample.ratio >= CONTRAST_MIN)
  })),

  assertion('m14-C9', 'color', '跨模块共有判据（m08-C2 / m13-V3 同一实现，落在 m14-37 分片）：底色 --db-warn-tint、边色 --db-warn（main-v2 L16 浅色 / L38 深色；warn 底用法 spec-v2 L519），边线 1px（main-v2 L190 / L425 1px 琥珀描边），左侧指示条 2px（m13 V3 定稿）', '块级告警条：底色 = --db-warn-tint 解析值；上/右/下 1px solid --db-warn；左边框 2px', async (ctx) => {
    const picked = await ctx.page.evaluate((selector) => {
      const el = [...document.querySelectorAll(selector)].find((node) => {
        const rect = node.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      if (!el) return null
      const root = document.querySelector('.db-workbench')
      const probe = document.createElement('span')
      document.body.appendChild(probe)
      // 用探针把 token 原值解析成浏览器归一化后的 rgb()，再与 computed 值同格式比较。
      const resolve = (value) => {
        probe.style.color = value
        return getComputedStyle(probe).color
      }
      const token = (name) => (root ? getComputedStyle(root).getPropertyValue(name).trim() : '')
      const style = getComputedStyle(el)
      const facts = {
        tag: el.tagName.toLowerCase(),
        background: style.backgroundColor,
        expectedBackground: resolve(token('--db-warn-tint')),
        borderTop: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
        expectedBorder: `1px solid ${resolve(token('--db-warn'))}`,
        borderLeftWidth: style.borderLeftWidth,
        borderRightWidth: style.borderRightWidth,
        borderBottomWidth: style.borderBottomWidth,
      }
      probe.remove()
      return facts
    }, PART.warnNote)
    if (!picked) return ok(`缺节点 ${PART.warnNote}`, false)
    const offenders = []
    if (picked.background !== picked.expectedBackground) offenders.push(`底色 ${picked.background}≠${picked.expectedBackground}`)
    if (picked.borderTop !== picked.expectedBorder) offenders.push(`上边框 ${picked.borderTop}≠${picked.expectedBorder}`)
    if (picked.borderLeftWidth !== '2px') offenders.push(`左边框 ${picked.borderLeftWidth}≠2px`)
    if (picked.borderRightWidth !== '1px' || picked.borderBottomWidth !== '1px') offenders.push(`右/下边框 ${picked.borderRightWidth}/${picked.borderBottomWidth}≠1px`)
    return ok(offenders.length ? offenders.join('；') : `${picked.tag} 底色与四边描边全部命中`, offenders.length === 0)
  }),

  assertion('m14-F1', 'function', 'F1 主题切换无残留旧色', '任一主题下基础件都不得出现「只属于另一主题」的 token 取值', async (ctx) => {
    // 两段 evaluate：token 规则先在页面侧读出，再作为入参传回页面侧比较，避免跨上下文引用。
    const rules = await ctx.page.evaluate(READ_TOKEN_RULES)
    const residue = await ctx.page.evaluate(({ selectors, tokens }) => {
      const probe = document.createElement('span')
      document.body.appendChild(probe)
      const toRgb = (value) => {
        probe.style.color = value
        return getComputedStyle(probe).color
      }
      const other = {}
      for (const scheme of ['light', 'dark']) {
        const currentValues = new Set(Object.values(tokens[scheme]))
        const opposite = scheme === 'light' ? tokens.dark : tokens.light
        other[scheme] = new Set(Object.values(opposite).filter((value) => !currentValues.has(value)).map(toRgb))
      }
      const active = document.querySelector('.db-workbench')?.getAttribute('data-db-scheme') === 'dark' ? 'dark' : 'light'
      const forbidden = other[active]
      const offenders = []
      for (const selector of [selectors.empty, selectors.error, selectors.badgeOk, selectors.secondary, selectors.text]) {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) continue
        const style = getComputedStyle(el)
        for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
          const value = style.getPropertyValue(prop)
          if (forbidden.has(value)) offenders.push(`${active}/${selector} ${prop}=${value}`)
        }
      }
      probe.remove()
      return offenders
    }, { selectors: PART, tokens: rules })
    const empty = Object.keys(rules.light).length === 0 || Object.keys(rules.dark).length === 0
    if (empty) return ok('未从 CSSOM 读到 token 规则', false)
    return ok(residue.length ? residue.join('；') : '无跨主题残留取值', residue.length === 0)
  }),

  assertion('m14-F2', 'function', 'E §15 F2（灯箱/弹窗 Esc 关闭）', '打开弹窗后按 Esc，弹窗消失', async (ctx) => {
    await ctx.page.click('.db-base-dialog-open')
    const opened = await ctx.page.locator('.db-dialog, [role=dialog]').count()
    await ctx.page.keyboard.press('Escape')
    const closed = await ctx.page.locator('.db-dialog, [role=dialog]').count()
    return ok(`打开后 ${opened} 个，Esc 后 ${closed} 个`, opened > 0 && closed === 0)
  }),

  assertion('m14-F3', 'function', 'E §15 F3（空/加载/错误/正常四态形态互异）', '四种状态节点各自存在且形态可区分', async (ctx) => {
    const states = await ctx.page.evaluate((selectors) => {
      const read = (selector) => {
        const el = [...document.querySelectorAll(selector)].find((node) => {
          const rect = node.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
        if (!el) return null
        const style = getComputedStyle(el)
        return { role: el.getAttribute('role') || '', ariaBusy: el.getAttribute('aria-busy') || '', background: style.backgroundColor, border: style.borderTopWidth }
      }
      return { empty: read(selectors.empty), loading: read(selectors.loading), error: read(selectors.error), normal: read(selectors.text) }
    }, PART)
    const missing = Object.entries(states).filter(([, value]) => !value).map(([key]) => key)
    const loadingFlagged = states.loading?.ariaBusy === 'true' && states.loading?.role === 'status'
    const errorAlert = states.error?.role === 'alert'
    const distinct = new Set([states.empty?.background, states.loading?.background, states.error?.background, states.normal?.background]).size > 1
    const pass = missing.length === 0 && loadingFlagged && errorAlert && distinct
    return ok(`缺 ${missing.join(',') || '无'}；loading aria-busy/role=${states.loading?.ariaBusy}/${states.loading?.role}；error role=${states.error?.role}；底色档数 ${new Set([states.empty?.background, states.loading?.background, states.error?.background, states.normal?.background]).size}`, pass)
  }),

  assertion('m14-I1', 'interaction', 'E §15 I1（Tab 焦点环可见）', 'Tab 落到基础件后 outline 可见且宽度 ≥2px', async (ctx) => {
    await ctx.page.focus('body')
    for (let step = 0; step < 12; step++) {
      await ctx.page.keyboard.press('Tab')
      const hit = await ctx.page.evaluate(() => {
        const el = document.activeElement
        if (!el || el === document.body) return null
        const style = getComputedStyle(el)
        return { selector: el.className || el.tagName, outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) || 0, boxShadow: style.boxShadow }
      })
      if (!hit) continue
      const visible = (hit.outlineStyle !== 'none' && hit.outlineWidth >= 2) || (hit.boxShadow !== 'none' && hit.boxShadow !== '')
      if (visible) return ok(`${hit.selector} outline ${hit.outlineWidth}px ${hit.outlineStyle}`, true)
    }
    return ok('12 次 Tab 内未命中可见焦点环', false)
  }),

  assertion('m14-I2', 'interaction', 'E §15 I2（prefers-reduced-motion 动效降级）', '降级模式下加载动效时长 0s 或 animation-name: none', async (ctx) => {
    await ctx.page.emulateMedia({ reducedMotion: 'reduce' })
    const motion = await ctx.page.evaluate((selector) => {
      const el = [...document.querySelectorAll(selector)].find((node) => {
        const rect = node.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      if (!el) return null
      const style = getComputedStyle(el, '::before')
      return { name: style.animationName, duration: parseFloat(style.animationDuration) || 0, transition: parseFloat(style.transitionDuration) || 0 }
    }, PART.loading)
    await ctx.page.emulateMedia({ reducedMotion: 'no-preference' })
    if (!motion) return ok(`缺节点 ${PART.loading}`, false)
    const pass = motion.name === 'none' || (motion.duration === 0 && motion.transition === 0)
    return ok(`animation=${motion.name} ${motion.duration}s，transition=${motion.transition}s`, pass)
  }),
]

/**
 * m14 最小挂载：20 条判据只关心「token + 基础件几何/颜色/交互」，不依赖工作台业务状态。
 * 因此不挂整页 WorkbenchShell，只把**产品真实组件**（Button/IconButton/EmptyState/ResourceError/
 * ResourceStatus/DbTable/DialogFrame）与真实 `style.css` 拼成一页，token 由 useWorkbenchTheme 注入。
 * 关掉的只有 CSS 过渡（避免采样到中间色），动画保留，I2 才能真测到 reduced-motion 降级。
 */
const BASE_PARTS_HTML = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
  + '<link rel="stylesheet" href="/fixture.css">'
  + '<style>html,body,#app{height:100%;margin:0}'
  + '*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important}</style>'
  + '</head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>'

const BASE_PARTS_SOURCE = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import './src/client/style.css'
import { Button, IconButton } from './src/client/workspace/parts/controls/button.tsx'
import { DialogFrame } from './src/client/workspace/parts/overlay/dialog-frame.tsx'
import { EmptyState } from './src/client/workspace/parts/feedback/empty-state.tsx'
import { ResourceError } from './src/client/workspace/parts/feedback/resource-error.tsx'
import { ResourceStatus } from './src/client/workspace/parts/feedback/resource-status.tsx'
import { DbTable } from './src/client/workspace/parts/layout/db-table.tsx'
import { useWorkbenchTheme } from './src/client/workspace/parts/theme/use-workbench-theme.ts'
import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

const rows = [{ id: 'a', name: '月度销售汇总' }, { id: 'b', name: '客户分层清单' }]

function App() {
  const theme = useWorkbenchTheme()
  const [dialog, setDialog] = useState(false)
  return (
    <div className="db-workbench" {...theme.attributes} style={theme.style} data-instance="main">
      <div className="db-task-strip">
        <div className="db-query-tabs">
          <div className="db-query-tab is-active"><button type="button" role="tab" aria-selected="true">查询</button></div>
          <div className="db-query-tab"><button type="button" role="tab" aria-selected="false">结构</button></div>
        </div>
      </div>
      <div className="db-main" style={{ padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div className="db-resource-heading">
          <div className="db-resource-title"><h3>验收样本库</h3></div>
          <ResourceStatus tone="ok">已连接</ResourceStatus>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Button variant="primary">新建查询</Button>
          <Button>取消</Button>
          <Button variant="text">更多</Button>
          <IconButton label="设置">*</IconButton>
          <input aria-label="搜索" placeholder="搜索" />
        </div>
        <p className="db-base-text-sample">正文样本：查询结果按日期倒序排列。</p>
        <p className="db-warning-note">结果未知：连接在等待响应时断开。</p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <ResourceStatus tone="ok">正常</ResourceStatus>
          <ResourceStatus tone="warn">警告</ResourceStatus>
          <ResourceStatus tone="error">失败</ResourceStatus>
          <ResourceStatus tone="info">信息</ResourceStatus>
        </div>
        <EmptyState>没有匹配的模板。</EmptyState>
        <EmptyState loading>正在加载…</EmptyState>
        <ResourceError message="读取模板失败：permission denied" />
        <DbTable columns={[{ key: 'name', title: '名称' }, { key: 'id', title: '编号' }]} rows={rows} rowKey={(row) => row.id} activeKey="a" />
        <table className="db-object-list">
          <tbody>
            <tr className="is-active"><td><button type="button" className="db-text-button db-base-selected-row">月度销售汇总</button></td></tr>
          </tbody>
        </table>
        <div>
          <Button className="db-base-dialog-open" onClick={() => setDialog(true)}>打开弹窗</Button>
        </div>
      </div>
      {dialog && <DialogFrame title="确认操作" ariaLabel="确认操作" close={() => setDialog(false)} footer={<Button onClick={() => setDialog(false)}>关闭</Button>}><p>弹窗内容</p></DialogFrame>}
    </div>
  )
}

window.__setTheme = (mode) => setWorkbenchTheme({ paletteId: 'mist-green', mode })
createRoot(document.getElementById('app')).render(<App />)
`

async function buildBasePartsFixture() {
  const [{ build }, { startFixtureServer }, fs, os, path] = await Promise.all([
    import('esbuild'),
    import('../lib/fixture-server.mjs'),
    import('node:fs/promises'),
    import('node:os'),
    import('node:path'),
  ])
  const root = path.resolve(import.meta.dirname, '..', '..')
  const outdir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-m14-fixture-'))
  await build({
    stdin: { resolveDir: root, sourcefile: 'm14-base-parts.tsx', loader: 'tsx', contents: BASE_PARTS_SOURCE },
    bundle: true,
    format: 'esm',
    outdir,
    entryNames: 'fixture',
    assetNames: 'fixture',
    logLevel: 'silent',
  })
  await fs.writeFile(path.join(outdir, 'index.html'), BASE_PARTS_HTML)
  const server = await startFixtureServer(outdir)
  const { port } = server.address()
  const url = `http://127.0.0.1:${port}/`
  let attached = null
  return {
    url,
    ready: '.db-workbench',
    attach(page) {
      attached = page
    },
    async setTheme(page, theme) {
      await page.evaluate((mode) => window.__setTheme(mode), theme === 'dark' ? 'dark' : 'light')
      await page.waitForFunction((mode) => {
        const host = document.querySelector('.db-workbench')
        return !!host && host.getAttribute('data-db-scheme') === mode
      }, theme === 'dark' ? 'dark' : 'light', { polling: 50, timeout: 4000 }).catch(() => {})
    },
    // 每条断言后整页复位：切换过的主题靠 localStorage 自动恢复，DOM 回到同一份初始态。
    async reset() {
      if (!attached) return
      await attached.goto(url, { waitUntil: 'load' })
      await attached.waitForSelector('.db-workbench', { timeout: 20000 })
      this.attach(attached)
    },
    async cleanup() {
      await new Promise((done) => server.close(done))
      await fs.rm(outdir, { recursive: true, force: true })
    },
  }
}

runModule(MODULE_ID, {
  regions: REGIONS,
  viewports: VIEWPORTS,
  themes: THEMES,
  fixture: { build: buildBasePartsFixture },
  fixtureDom: FIXTURE_DOM,
  checks,
})
