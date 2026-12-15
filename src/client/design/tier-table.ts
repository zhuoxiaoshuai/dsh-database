/**
 * 档位表（database 半边）：P8 批次 B6 建立，依据 `17-P7-定稿-2026-12-16.md` §4。
 *
 * 四条约定：
 * 1. 跨仓只靠 `TABLE_REVISION` 握手（R2-D9），不跨仓读文件；三仓必须同值。
 * 2. 表是几何与字号的唯一出处。渲染层只许写 `var(--db-*)` 或表里的数，
 *    裸字面量由 `test/tier-table.test.mjs` 的 L3 扫描加基线棘轮守住。
 * 3. `implSymbol` 只写变量名（`--db-h-ctl`），不写 `var(...)`：它要么落在
 *    `style.css:70` 的几何块，要么落在 `theme-tokens.ts` 的调色板（几何键 + 圆角）。
 *    两边都还没有的档位写 `null` 并在 `implNote` 写清「落到哪个文件、为什么现在指不到」。
 * 4. `frozenBy: 'user-ruling'` 的行是 2026-12-12 用户裁决冻结的字号，
 *    只能由用户重新裁决才能改值（`docs/…/16-P6-收敛裁决` §2），门禁侧一行不改。
 *
 * 本文件是纯常量（无 JSX、无运行时依赖、无 `document`）：`npm test` 用
 * `node --experimental-strip-types` 直接 import，`tsdown` 只在被组件引用时才打包。
 */

/** 三仓同一个字符串。改它等于「档位表换版」，必须同时改三仓与本文档。 */
export const TABLE_REVISION = '2026-12-16.2'

/** P7 §4 的 role 枚举（本次裁定 3 扩到含 `text` / `indicator` / `icon` / `tab-strip`）。 */
export type TierRole =
  | 'text'
  | 'control'
  | 'indicator'
  | 'icon'
  | 'row'
  | 'header'
  | 'tab-strip'

/** 描边只有两档：常规 0.5、强调 1。 */
export type TierStroke = 0.5 | 1

/** 冻结来源：`design` 本轮自定 / `gate-limit` 既有门禁限值或锚定值 / `user-ruling` 用户裁决值。 */
export type TierFrozenBy = 'design' | 'gate-limit' | 'user-ruling'

export type TierRow = {
  /** 表内唯一 id，对应 P7 §4 的 `tier id`。 */
  readonly tier: string
  readonly role: TierRole
  /** 字号（px）；`null` = 该档不写字号（继承或由容器决定）。 */
  readonly fontSize: number | null
  /** 行高（px）；`null` = 由内容或 `line-height:normal` 决定。 */
  readonly lineHeight: number | null
  /** 控件高 / 命中区高 / 行容器高（px）；`null` = 该档不占独立盒。 */
  readonly height: number | null
  /** 圆角（px），只取 `RADIUS_SCALE`。 */
  readonly radius: number | null
  readonly stroke: TierStroke | null
  /** 间距（px）：`gap` 与 `padding` 共用同一把尺。 */
  readonly gap: number | null
  /** 出处：文档章节 + 表格行；`[新定]` 或偏离现值的地方必须在这里写清。 */
  readonly sourceDoc: string
  /** 实现落点：`--db-*` 变量名，或 `null`（见 `implNote`）。空字符串不是合法值。 */
  readonly implSymbol: string | null
  readonly implNote?: string
  readonly frozenBy: TierFrozenBy
  /** 豁免条目 id（字号下限/圆角刻度之外的行必须挂一个）。 */
  readonly exceptionId?: string
  /** 仅等宽作用域可用（11px 不外溢到中文）。 */
  readonly monoOnly?: boolean
  /** 冻结行的 CSS 选择器（现值的取证位置）。 */
  readonly selector?: string
  /** 冻结值的声明位置（`file:line`）。 */
  readonly declaredIn?: string
  /** 冻结值在门禁脚本里的登记位置。 */
  readonly gateRef?: string
}

/** 表序即渲染与快照顺序；新增 role 必须同时进这里，否则分组会丢行。 */
export const ROLE_ORDER: readonly TierRole[] = [
  'text',
  'control',
  'indicator',
  'icon',
  'row',
  'header',
  'tab-strip',
]

/**
 * 门禁限值：取值必须与 `scripts/style-gate-metrics.mjs` 的 `STYLE_GATE_LIMITS`
 * 一致（本轮不改门禁，只在这里登记，供表内自洽断言用）。
 */
export const STYLE_GATE_LIMITS = Object.freeze({
  /** `scripts/style-gate-metrics.mjs:468`：交互候选不得高过 28。 */
  controlMaxHeight: 28,
  /** 命中区下限：可点控件 ≥24×24（P7 §4 三条不变量第二条）。 */
  hitMin: 24,
  /** 字号下限：正文/元信息都 ≥12，11 与 9.x 只在豁免作用域（D-11#2）。 */
  fontSizeMin: 12,
  /** `scripts/style-gate-metrics.mjs:473`：`table tbody tr` 上限。 */
  tableRowMaxHeight: 28,
  /** `scripts/style-gate-metrics.mjs:475`：表头上限，与 `table-header` 同值顶格。 */
  tableHeaderMaxHeight: 30,
})

/** 圆角只取这四档（宿主六档里的 4/8/12/16，20 与 28 保留但不新造第七个）。 */
export const RADIUS_SCALE: readonly number[] = [4, 8, 12, 16]

/** 描边只有这两档。 */
export const STROKE_SCALE: readonly TierStroke[] = [0.5, 1]

/** 16px 只许出现在这两个档（D-11#2：页标题与对话框标题）。 */
export const FONT_16_TIERS: readonly string[] = ['page-title', 'section-title']

/** 字号可低于 12 的豁免条目 id：等宽读数与 2026-12-12 冻结小字。 */
export const FONT_EXEMPTION_IDS: readonly string[] = ['DB-FONT-MONO-EXEMPT', 'DB-FONT-FROZEN']

/**
 * 整张档位表（扁平，P7 §4 行序，只留 database 有意义的行）。
 * 现值的偏差（`--db-h-ctl` 仍 26、`--db-rtab-height` 仍 35）留给 B5 改实现，
 * 表按定稿写目标值——表是 specs，不是现状快照。
 */
export const TIER_ROWS: readonly TierRow[] = [
  {
    tier: 'page-title',
    role: 'text',
    fontSize: 16,
    lineHeight: 24,
    height: null,
    radius: null,
    stroke: null,
    gap: 16,
    sourceDoc: '17-P7-定稿 §4 `title` 行：16 只给页标题与对话框标题（D-11#2）；'
      + '现 22/20/18/17 四处标题降到 16 属 A9 裁决范围',
    implSymbol: null,
    implNote: '`--db-font-title` 是 P7 §2.1 新定的键，B5 才落进 `style.css:70`；'
      + '现在标题字号散写在各组件的 `font-size` 上，没有可指的变量名',
    frozenBy: 'design',
  },
  {
    tier: 'section-title',
    role: 'text',
    fontSize: 14,
    lineHeight: 20,
    height: null,
    radius: null,
    stroke: null,
    gap: 12,
    sourceDoc: '17-P7-定稿 §4 `section` 行：表单分区、面板小节标题；沿用现 8 处 14px，只给名字',
    implSymbol: null,
    implNote: '`--db-font-section` 同样是 P7 §2.1 新定键，B5 未落地；'
      + '`.db-form-section-title` 现在写死 12px，改 14 归 B5',
    frozenBy: 'design',
  },
  {
    tier: 'body',
    role: 'text',
    fontSize: 13,
    lineHeight: 20,
    height: null,
    radius: null,
    stroke: null,
    gap: 8,
    sourceDoc: '17-P7-定稿 §4 `body` 行：按钮、菜单项、页签、提示、错误、空态、列表主文本',
    implSymbol: '--db-font-ui',
    implNote: '`style.css:70` 的 `--db-font-ui:13px` 已是目标值；逐处显式引用归 B5',
    frozenBy: 'design',
  },
  {
    tier: 'meta',
    role: 'text',
    fontSize: 12,
    lineHeight: 18,
    height: null,
    radius: null,
    stroke: null,
    gap: 6,
    sourceDoc: '17-P7-定稿 §4 `meta` 行：表头、行号、时间戳、计数、chip、kbd、tooltip；'
      + '12 由根继承面供给（D-12#12：根值不动）',
    implSymbol: null,
    implNote: '`--db-font-size:12px` 是根 `font:` 简写的继承面，不是「元信息」的语义名；'
      + '`--db-font-meta` 是 11px 的等宽读数档（见 `mono` 行），两者别混',
    frozenBy: 'design',
  },
  {
    tier: 'mono',
    role: 'text',
    fontSize: 11,
    lineHeight: 16,
    height: null,
    radius: null,
    stroke: null,
    gap: 6,
    sourceDoc: '17-P7-定稿 §4 `mono-num` 行：11 只给等宽读数与标识符，禁中文，'
      + '且必须落在门禁豁免作用域（`style-gate-metrics.mjs:444-448`）',
    implSymbol: '--db-font-meta',
    implNote: '`--db-font-meta:11px` 即本档；等宽之外的 11 一律违规（`monoOnly`）',
    frozenBy: 'gate-limit',
    exceptionId: 'DB-FONT-MONO-EXEMPT',
    monoOnly: true,
  },
  {
    tier: 'frozen-queries-version',
    role: 'text',
    fontSize: 9.5,
    lineHeight: null,
    height: null,
    radius: null,
    stroke: null,
    gap: null,
    sourceDoc: '17-P7-定稿 §4 `frozen-glyph` 行：2026-12-12 冻结值，本轮不改值、不吸收进字阶；'
      + '`main-v2#L104 .ver{font-size:9.5px}`、`narrow-v2#L95` 同值',
    implSymbol: null,
    implNote: '版本徽章字号是 `style.css:2255` 的字面 9.5px，不经 `--db-*` 变量；'
      + '改值只能由用户重新裁决',
    frozenBy: 'user-ruling',
    exceptionId: 'DB-FONT-FROZEN',
    selector: '.db-queries-version',
    declaredIn: 'src/client/style.css:2255',
    gateRef: 'scripts/style-gate-metrics.mjs:441',
  },
  {
    tier: 'frozen-conn-type',
    role: 'text',
    fontSize: 11,
    lineHeight: 12,
    height: null,
    radius: null,
    stroke: null,
    gap: null,
    sourceDoc: '17-P7-定稿 §4 `frozen-glyph` 行：2026-12-12 用户裁决「连接行只留类型名（≤10 字，11px）」',
    implSymbol: null,
    implNote: '`style.css:768` 的字面 11px，不经 `--db-*` 变量；改值只能由用户重新裁决',
    frozenBy: 'user-ruling',
    exceptionId: 'DB-FONT-FROZEN',
    selector: '.db-tree-conn-type',
    declaredIn: 'src/client/style.css:768',
    gateRef: 'scripts/style-gate-metrics.mjs:444',
  },
  {
    tier: 'frozen-tree-env',
    role: 'text',
    fontSize: 9,
    lineHeight: 12,
    height: null,
    radius: 4,
    stroke: null,
    gap: null,
    sourceDoc: '17-P7-定稿 §4 `frozen-glyph` 行 + §4 图元 G3：名称后环境角标 9px 徽标；'
      + '圆角取 `var(--dsw-radius-xs)`=4（原值 3 不在宿主六档内）',
    implSymbol: null,
    implNote: '`style.css:762` 的字面 9px；圆角 3 → 4 属 B5 的图元修正，不在这里改',
    frozenBy: 'user-ruling',
    exceptionId: 'DB-FONT-FROZEN',
    selector: '.db-tree-env',
    declaredIn: 'src/client/style.css:762',
    gateRef: 'scripts/style-gate-metrics.mjs:446',
  },
  {
    tier: 'frozen-shell-status',
    role: 'text',
    fontSize: 11,
    lineHeight: null,
    height: null,
    radius: null,
    stroke: null,
    gap: 10,
    sourceDoc: '17-P7-定稿 §4 `frozen-glyph` 行：状态栏读数 11px 元信息档（等宽数字、右对齐）',
    implSymbol: '--db-font-meta',
    implNote: '`style.css:562` 写的是 `font-size:var(--db-font-meta)`，解析后正是 11px；'
      + '变量改名会连带改本值，故门禁同时登记 `gateRef`',
    frozenBy: 'user-ruling',
    exceptionId: 'DB-FONT-FROZEN',
    selector: '.db-shell-status',
    declaredIn: 'src/client/style.css:562',
    gateRef: 'scripts/style-gate-metrics.mjs:448',
  },
  {
    tier: 'control',
    role: 'control',
    fontSize: 13,
    lineHeight: 20,
    height: 28,
    radius: 8,
    stroke: 0.5,
    gap: 8,
    sourceDoc: '17-P7-定稿 §4 `control` 行：按钮、输入、选择器、弹窗与表单控件；'
      + '`--db-h-ctl` 26 → 28（表 D、D-11#1），圆角 6 → 8（表 G、D-6#2）',
    implSymbol: '--db-h-ctl',
    implNote: '现 `--db-h-ctl:26px`、`--db-radius-control:6px`；改值归 B5，表按定稿记 28/8',
    frozenBy: 'design',
  },
  {
    tier: 'indicator',
    role: 'indicator',
    fontSize: 13,
    lineHeight: 18,
    height: 26,
    radius: 4,
    stroke: 0.5,
    gap: 6,
    sourceDoc: '17-P7-定稿 §4 `indicator` 行：单元格内输入、行内文字按钮、状态条；'
      + '与 `control` 不同 role，故 28/26 的 2px 差不触发 L1③（注 3）',
    implSymbol: '--db-h-inline',
    implNote: '`--db-h-inline:26px` 已是目标值；`--db-inline-height` 是它的别名键',
    frozenBy: 'design',
  },
  {
    tier: 'icon',
    role: 'icon',
    fontSize: null,
    lineHeight: null,
    height: 24,
    radius: 4,
    stroke: 0.5,
    gap: 6,
    sourceDoc: '17-P7-定稿 §4 `icon` 行：24×24 是命中区下限档，图标本身可小于 24',
    implSymbol: '--db-tree-icon',
    implNote: '`--db-tree-icon:17px` 是图标尺寸，24 是命中区下限；'
      + '两者同档不同量，别把变量值当命中区',
    frozenBy: 'design',
  },
  {
    tier: 'table-row',
    role: 'row',
    fontSize: 13,
    lineHeight: 20,
    height: 27,
    radius: null,
    stroke: 0.5,
    gap: 0,
    sourceDoc: '17-P7-定稿 §4 `row` 行：网格 `td`、结果列表；'
      + '与 `tableRowMaxHeight:28` 不同义（后者只扫 `table tbody tr`）',
    implSymbol: '--db-row-height',
    implNote: '`--db-row-height:27px` 已是目标值',
    frozenBy: 'design',
  },
  {
    tier: 'table-header',
    role: 'header',
    fontSize: 12,
    lineHeight: 18,
    height: 30,
    radius: null,
    stroke: 0.5,
    gap: 0,
    sourceDoc: '17-P7-定稿 §4 `header` 行：与 `tableHeaderMaxHeight:30` 同值顶格，零余量'
      + '（P7 未解决项 5：是否留 1px 余量要真机决定）',
    implSymbol: '--db-row-head',
    implNote: '`--db-row-head:30px`；双行表头另有 `--db-row-head-comment`(38)',
    frozenBy: 'gate-limit',
  },
  {
    tier: 'tree-row',
    role: 'row',
    fontSize: 13,
    lineHeight: 20,
    height: 28,
    radius: 4,
    stroke: 0.5,
    gap: 8,
    sourceDoc: '17-P7-定稿 §4 `row-tree` 行：树 / 列表行 28，展开行内控件取 26',
    implSymbol: null,
    implNote: '树行高由 `.db-conn-tree` 一族的 `padding` 与行内盒撑出，'
      + '未单列 `--db-*` 键；要单列得先在设计侧登记新键',
    frozenBy: 'design',
  },
  {
    tier: 'tab-strip',
    role: 'tab-strip',
    fontSize: 13,
    lineHeight: 20,
    height: 38,
    radius: null,
    stroke: 1,
    gap: 2,
    sourceDoc: '17-P7-定稿 §4 `tab-strip` 行〔结构豁免〕R1-C3：页签/页头/工具栏不受控件 28 封顶',
    implSymbol: '--db-tab-height',
    implNote: '`--db-tab-height:38px`；页签类元素必须复用既有类名，'
      + '新起类名又带 `[role=tab]` 会被 `controlMaxHeight` 抓住（注 2）',
    frozenBy: 'design',
  },
  {
    tier: 'result-tab',
    role: 'tab-strip',
    fontSize: 12,
    lineHeight: 18,
    height: 24,
    radius: null,
    stroke: 1,
    gap: 2,
    sourceDoc: '17-P7-定稿 §4 `tab-result` 行〔结构豁免〕GA-06-L02 锚定 24、容差 1；'
      + '2px 下划线是 GA-06-L07 冻结识别符',
    implSymbol: '--db-rtab-height',
    implNote: '现 `--db-rtab-height:35px` 是外层条高，页签盒 24 才是目标；'
      + '`style-gate-metrics.mjs:202` 的断言读该变量，B5 只改变量、断言自适应（注 5）',
    frozenBy: 'gate-limit',
  },
]

function groupByRole(rows: readonly TierRow[]): Readonly<Record<TierRole, readonly TierRow[]>> {
  const table = {} as Record<TierRole, TierRow[]>
  for (const role of ROLE_ORDER) table[role] = []
  for (const row of rows) table[row.role].push(row)
  return table
}

/** 按 role 分组的档位表（快照与门禁的比对对象）。 */
export const TIER_TABLE: Readonly<Record<TierRole, readonly TierRow[]>> = groupByRole(TIER_ROWS)

/** 冻结值行（2026-12-12 用户裁决）：改值只能由用户重新裁决。 */
export const FROZEN_GLYPHS: readonly TierRow[] = TIER_ROWS.filter(row => row.frozenBy === 'user-ruling')

function distinct(values: ReadonlyArray<number | null>): readonly number[] {
  const seen = new Set<number>()
  for (const value of values) if (value !== null) seen.add(value)
  return [...seen].sort((left, right) => left - right)
}

/** 尺只从「未豁免」的行里取：豁免行的 9/9.5/11 与 10px 间距不许回流成通用档。 */
const MEASURABLE_ROWS: readonly TierRow[] = TIER_ROWS.filter(row => row.exceptionId === undefined)

/** L3 允许的字号集合（由表推，不单独维护）。 */
export const FONT_SIZE_SCALE: readonly number[] = distinct(MEASURABLE_ROWS.map(row => row.fontSize))

/** L3 允许的容器高集合（`0` 是复位值，另在扫描里放行）。 */
export const HEIGHT_SCALE: readonly number[] = distinct(MEASURABLE_ROWS.map(row => row.height))

/** L3 允许的间距集合（`gap` 与 `padding` 共用同一把尺）。 */
export const GAP_SCALE: readonly number[] = distinct(MEASURABLE_ROWS.map(row => row.gap))
