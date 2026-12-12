/**
 * m08 结果底部条带（查找条 / 单元格详情 / 结果页脚）· 23 条（V9 / C3 / F6 / I4）
 *   组成：V1-V9（9）+ 320-UNDEFINED（1）+ C1-C3（3）+ F1-F6（6）+ I1/I2/I4/I5（4）= 23。
 *   M08-I5（2026-11-15 新增）：「查找字段」候选输入即过滤、上下键+回车确认、空态明确、选中后列头高亮。
 *   相对基线快照 ddd5849 的 21 条：删 M08-I3（维护菜单开关，已随菜单移除作废，见 8)），
 *   增 M08-V9（320 的 172 具名 NQ）、M08-320-UNDEFINED（320 档可达性真断言）与 M08-I5
 *   （查找字段候选过滤/空态/键盘选中）。21 − 1 + 3 = 23。
 *   本文件自 2026-11-15 起为**单一 owner**（用户裁决）：他人改动一律先复核再接管，见「并发落笔复核」。
 *
 * 入口：node scripts/verify-modules/m08-result-strips.mjs（npm run verify:m08）
 * 本文件是**用例草稿**：只声明夹具、视口、断言与真实交互链路，宿主启动/注入/清理交给
 * ./_runner.mjs（runModule）。fixture.build 未接时 runner 输出 `na: 未实现`，属预期。
 *
 * 契约：runModule(id, { regions, viewports, theme, fixture, checks })
 *   每条 check: { id, dim, expected, designRef, mutation, run(ctx) => { actual, pass } | { actual, status } }
 *   ctx: { page, viewport, theme, fixture }
 *
 * 硬规则（E §0）：
 *   - 设计值运行时从设计稿解析，不在脚本里手抄实现实测值；
 *   - 键盘断言走真实按键（page.keyboard.press），禁止 dispatchEvent 伪造；
 *   - 交互后的等待等具体元素/数量变化，不用固定 sleep；
 *   - 每条断言上线前做「改坏 → 红 → 还原 → 复绿」，本轮未做，见文件末尾 unverifiedByMutation。
 *   - 变异要切掉的必须是**原有**逻辑：`A || true` 让原有补偿分支不可达 → 有判别力；
 *     `if (false) return null` 让**新增**分支不可达 → 等于没改（F6 旧变异即此空操作，已换成改 className）。
 *     判断一条变异是否有效，看它切掉的是老逻辑还是新逻辑，而不是看「有没有不可达代码」。
 *
 * 文档口径（2026-11-15 最终裁决，覆盖前两轮）：
 *   1) 【已作废（页脚菜单移除，D55/D56）；原文保留，现行口径见 6)】「保存修改」收进「…更多维护操作」菜单：设计 main-v2#L1374 只有菜单项，不占常驻按钮位。
 *      实现改 `priority:'primary'` → `'overflow'`；页脚不再有直出按钮，断言按 menuitem 取（V8）。
 *      「新增」按 main-v2#L1372 一并收进菜单（D39，交互 1→2 次点击），页脚直出动作清零。
 *   2) 「人工 SQL · 按数据库账号权限执行」**删除**：旧稿 ui-redesign-main.html#L562 是**编辑器页脚**
 *      （editor-foot），现行 main-v2#L858-863 结果页脚未收录 —— 位置都变了，旧稿出处不构成保留理由。
 *   3) 设计 main-v2#L863 的「已选 N 列 / 共 N 条」：本仓网格无列多选，属功能缺口不是样式，
 *      在 V8 的 designGaps 里列示，不判红。
 *   4) E §9 C3 写的出处 R-M57 实为「Esc 清除提示」区域；命中高亮的真实出处是 main-v2#L423-424
 *      （`td.hit{background:var(--db-warn-tint)}`、当前命中 2px `--db-warn`），`--db-find-hit` 这个 token
 *      全仓不存在。本脚本按设计稿判，实现不用改（Leader 已派人修 E 的出处）。
 *   5) 分隔条与详情按**设计字面**判，不按 DOM 结构判：spec-v2#L898 是「查找条 26 → 分隔条 4 → 字段详情 150」
 *      三个串联块，详情内容 150 + 缝 4 = 面板总高 154。`DOCK_DEFAULT_HEIGHT=154` 是面板总高（缝嵌在面板内），
 *      正文高 = 154 − 4 = 150，与设计一致；V6 判「总高 154、内容 150、分隔条 4」。
 *   6) 页脚维护入口改为四个直出 IconButton（D55，2026-11-15 用户裁决）：顺序=新增行/删除行/保存修改/撤销修改，
 *      锚点 `data-db-action=row-add/row-delete/row-save/row-discard`。设计 main-v2#L1372-1374 仍是「更多」菜单形态，
 *      直出的顺序与图标形态无设计出处，按实现不变式判（V8）；第 1) 条随之作废，原文保留。
 *   7) 同批作废的负向度量：「更多维护操作」按钮计数 = 0。菜单已整体移除，该计数恒为 0、守不到任何东西；
 *      旧控件能否复活不属于设计契约，删掉以免报告里多出一层虚假覆盖。原文：
 *      `const moreMenus = await page.getByRole('button', { name: '更多维护操作', exact: true }).count()`，
 *      并以 `moreMenus === 0` 参与 V8 的 pass 表达式（已移除）。
 *   8) 【已作废（页脚菜单移除，D55/D56）；原文保留】M08-I3「维护开关必须是 <button> 不是 <span>」：
 *      mutation 原文「把维护开关从 <button> 换成 <span>，断言必须变红」。菜单（含其触发器）已整体移除，
 *      该断言的对象不存在，故整条删除；菜单形态若复活属于另一份契约，不复用此 id。
 *
 * 并发落笔复核（2026-11-15 接管裁决后首次通读；他人写入的断言由 owner 逐条判定）：
 *   - M08-V9（新增，接管）：判据成立 —— 320 无设计档位、172 在该档几何无解，只能登记具名 NQ。
 *     修正两处：① 原用 `waitForTimeout(150)` 等视口重排，违反本文件硬规则「不用固定 sleep」，
 *     改为等 `innerWidth === 320` 且查找条有非零宽；② 原 reason 手抄了实测值（277.31/165.50/60.19），
 *     数值会随样式漂移，改成只讲几何结论，实测值只由 actual 现场输出。
 *   - M08-320-UNDEFINED（新增，接管）：判据成立，且比 V5 的 ≤300 分支更硬（多一层 elementFromPoint
 *     真可达，能抓住「按钮在盒内但被别的东西盖住」）。三处保留：id 不改名（避免报告/台账断链）；
 *     与 V5 ≤300 分支的「锚点在盒内 + 零溢出」有意重叠，V5 守页脚单行/不隐藏，本条目守可达性；
 *     其 `mutation` 只有文字声明、没有可执行的 `mutate` 对象（要改 style.css），因此先登记进
 *     `unverifiedByMutation`，等样式窗口再补 find/replace。
 *   - M08-V5 的 ≤300 分支、M08-V3 的 320 分支（新增，接管）：与 D55「档外宽度不得隐藏入口」一致，保留；
 *     V3 的 320 分支给条件菜单的 `waitFor()` 补了 3000ms 上限，避免默认 30s 冒烟顶穿单条 20s 预算。
 *   - M08-C2 / M08-F6 的 ≤300 分支（删除）：原文以「维护入口按设计隐藏」为由返回 NOT-QUANTIFIABLE，
 *     该前提已被 D55 推翻（320 档四个锚点必须可见），留着会用错误理由跳过 320；分支删掉后按正常链路判。
 *
 * 已知跨片缺口（不在 m08 写集，只判不改，Leader 已派人）：
 *   - V3 的「输入 172×20」：`width:150px` 在 m06-08.css（`.db-workbench .db-query-result-search-slot .db-grid-search-input`），归 m06。
 *   - C2 的「琥珀边框 + 淡琥珀底」：`.db-warning-note` 现只有 2px 左条，规则在 m14-37.css，归 m14。
 *   - （已结）V6 的「面板总高 154」：常量在 `query-detail-layout.ts`，现值 154 与设计一致（D29 关闭）。
 *   - 注释失真（只登记，不改）：`style.css:1717` 仍写「查找条把所有直系 button 钉成 19/26 高」，
 *     而 m06-08.css:12 已收窄为 `>button.db-grid-search-btn`；样式面已关门，等冻结后统一处理注释批次。
 *   - 装置缺口（只登记，不改）：红态 actual 不可回溯 —— `runFiltered` 复绿那次会覆盖红态报告，
 *     台账只留 status=FAIL、不留红态实测值；等冻结后的注释/装置批一起处理。
 *   - 装置补充（已做）：runner 把「4 视口 × 2 主题」折叠成一条断言，四档读数会互相覆盖，
 *     故整模块跑完后另写 `verify-report/m08-tier-readings.json`（逐条含 width/theme/status/actual），
 *     供四档对账；判据与 pass 表达式不受影响，`VERIFY_ONLY` 单条跑不写该文件。
 *   - 量具口径（2026-11-15 定性）：临时收窄到 320 时曾量到查找条 10px，已确认是量具问题而非产品缺陷 ——
 *     夹具用 JS resize 监听把宿主 281px 外壳写进 `.db-workbench` 内联样式，`setViewportSize` 返回时
 *     内联样式尚未翻新（工作台 39 → 结果区 26 → 减两侧 8 padding = 10），第 2 个 rAF 即回 264，
 *     此后 120 帧与 +2s 均不回退。取样改由 `sampleSettled()`：先等内联 inset 与视口一致，再要条宽
 *     连续两帧相同；限 10 帧不收敛判红并输出逐帧读数（不重试、不等到某值为止）。V3/V5/320-UNDEFINED
 *     的 320 分支是原生 320 加载，inset 首帧即 0，不经过该竞态，故不套采样器。
 */
import { readFile, writeFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const DESIGN_SPEC = '.trae/documents/ui-redesign-spec-v2.html'

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 800 },
  { width: 575, height: 800 },
  { width: 320, height: 800 },
]
const THEMES = ['light', 'dark']
const REGIONS = ['R-M35', 'R-M52', 'R-M57']

const FIND = '.db-query-result-search-slot .db-grid-search'
const FIELD = `${FIND} .db-grid-search-field`
const INPUT = `${FIND} .db-grid-search-input`
const COUNT = `${FIND} .db-grid-search-count`
const FOOT = '.db-query-result-foot.db-sql-result-foot'
const ACTIONS = `${FOOT} .db-query-result-actions`
const PREVIEW = '.db-cell-preview-bar'
const VIEWER = '.db-cell-detail-viewer'
const RESIZER = '.db-cell-detail-resizer'
const WARNING_NOTE = '.db-warning-note'

/** 夹具需求：3 处命中（F1/F2 的 `n/3` 才可判）+ 1 个 NULL（C1）+ 长文本（I1 展开后滚动）。 */
const FIXTURE_SQL = 'select id, name, remark from users order by id'

const FIXTURE_COLUMNS = ['id', 'name', 'remark']
const FIXTURE_ROWS = 60
/** 命中的 3 行（F1/F2/C3 的 n/3 才可判）；其余行的任何列都不得再出现 abc。 */
const FIND_HIT_ROWS = [3, 17, 41]
/** 其中一行故意大写：F1 要证明「查找不区分大小写」，全小写时把比较改成区分大小写也不会变红，变异是空的。 */
const CASE_PROBE_ROW = 3
const NULL_ROW = 2
const LONG_ROW = 5
const LONG_TEXT = `客户要求分批发货并逐单拍照留档：${'请勿与其他批次混装'.repeat(80)}`

/**
 * 场景 A 结果集：60 行 3 列，id 1..60；name 仅第 3/17/41 行含 `abc`（共 3 处命中）；
 * remark 第 2 行为 NULL（C1）、第 5 行为长文本（I1 展开后需内部滚动）。
 */
function fixtureResult() {
  const rows = Array.from({ length: FIXTURE_ROWS }, (_, index) => {
    const id = index + 1
    return [
      String(id),
      FIND_HIT_ROWS.includes(id) ? `${id === CASE_PROBE_ROW ? 'ABC' : 'abc'} 记录 ${id}` : `记录 ${id}`,
      id === NULL_ROW ? null : id === LONG_ROW ? LONG_TEXT : `备注 ${id}`,
    ]
  })
  return {
    columns: FIXTURE_COLUMNS,
    rows,
    // V8 需要「单表可维护」：共享夹具对 editable 的约定是 canInsert:false / canUpdate:true / canDelete:false，
    // 页脚四个动作的 disabled 口径（新增/删除恒禁用，保存/撤销随改动切换）由这组能力唯一决定。
    editable: true,
    sqlSource: {
      dialect: 'mysql',
      columns: FIXTURE_COLUMNS.map((column) => ({ schema: 'app', table: 'users', column })),
      singleTable: { schema: 'app', table: 'users' },
    },
  }
}

/** 场景 B 的写入回执：preview 正常、execute 返回 unknown（真实 UI 链路才能进「结果未知」态）。 */
const UNKNOWN_PREVIEW = { id: 'preview-m08', sql: 'UPDATE `users` SET `name` = ? WHERE `id` = ?', params: ['改名', '3'], executionId: 'exec-m08' }

/**
 * 每次页面装载（含 runner 的整页 reset）后重装的场景钩子：
 *   1) 维护通道的 preview/execute 回执覆写成「结果未知」，其余 kind 仍走公共夹具；
 *   2) 还原真机宿主的 keydown 捕获行为：window 捕获阶段 preventDefault(Backspace/Delete)。
 *      F3 要求的「产品自己补偿删除」只有在宿主真拦截时才成立，夹具不还原这一层就只能测到浏览器默认行为。
 */
async function installScenarioHooks(page) {
  await page.evaluate((preview) => {
    const bridge = window.__fixture?.bridge
    if (bridge) {
      const original = bridge.maintenance
      bridge.maintenance = async (connection, input) => {
        const kind = input && input.kind
        if (kind === 'preview') return preview
        if (kind === 'execute') return { status: 'unknown', message: '数据库连接中断，写入结果未知。' }
        if (kind === 'reject') return {}
        return original(connection, input)
      }
    }
    if (!window.__m08HostGuard) {
      window.__m08HostGuard = true
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' || event.key === 'Delete') event.preventDefault()
      }, true)
    }
  }, UNKNOWN_PREVIEW)
}

/** 走真实 UI 进入「结果未知」：改单元格 → 点页脚「保存修改」(row-save) → 提交修改。 */
async function driveUnknownWrite(page) {
  // 每步都带上步名与自带上限：默认 30s actionability 会顶穿单条断言的 20s，失败只剩「超时」两个字。
  const step = async (label, action) => {
    try {
      return await action()
    } catch (error) {
      throw new Error(`未知写入链路在「${label}」失败：${String(error?.message ?? error).replace(/\s*\n\s*/g, ' | ')}`)
    }
  }
  const cell = page.locator('.db-query-result-grid .db-grid-scroll td[data-row="2"][data-col="1"]').first()
  // 维护入口已删除：等能力检查落地（可编辑列出现）再双击，写入时按需惰性重绑。
  await step('等能力检查完成', () => page.waitForSelector('.db-query-result-grid td[data-editable="true"]', { timeout: 5000 }))
  await step('双击单元格', () => cell.dblclick({ timeout: 5000 }))
  const editor = page.getByLabel('编辑 name', { exact: true }).first()
  await step('等单元格编辑器', () => editor.waitFor({ state: 'visible', timeout: 5000 }))
  await step('写入新值', () => editor.fill('改名', { timeout: 5000 }))
  await step('提交单元格编辑', () => editor.press('Enter', { timeout: 5000 }))
  // 四个维护动作直出页脚，定位只用冻结锚点 data-db-action（文案与 title 都会变）。
  await step('点保存修改', () => page.locator('.db-query-result-foot .db-query-result-actions [data-db-action="row-save"]').first().click({ timeout: 5000 }))
  await step('确认提交', () => page.getByRole('dialog', { name: '确认提交' }).getByRole('button', { name: '提交修改', exact: true }).click({ timeout: 5000 }))
  await step('等结果未知警告', () => page.locator(WARNING_NOTE).first().waitFor({ state: 'visible', timeout: 8000 }))
  return true
}

/**
 * 量具收敛器（只取样，不重试）：夹具的宿主外壳（281px）由 JS resize 监听翻写 `.db-workbench` 的内联
 * margin-left/width。`setViewportSize` 返回时内联样式可能还是旧视口的——视口已 320、外壳仍是 281，
 * 结果区被压到 26px，查找条量出 10px（第 1~2 个 rAF 才回到 264）。因此：
 *   1) 先等到「内联 inset 与当前视口一致」，此后才允许计稳定帧（两帧同宽若都在旧状态里不算收敛）；
 *   2) inset 一致后，条宽连续两帧相同才算收敛；
 *   3) 限 limit 帧仍不满足 → settled:false + 逐帧读数交给调用方判红，绝不「等到 264 为止」。
 */
async function sampleSettled(page, limit = 10) {
  return page.evaluate(async (frames) => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
    const read = () => {
      const workbench = document.querySelector('.db-workbench')
      const bar = document.querySelector('.db-query-result-search-slot .db-grid-search')
      const expectedInset = window.innerWidth >= 1024 ? (window.__fixture?.data?.workbenchInsetLeft ?? 281) : 0
      const expectedWidth = expectedInset ? `calc(100% - ${expectedInset}px)` : '100%'
      const inlineMargin = workbench ? (Number.parseFloat(workbench.style.marginLeft || '0') || 0) : Number.NaN
      const inlineWidth = workbench ? (workbench.style.width || '') : ''
      return {
        frame: 0,
        innerWidth: window.innerWidth,
        inlineMargin,
        inlineWidth,
        insetOk: Math.round(inlineMargin) === expectedInset && inlineWidth === expectedWidth,
        barWidth: bar ? bar.clientWidth : -1,
      }
    }
    const trace = []
    for (let frame = 0; frame < frames; frame += 1) {
      const current = { ...read(), frame }
      trace.push(current)
      if (current.insetOk && trace.length >= 2) {
        const previous = trace[trace.length - 2]
        if (previous.insetOk && previous.barWidth === current.barWidth && current.barWidth > 0) {
          return { settled: true, trace }
        }
      }
      await nextFrame()
    }
    return { settled: false, trace }
  }, limit)
}

const FIXTURE = {
  kind: 'workbench-sql',
  sql: FIXTURE_SQL,
  rows: FIXTURE_ROWS,
  findSeed: 'abc',
  findHits: FIND_HIT_ROWS.length,
  build: async () => {
    const base = await createWorkbenchFixture({
      autoRun: true,
      activateResult: '结果',
      // 窄视口左栏是覆盖层抽屉：不关闭会挡住网格与查找条的点按，交互断言会超时误报红。
      drawerNarrow: 'closed',
      ready: '.db-data-grid',
      workbenchInsetLeft: 281,
      permissions: ['clipboard-read', 'clipboard-write'],
      connections: [fixtureConnection({ id: 'conn-m08', name: '订单库', sql: FIXTURE_SQL })],
      tables: { app: ['users'] },
      result: fixtureResult(),
    })
    const attachBase = base.attach.bind(base)
    // runner 的整页 reset 会重新 attach：钩子只能在这里重装，否则第二条断言起就丢。
    base.attach = async (page) => {
      await attachBase(page)
      await installScenarioHooks(page)
    }
    base.unknownNotice = async () => driveUnknownWrite(base.page())
    return base
  },
}

const hexToRgb = (hex) => {
  const value = String(hex ?? '').replace('#', '')
  const full = value.length === 3 ? value.split('').map((char) => char + char).join('') : value
  return `rgb(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)})`
}

/** 设计素材解析：token 取 main-v2 中前两次出现（1=浅色 :root，2=深色块），几何取设计稿规则原文。 */
async function readDesign() {
  const [main, spec] = await Promise.all([readFile(DESIGN_MAIN, 'utf8'), readFile(DESIGN_SPEC, 'utf8')])
  const token = (name) => [...main.matchAll(new RegExp(`--db-${name}\\s*:\\s*(#[0-9a-fA-F]{3,8})`, 'g'))].map((match) => match[1])
  const rule = (selector) => new RegExp(`${selector.replace(/[.#]/g, '\\$&')}\\{([^}]*)\\}`).exec(main)?.[1] ?? ''
  const px = (source, prop) => {
    const match = new RegExp(`${prop}:\\s*([\\d.]+)px`).exec(source)
    return match ? Number(match[1]) : NaN
  }
  // spec-v2#L898：「网格 → 查找条 26 → 分隔条 4 → 字段详情 150（收起为 24 预览条）→ 结果页脚 24」
  const stripLine = /网格 → 查找条 (\d+) → 分隔条 (\d+) → 字段详情 (\d+)（收起为 (\d+) 预览条）→ 结果页脚 (\d+)/.exec(spec)?.[0] ?? ''
  const strip = /网格 → 查找条 (\d+) → 分隔条 (\d+) → 字段详情 (\d+)（收起为 (\d+) 预览条）→ 结果页脚 (\d+)/.exec(stripLine)
  const findRule = rule('.findbar')
  return {
    strip,
    findHeight: px(findRule, 'height'),
    findPadX: (() => {
      // 设计稿写的是 `padding:0 8px`（纵向 0 无单位），只认 `\d+px` 会解析成 NaN、右端判据永远失败。
      const match = /padding:\s*(?:[\d.]+px|0)\s+([\d.]+)px/.exec(findRule)
      return match ? Number(match[1]) : NaN
    })(),
    fieldWidth: px(rule('.fb-field'), 'width'),
    fieldHeight: px(rule('.fb-field'), 'height'),
    countMinWidth: px(rule('.fb-count'), 'min-width'),
    /** 设计 main-v2#L251：.res-foot{height:24px;border-top:1px}；DEV-D1 裁决页脚高度跟随控件刻度（2026-12-11 为 26）。 */
    footHeight: px(rule('.res-foot'), 'height'),
    colors: {
      warn: { light: token('warn')[0], dark: token('warn')[1] },
      warnTint: { light: token('warn-tint')[0], dark: token('warn-tint')[1] },
      line: { light: token('line')[0], dark: token('line')[1] },
    },
  }
}

/**
 * 条带几何/样式快照：一次 evaluate 读完，V/C 类断言复用。
 * runner 每条断言后都会整页 reset（同一个 page 对象换了一份 DOM），所以这里**不做缓存**：
 * 按 page 缓存会把上一条断言的旧 DOM 读数带进下一条，形成假绿/假红。
 */
function measure(page) {
  return page.evaluate((selectors) => {
      const box = (node) => {
        if (!node) return null
        const rect = node.getBoundingClientRect()
        return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, w: rect.width, h: rect.height }
      }
      const styleOf = (node) => (node ? getComputedStyle(node) : null)
      const num = (value) => parseFloat(value) || 0
      const pick = (selector) => document.querySelector(selector)
      const bar = pick(selectors.find)
      const field = pick(selectors.field)
      const input = pick(selectors.input)
      const count = pick(selectors.count)
      const foot = pick(selectors.foot)
      const actions = pick(selectors.actions)
      const barStyle = styleOf(bar)
      const fieldStyle = styleOf(field)
      const countStyle = styleOf(count)
      const footStyle = styleOf(foot)
      const hintNode = pick(selectors.warningNote)
      const hintNoteStyle = styleOf(hintNode)
      return {
        find: bar ? {
          ...box(bar),
          paddingLeft: num(barStyle?.paddingLeft),
          children: [...bar.children].map((node) => (typeof node.className === 'string' ? node.className : '')),
        } : null,
        field: field ? {
          ...box(field),
          borderTopWidth: num(fieldStyle?.borderTopWidth),
          borderLeftWidth: num(fieldStyle?.borderLeftWidth),
          paddingLeft: num(fieldStyle?.paddingLeft),
        } : null,
        input: input ? { ...box(input), value: input.value, fontSize: num(styleOf(input)?.fontSize) } : null,
        count: count ? {
          ...box(count),
          text: (count.textContent || '').trim(),
          minWidth: num(countStyle?.minWidth),
          textAlign: countStyle?.textAlign,
          fontSize: num(countStyle?.fontSize),
        } : null,
        foot: foot ? {
          ...box(foot),
          clientHeight: foot.clientHeight,
          scrollHeight: foot.scrollHeight,
          text: (foot.textContent || '').trim(),
          buttons: [...foot.querySelectorAll('button')].map((button) => ({
            label: (button.getAttribute('aria-label') || button.textContent || '').trim(),
            ...box(button),
          })),
        } : null,
        actions: actions ? { ...box(actions), children: [...actions.children].map((node) => (typeof node.className === 'string' ? node.className : '')) } : null,
        preview: box(pick(selectors.preview)),
        viewer: box(pick(selectors.viewer)),
        resizer: box(pick(selectors.resizer)),
        warningNote: hintNode ? {
          ...box(hintNode),
          borderLeftWidth: num(hintNoteStyle?.borderLeftWidth),
          borderLeftColor: hintNoteStyle?.borderLeftColor,
          borderTopWidth: num(hintNoteStyle?.borderTopWidth),
          borderTopColor: hintNoteStyle?.borderTopColor,
          bg: hintNoteStyle?.backgroundColor,
          text: (hintNode.textContent || '').trim().slice(0, 30),
        } : null,
        findOpen: !!bar,
      }
    }, { find: FIND, field: FIELD, input: INPUT, count: COUNT, foot: FOOT, actions: ACTIONS, preview: PREVIEW, viewer: VIEWER, resizer: RESIZER, warningNote: WARNING_NOTE })
}

const near = (a, b, tolerance = 0.5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance
const round = (value) => (Number.isFinite(value) ? value.toFixed(2) : String(value))

/** 网格获焦后按 Ctrl+F 打开查找条；打开后等条带出现再返回。 */
async function openFind(page) {
  // 点网格只为拿焦点：actionability 默认 30s 会顶穿单条断言的 20s 超时，这里必须自带上限。
  await page.locator('.db-query-result-grid .db-grid-scroll').first()
    .click({ position: { x: 40, y: 40 }, timeout: 2000 }).catch(() => {})
  if (!(await page.locator(FIND).count())) await page.keyboard.press('Control+f')
  await page.locator(FIND).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
}

/** 选中第 row 行第 col 列（数字或为 1 起），并等预览条/详情面板出现。 */
async function selectCell(page, row, col) {
  const cell = page.locator(`.db-grid-scroll tbody tr:nth-child(${row}) td:nth-child(${col})`).first()
  await cell.click()
  await page.locator(`${PREVIEW}, ${VIEWER}`).first().waitFor({ state: 'visible', timeout: 3000 })
  return cell
}

async function run() {
  const design = await readDesign()
  const [findBar, divider, detail, collapsed, foot] = (design.strip ?? []).slice(1).map(Number)
  const checks = [
    {
      id: 'M08-V1', dim: 'V', mutation: '把 .db-query-result-search-slot 移回页脚内（flex 行内），查找条会与页脚同行，顺序断言必须变红',
      designRef: `设计 spec-v2#L898（${design.strip?.[0] ?? '网格 → 查找条 26 → 分隔条 4 → 字段详情 150（收起为 24 预览条）→ 结果页脚 24'}）`,
      expected: `纵向顺序 网格 → 查找条 ${findBar} → 分隔条 ${divider} → 详情内容 ${detail}（面板总高 ${detail + divider}）→ 页脚=控件刻度（DEV-D1），各段不重叠`,
      // 纯几何：要改产物 style.css，必须等样式窗口发号后再执行（分片改了不影响渲染，装置只认产物）。
      mutate: {
        file: 'src/client/style.css',
        find: '.db-query-result-grid>.db-query-result-search-slot{height:26px;min-height:26px;',
        replace: '.db-query-result-grid>.db-query-result-search-slot{position:relative;top:40px;height:26px;min-height:26px;',
        description: '把查找条整体下移 40px 压到页脚上（纯几何，需样式窗口），纵向顺序断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        const snapshot = await measure(page)
        if (!snapshot?.find || !snapshot.foot) return { pass: false, actual: '查找条或页脚未渲染' }
        const grid = await page.evaluate(() => {
          // 归档视图里还有一份隐藏的 .db-grid-scroll（0×0）：必须定到当前结果网格，否则读到的底边恒为 0，顺序断言空转。
          const node = document.querySelector('.db-query-result-grid .db-grid-scroll')
          if (!node) return null
          const rect = node.getBoundingClientRect()
          return { bottom: rect.bottom, top: rect.top }
        })
        const barOk = near(snapshot.find.h, findBar)
        // DEV-D1 的页脚高度跟随控件刻度：判「等于页脚按钮高（±1）」而不是钉死 25，
        // 否则 --db-control-height 调整后按钮会越出 overflow:hidden 的页脚（2026-12-11 刻度 25→26）。
        const controlHeight = Math.max(0, ...snapshot.foot.buttons.map(button => button.h))
        const footOk = controlHeight > 0 && snapshot.foot.h >= controlHeight - 0.6 && snapshot.foot.h <= controlHeight + 1
        const orderOk = !!grid && grid.bottom <= snapshot.find.top + 0.5 && snapshot.find.bottom <= snapshot.foot.top + 0.5
        return {
          pass: barOk && footOk && orderOk,
          actual: `查找条高=${round(snapshot.find.h)}（期望 ${findBar}）页脚高=${round(snapshot.foot.h)}（期望=按钮高 ${round(controlHeight)}）网格底=${round(grid?.bottom)} 查找条=${round(snapshot.find?.top)}-${round(snapshot.find?.bottom)} 页脚顶=${round(snapshot.foot?.top)}`,
        }
      },
    },
    {
      id: 'M08-V2', dim: 'V', mutation: '把查找条塞进 .db-query-result-actions 里，节点归属断言必须变红',
      designRef: '设计 spec-v2#L898（查找条贴网格底边，独立一行）+ E §9 V2',
      expected: '查找条在 .db-query-result-search-slot 内、不在页脚内；页脚内不出现 .db-grid-search',
      mutate: {
        file: 'src/client/query-result-grid.tsx',
        find: '<div className="db-query-result-search-slot" ref={searchSlotRef} />',
        replace: '<div className="db-query-result-search-slot-x" ref={searchSlotRef} />',
        description: '把查找条挂载点槽位改掉（查找条不再属于 .db-query-result-search-slot），归属断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        const snapshot = await measure(page)
        const inFoot = await page.evaluate((selector) => document.querySelectorAll(`${selector} .db-grid-search`).length, FOOT)
        const inSlot = await page.evaluate((selector) => document.querySelectorAll(`.db-query-result-search-slot > ${selector}`).length, '.db-grid-search')
        return {
          pass: inFoot === 0 && inSlot === 1 && !!snapshot?.find,
          actual: `页脚内查找条=${inFoot}（期望 0）search-slot 直属=${inSlot}（期望 1）`,
        }
      },
    },
    {
      id: 'M08-V3', dim: 'V', mutation: '把 .db-grid-search-field 的 width 去掉，输入框几何断言必须变红',
      designRef: `设计 main-v2#L410-416（.findbar 高 ${design.findHeight}；.fb-field ${design.fieldWidth}×${design.fieldHeight}；.fb-count min-width ${design.countMinWidth} 右对齐）；320 不在任何设计档位内（narrow-v2 最小档 575），320 档改判可用性`,
      expected: `查找条高 ${design.findHeight}；字段 ${design.fieldWidth}×${design.fieldHeight} 且输入/计数都在字段内；计数 min-width ${design.countMinWidth} 右对齐（320 档：字段 ≥100、整行不溢出、可键入可退格、条件菜单不出视口；172 的无解依据见 M08-V9 具名 NQ）`,
      run: async ({ page, viewport }) => {
        await openFind(page)
        const input = page.locator(`${FIND} .db-grid-search-input`)
        await input.fill('abc')
        const snapshot = await measure(page)
        if (!snapshot?.field || !snapshot.input || !snapshot.count) return { pass: false, actual: '字段/输入/计数未渲染' }
        const insideInput = snapshot.input.left >= snapshot.field.left - 0.5 && snapshot.input.right <= snapshot.field.right + 0.5
        const insideCount = snapshot.count.left >= snapshot.field.left - 0.5 && snapshot.count.right <= snapshot.field.right + 0.5
        // 320 不是设计档位：设计值 172 在 320 几何无解（可用宽 277.31、固定段 165.5、保持 172 需溢出 60.19），
        // 这一档不判 172，改判「还能用」——字段有下限、整行不出容器、输入能键入能退格、条件菜单不出视口。
        // 172 撤判的理由由 M08-V9 以具名 NQ 登记；此处一旦退化（溢出/不可输入/菜单出界）仍然判红。
        if (viewport.width <= 320) {
          const geometry = await page.evaluate((selector) => {
            const slot = document.querySelector(selector)
            const bar = slot.querySelector('.db-grid-search')
            return {
              slotOverflow: slot.scrollWidth - slot.clientWidth,
              barOverflow: bar.scrollWidth - bar.clientWidth,
            }
          }, '.db-query-result-search-slot')
          const focused = await input.evaluate((node) => { node.focus(); return document.activeElement === node })
          await input.fill('abc')
          await input.press('End')
          await input.press('Backspace')
          const afterDelete = await input.inputValue()
          await page.locator(`${FIND} .db-grid-search-scope>button`).click()
          const menu = page.locator(`${FIND} .db-grid-search-menu`)
          await menu.waitFor({ timeout: 3000 })
          const menuBox = await menu.evaluate((node) => {
            const rect = node.getBoundingClientRect()
            return { left: rect.left, right: rect.right }
          })
          const innerWidth = await page.evaluate(() => window.innerWidth)
          await page.keyboard.press('Escape')
          const menuInside = menuBox.left >= 0 && menuBox.right <= innerWidth
          const pass = snapshot.field.w >= 100 && geometry.slotOverflow === 0 && geometry.barOverflow === 0 &&
            focused && afterDelete === 'ab' && menuInside
          return {
            pass,
            actual: `视口=320 字段=${round(snapshot.field.w)}（期望 ≥100）行溢出 slot/bar=${geometry.slotOverflow}/${geometry.barOverflow}（期望 0/0）聚焦=${focused} 键入 abc→退格后="${afterDelete}"（期望 "ab"）条件菜单=${round(menuBox.left)}..${round(menuBox.right)}（期望在 0..${innerWidth} 内）`,
          }
        }
        const pass = near(snapshot.find.h, design.findHeight) &&
          near(snapshot.field.w, design.fieldWidth) && near(snapshot.field.h, design.fieldHeight) &&
          insideInput && insideCount &&
          near(snapshot.count.minWidth, design.countMinWidth) && snapshot.count.textAlign === 'right'
        return {
          pass,
          actual: `条高=${round(snapshot.find?.h)} 字段=${round(snapshot.field.w)}×${round(snapshot.field.h)}（期望 ${design.fieldWidth}×${design.fieldHeight}）输入=${round(snapshot.input.w)}×${round(snapshot.input.h)} 在字段内=${insideInput} 计数=${round(snapshot.count.w)} min-width=${snapshot.count.minWidth} 对齐=${snapshot.count.textAlign} 在字段内=${insideCount}`,
        }
      },
    },
    {
      id: 'M08-V9', dim: 'V',
      mutation: '320 无设计档位、172 判据在该档几何无解，本条只登记具名 NQ，不设变异点',
      designRef: 'narrow-v2 最小档 575；设计 main-v2#L410-416 的 .fb-field 172 只覆盖设计档位，320 不在任何设计稿档位内',
      expected: '具名 NQ：320 档不判「字段=172」（几何无解），可用性改由 M08-V3 的 320 分支硬判（字段≥100、行不溢出、可键入可退格、条件菜单不出视口）',
      run: async ({ page, viewport, theme }) => {
        await openFind(page)
        await page.locator(`${FIND} .db-grid-search-input`).fill('abc')
        // 这条 NQ 说的是 320 的几何，其余视口量到的数不具解释力：统一临时量到 320 再复原，
        // 让报表里的实测值在任何档位都指向同一组 320 事实。
        const before = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
        let box
        let settle
        try {
          if (viewport.width !== 320) await page.setViewportSize({ width: 320, height: before.height })
          // 先等内联 inset 与 320 视口一致，再计稳定帧；限 10 帧不收敛就判红并交出逐帧读数。
          settle = await sampleSettled(page)
          if (!settle.settled) {
            const frames = settle.trace
              .map((item) => `#${item.frame}:视口${item.innerWidth} 内联${item.inlineMargin}/${item.inlineWidth} 条宽${item.barWidth}`)
              .join(' | ')
            return { pass: false, actual: `320 采样限 ${settle.trace.length} 帧仍未收敛（内联 inset 未与视口一致或条宽在抖动）：${frames}` }
          }
          box = await page.evaluate((selector) => {
            const slot = document.querySelector(selector)
            const bar = slot.querySelector('.db-grid-search')
            const field = bar.querySelector('.db-grid-search-field')
            return { avail: bar.clientWidth, field: field.getBoundingClientRect().width }
          }, '.db-query-result-search-slot')
        } finally {
          if (viewport.width !== 320) await page.setViewportSize({ width: before.width, height: before.height })
        }
        const fixed = box.avail - box.field
        return {
          status: 'NOT-QUANTIFIABLE',
          reason: '320 不在任何设计档位内（narrow-v2 最小档 575）：可用宽扣掉固定段后容不下设计值 172，保持 172 必然横向溢出，几何无解（实测值见 actual，不写进判据）',
          actual: `NQ-M08-V9-320 统一在 320 量取 可用宽=${round(box.avail)} 固定段=${round(fixed)} 保持172需溢出=${round(design.fieldWidth + fixed - box.avail)}（量具第 ${settle.trace.length - 1} 帧收敛，内联 inset 已翻到 0；本视口=${viewport.width}/${theme}；320 档可用性由 M08-V3 320 分支守护）`,
        }
      },
    },
    {
      id: 'M08-V4', dim: 'V', mutation: '把 .db-grid-search>button.db-grid-search-close 的 margin-left 改回 auto，关闭钮被推到条尾，左侧位置断言必须变红',
      designRef: '设计 main-v2#L914-920 结果查找条的结构是「…fb-scope → 关闭钮 fb-btn（aria-label=关闭查找）」；main-v2#L452 .fb-hint 已按用户 2026-11-15 裁决整段删除，不再渲染 .db-grid-search-hint；用户 2026-11-16 裁决：关闭钮前置到条首（对齐 navicat 查找条左端的 ×）',
      expected: `条内不再渲染 .db-grid-search-hint（提示文字已删除）；关闭钮是条内第一个元素，${design.findPadX}px 左内距落在它身上，宽窄档一致`,
      mutate: {
        file: 'src/client/style.css',
        find: '.db-workbench .db-grid-search>button.db-grid-search-close{margin-left:0}',
        replace: '.db-workbench .db-grid-search>button.db-grid-search-close{margin-left:auto}',
        description: '把关闭钮推回条尾：首个元素与左内距同时失真',
      },
      run: async ({ page, viewport, theme }) => {
        await openFind(page)
        // 所有几何取自**同一个可见条**：归档视图会留隐藏副本，跨选择器各取 document.querySelector
        // 在窄档会拼出「A 条的关闭钮 + B 条的槽右缘」，内距直接失真（575 档曾读到 218）。
        const geo = await page.evaluate((selector) => {
          const bars = [...document.querySelectorAll(selector)]
          const bar = bars.find(node => node.getClientRects().length > 0) ?? bars[0]
          if (!bar) return null
          const slot = bar.closest('.db-query-result-search-slot')
          const close = bar.querySelector(':scope > button[aria-label="关闭查找"]')
          const closeRect = close?.getBoundingClientRect()
          const first = [...bar.children].filter(node => node.getClientRects().length > 0)[0]
          return {
            bars: bars.length,
            barWidth: bar.getBoundingClientRect().width,
            slotLeft: slot?.getBoundingClientRect().left ?? NaN,
            hasHint: Boolean(bar.querySelector('.db-grid-search-hint')),
            closeIsFirst: Boolean(close && first === close),
            close: closeRect ? { left: closeRect.left, right: closeRect.right, visible: close.getClientRects().length > 0 } : null,
          }
        }, FIND)
        if (!geo?.close) return { pass: false, actual: `未找到可见查找条/关闭钮：${JSON.stringify(geo)}` }
        const closeInset = geo.close.left - geo.slotLeft
        const closeOk = geo.close.visible && near(closeInset, design.findPadX, 1.5)
        return {
          pass: closeOk && geo.closeIsFirst && !geo.hasHint,
          actual: `视口=${viewport.width}/${theme} 条=${geo.bars} 个/宽 ${round(geo.barWidth)} 提示元素=${geo.hasHint ? '仍在' : '已删除'} 关闭钮为第一个元素=${geo.closeIsFirst} 关闭钮可见=${geo.close.visible} 左内距=${round(closeInset)}（期望 ${design.findPadX}）`,
        }
      },
    },
    {
      id: 'M08-V5', dim: 'V', mutation: '给 .db-sql-result-foot 去掉 flex-wrap:nowrap，575 下会换行、页脚高翻倍，断言必须变红',
      designRef: `设计 main-v2#L251（.res-foot 单行定高）+ DEV-D1（页脚跟随控件刻度）+ main-v2#L858-863（页脚无人工 SQL 说明）+ D55 与 2026-11-15 用户裁决（页脚四个维护按钮恒定渲染，≤300 不得用 display:none 拿掉）`,
      expected: '页脚等于控件刻度且单行不换行；页脚不含「人工 SQL · 按数据库账号权限执行」；≤300 容器也不隐藏维护入口：四个 data-db-action 锚点均在 DOM、可见、完整落在页脚盒内，动作组与页脚 scrollWidth−clientWidth ≤ 1（零溢出）',
      run: async ({ page }) => {
        const snapshot = await measure(page)
        if (!snapshot?.foot) return { pass: false, actual: '未找到结果页脚' }
        const controlHeight = Math.max(0, ...snapshot.foot.buttons.map(button => button.h))
        const single = controlHeight > 0 && snapshot.foot.h >= controlHeight - 0.6 && snapshot.foot.h <= controlHeight + 1 && snapshot.foot.scrollHeight <= snapshot.foot.clientHeight + 1
        // 该说明节点已按设计删除；断言改成「不存在」，防止有人回填。
        const legacyHint = await page.evaluate((selector) => document.querySelectorAll(`${selector} .db-sql-foot-hint`).length, FOOT)
        const containerWidth = await page.evaluate((selector) => document.querySelector(selector)?.parentElement?.clientWidth ?? 0, FOOT)
        if (containerWidth > 300) {
          return { pass: single && legacyHint === 0, actual: `页脚高=${round(snapshot.foot.h)} scroll=${snapshot.foot.scrollHeight}/${snapshot.foot.clientHeight} 旧说明节点=${legacyHint}（期望 0）容器=${containerWidth}（>300，≤300 分支不适用）` }
        }
        // ≤300 档（320 视口 → 容器 280）：隐藏入口的旧口径已由 2026-11-15 用户裁决作废，
        // 这里换成真断言——四个锚点必须在 DOM、可见、完整落在页脚盒内，且两组都没有横向溢出。
        const narrow = await page.evaluate((selector) => {
          const foot = document.querySelector(selector)
          const actions = foot.querySelector('.db-query-result-actions')
          const box = foot.getBoundingClientRect()
          const items = [...foot.querySelectorAll('[data-db-action]')].map((node) => {
            const style = getComputedStyle(node)
            const rect = node.getBoundingClientRect()
            return {
              action: node.getAttribute('data-db-action'),
              visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0,
              inside: rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5,
            }
          })
          return {
            items,
            actionsOverflow: actions.scrollWidth - actions.clientWidth,
            footOverflow: foot.scrollWidth - foot.clientWidth,
          }
        }, FOOT)
        const anchors = ['row-add', 'row-delete', 'row-save', 'row-discard']
        const present = anchors.every((action) => narrow.items.some((item) => item.action === action && item.visible && item.inside))
        const noOverflow = narrow.actionsOverflow <= 1 && narrow.footOverflow <= 1
        return {
          pass: single && legacyHint === 0 && present && noOverflow,
          actual: `页脚高=${round(snapshot.foot.h)} 旧说明节点=${legacyHint} 容器=${containerWidth} 四个锚点可见且在盒内=${present} 动作组溢出=${narrow.actionsOverflow} 页脚溢出=${narrow.footOverflow}`,
        }
      },
    },
    {
      id: 'M08-V6', dim: 'V', mutation: '把 DOCK_DEFAULT_HEIGHT 改成 120，详情高度断言必须变红',
      designRef: `设计 spec-v2#L898（查找条 ${findBar} → 分隔条 ${divider} → 字段详情 ${detail} 三个**串联块**，收起为 ${collapsed} 预览条）+ L364（只读 172）`,
      expected: `选中出 ${collapsed} 预览条；展开后面板总高 = 详情内容 ${detail} + 分隔条 ${divider} = ${detail + divider}；` +
        `现实现 DOCK_DEFAULT_HEIGHT=${detail + divider} 即面板总高（含缝），正文高 = ${detail}，与设计一致`,
      mutate: {
        file: 'src/client/query-detail-layout.ts',
        find: 'export const DOCK_DEFAULT_HEIGHT = 154',
        replace: 'export const DOCK_DEFAULT_HEIGHT = 120',
        description: '把面板默认展开高改成 120，总高/内容高断言必须变红',
      },
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        const collapsedSnapshot = await measure(page)
        const previewOk = !!collapsedSnapshot?.preview && near(collapsedSnapshot.preview.h, collapsed)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        const expandedSnapshot = await measure(page)
        // 设计是三个串联块：详情**内容** 150 + 分隔条 4 → 面板总高 154。DOM 里分隔条嵌在面板内，
        // 所以内容高 = 面板总高 − 分隔条高，两个数都要判，不能只看总高。
        const panelTotal = expandedSnapshot?.viewer?.h ?? NaN
        const dividerHeight = expandedSnapshot?.resizer?.h ?? NaN
        const contentHeight = panelTotal - dividerHeight
        const panelOk = near(panelTotal, detail + divider)
        const contentOk = near(contentHeight, detail)
        const dividerOk = near(dividerHeight, divider)
        return {
          pass: previewOk && panelOk && contentOk && dividerOk,
          actual: `预览条=${round(collapsedSnapshot?.preview?.h)}（期望 ${collapsed}）面板总高=${round(panelTotal)}（期望 ${detail + divider}）` +
            `内容高=${round(contentHeight)}（期望 ${detail}）分隔条=${round(dividerHeight)}（期望 ${divider}）`,
        }
      },
    },
    {
      id: 'M08-V7', dim: 'V', mutation: '把页脚 overflow 改回 visible 并给动作组加超宽内容，裁切断言必须变红',
      designRef: 'E §9 V7（页脚动作组不被裁切；页脚 overflow:hidden 下所有按钮盒必须在页脚盒内）',
      expected: '页脚内每个按钮的四边都在页脚盒内，无被 overflow:hidden 切掉一半的键',
      run: async ({ page, viewport }) => {
        const snapshot = await measure(page)
        if (!snapshot?.foot) return { pass: false, actual: '未找到结果页脚' }
        const outside = snapshot.foot.buttons.filter((button) => button.right > snapshot.foot.right + 0.5 || button.left < snapshot.foot.left - 0.5 || button.bottom > snapshot.foot.bottom + 0.5)
        return {
          pass: outside.length === 0,
          actual: `视口=${viewport.width} 页脚按钮=[${snapshot.foot.buttons.map((button) => button.label).join(' | ')}] 越界=[${outside.map((button) => button.label).join(' | ') || '无'}]`,
        }
      },
    },
    {
      id: 'M08-V8', dim: 'V',
      mutation: '把「保存修改」的 disabled 绑定换成 false，初始态就启用，disabled 口径断言必须变红',
      // 顺序与图标形态是**实现不变式（D55）**：设计 main-v2#L1371-1375 只画了「更多维护操作」菜单，
      // 从未定义常驻工具条；2026-11-15 用户裁决改为页脚直出四个 IconButton，故此处不虚构设计值。
      designRef: '实现不变式 D55（用户裁决 2026-11-15）：页脚直出四个 IconButton；设计 main-v2#L1371-1375 仅定义「更多」菜单形态',
      expected: '页脚无「人工 SQL · 按数据库账号权限执行」；直出四个维护按钮，' +
        '顺序=新增行/删除行/保存修改/撤销修改（data-db-action=row-add/row-delete/row-save/row-discard）；' +
        'disabled 口径：本夹具能力=仅可更新（共享夹具对 result.editable 的约定，canInsert/canDelete=false），' +
        '故新增行/删除行必须恒禁用；保存/撤销在无改动时禁用、产生改动后启用；' +
        '「已选 N 列 / 共 N 条」列功能缺口（不判红）',
      mutate: {
        file: 'src/client/sql-workspace-tab.tsx',
        find: 'data-db-action="row-save" label="保存修改" disabled={editLocked || !hasEdits}',
        replace: 'data-db-action="row-save" label="保存修改" disabled={false}',
        description: '把「保存修改」的 disabled 绑定换成 false，初始态即启用，disabled 口径断言必须变红',
      },
      run: async ({ page, viewport, theme }) => {
        const containerWidth = await page.evaluate((selector) => document.querySelector(selector)?.parentElement?.clientWidth ?? 0, FOOT)
        // ≤300 档不再走 NOT-QUANTIFIABLE：2026-11-15 裁决后维护入口在该档仍然渲染且可达，
        // 所以 disabled 口径在四档都要真判（可裁切/可达性由 V5 的 ≤300 分支守）。
        const ACTION_ORDER = ['row-add', 'row-delete', 'row-save', 'row-discard']
        const readActions = () => page.evaluate((selector) => [...document.querySelectorAll(`${selector} [data-db-action]`)].map((node) => ({
          action: node.getAttribute('data-db-action'),
          label: (node.getAttribute('aria-label') || '').trim(),
          disabled: node.disabled,
        })), ACTIONS)
        // 维护能力异步解析：四个按钮先出、disabled 后稳定；等能力检查结束（页脚不再显示「正在检查维护能力」）再读数。
        await page.waitForFunction((selector) => {
          const bar = document.querySelector(selector)
          return !!bar && bar.querySelectorAll('[data-db-action]').length === 4
            && !(bar.textContent || '').includes('正在检查维护能力')
        }, ACTIONS, { timeout: 5000 }).catch(() => {})
        const initial = await readActions()
        const snapshot = await measure(page)
        const hasHint = (snapshot?.foot?.text ?? '').includes('人工 SQL · 按数据库账号权限执行')
        const cell = page.locator('.db-query-result-grid .db-grid-scroll td[data-row="2"][data-col="1"]').first()
        await cell.click({ timeout: 3000 }).catch(() => {})
        // 真编辑一格让 hasEdits 为真：保存/撤销的 disabled 绑定不是写死的常量。
        await cell.dblclick({ timeout: 3000 }).catch(() => {})
        const editor = page.getByLabel('编辑 name', { exact: true }).first()
        await editor.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {})
        if (await editor.count()) {
          await editor.fill('m08-v8', { timeout: 3000 }).catch(() => {})
          await editor.press('Enter', { timeout: 3000 }).catch(() => {})
        }
        const edited = await readActions()
        const order = edited.map((item) => item.action).join(',')
        const labels = edited.map((item) => item.label).join('|')
        const state = (list) => list.map((item) => `${item.action}:${item.disabled ? '禁用' : '启用'}`).join(' ')
        const states = (list, expected) => expected.every(([action, disabled]) => list.find((item) => item.action === action)?.disabled === disabled)
        const pass = !hasHint
          && order === ACTION_ORDER.join(',')
          && labels === '新增行|删除行|保存修改|撤销修改'
          // 能力仅可更新：新增/删除无权限，任何状态下都必须禁用。
          && states(initial, [['row-add', true], ['row-delete', true], ['row-save', true], ['row-discard', true]])
          // 产生改动后：保存/撤销启用；新增/删除仍受能力限制。
          && states(edited, [['row-add', true], ['row-delete', true], ['row-save', false], ['row-discard', false]])
        return {
          pass,
          actual: `视口=${viewport.width}/${theme} 容器=${containerWidth} 人工SQL=${hasHint}（期望 false）` +
            `顺序=${order} 标签=${labels} 初始[${state(initial)}] 改动后[${state(edited)}]`,
          designGaps: [{
            id: 'DESIGN-GAP-D26',
            title: '页脚「已选 N 列 / 共 N 条」',
            reason: '设计 main-v2#L863 有该组计数，但本仓网格无列多选能力，属功能缺口不是样式',
            keep: '页脚现为「共 N 行 · X ms」摘要',
            guardrail: '页脚摘要必须给出总行数（`共 N 行`），数字不得为 0 或空',
          }],
        }
      },
    },
    {
      // 320 不属于任何设计档位（narrow-v2 最小档 575），但「定义外」不等于不判：
      // 2026-11-15 用户裁决要求档外宽度不许用隐藏/NQ 了事，必须留真断言。
      id: 'M08-320-UNDEFINED', dim: 'V',
      mutation: '把 .db-query-result-actions 改成 flex:1 1 auto 并在页脚塞 180px 提示，320 下按钮被压缩裁切 → 命中测试与零溢出断言必须变红',
      designRef: 'narrow-v2 最小档 575（320 不在任何一份设计稿的档位内）+ 2026-11-15 用户裁决（档外宽度不得隐藏入口，NQ 之后必须留真断言）',
      expected: '320 视口：页脚容器 ≤300 时四个 data-db-action 锚点均在 DOM、可见、完整落在页脚盒内，且按钮中心 elementFromPoint 命中按钮自身（真可达，不是被裁到只剩边角）；动作组与页脚零横向溢出',
      run: async ({ page, viewport, theme }) => {
        if (viewport.width !== 320) {
          return { status: 'NOT-QUANTIFIABLE', actual: `视口=${viewport.width}：本条只针对 320 定义外宽度` }
        }
        const probe = await page.evaluate((selector) => {
          const foot = document.querySelector(selector)
          const actions = foot.querySelector('.db-query-result-actions')
          const box = foot.getBoundingClientRect()
          const items = [...foot.querySelectorAll('[data-db-action]')].map((node) => {
            const rect = node.getBoundingClientRect()
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            return {
              action: node.getAttribute('data-db-action'),
              display: getComputedStyle(node).display,
              inside: rect.width > 0 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5,
              hittable: !!hit && (hit === node || node.contains(hit)),
            }
          })
          return {
            container: foot.parentElement.clientWidth,
            items,
            actionsOverflow: actions.scrollWidth - actions.clientWidth,
            footOverflow: foot.scrollWidth - foot.clientWidth,
          }
        }, FOOT)
        const anchors = ['row-add', 'row-delete', 'row-save', 'row-discard']
        const reachable = anchors.filter((action) => probe.items.some((item) =>
          item.action === action && item.display !== 'none' && item.inside && item.hittable))
        const noOverflow = probe.actionsOverflow <= 1 && probe.footOverflow <= 1
        const missing = anchors.filter((action) => !reachable.includes(action))
        return {
          pass: missing.length === 0 && noOverflow,
          actual: `视口=320/${theme} 页脚容器=${probe.container} 可达=[${reachable.join(',') || '无'}]` +
            ` 不可达=[${missing.join(',') || '无'}] 动作组溢出=${probe.actionsOverflow} 页脚溢出=${probe.footOverflow}`,
        }
      },
    },
    {
      id: 'M08-C1', dim: 'C', mutation: '把 CellDetailViewer 的 isNull 分支改成显示 "0"，断言必须变红',
      designRef: 'E §9 C1（未知「—」≠ 0；NULL 必须与数值 0 可区分）',
      expected: 'NULL 单元格在详情面板中的正文是可辨识的未知标记（NULL 或 —），不等于 "0"',
      mutate: {
        file: 'src/client/cell-detail-viewer.tsx',
        find: "const raw = isNull ? 'NULL' : value === '' ? '\"\"' : (value ?? '')",
        replace: "const raw = isNull ? '0' : value === '' ? '\"\"' : (value ?? '')",
        description: '把 NULL 的正文渲染改成 "0"，未知与 0 不可区分的断言必须变红',
      },
      run: async ({ page }) => {
        // tbody 第 1 个 td 是行号列：第 2 行 remark（夹具里的 NULL）落在 td:nth-child(4)。
        await selectCell(page, 2, 4)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(`${VIEWER} .db-cell-detail`).first().waitFor({ state: 'visible', timeout: 3000 })
        const body = await page.locator(`${VIEWER} .db-cell-detail`).first().innerText()
        const text = body.trim()
        const pass = text !== '0' && (text === 'NULL' || text === '—' || text === 'null')
        return { pass, actual: `NULL 单元格正文="${text}"` }
      },
    },
    {
      id: 'M08-C2', dim: 'C', mutation: '把 .db-warning-note 的 border-left 去掉，断言必须变红',
      designRef: 'E §9 C2 + 裁决（「结果未知」= 2px 琥珀左指示条 + 琥珀边框 + 淡琥珀底，深浅两色都要能分辨）',
      expected: '未知写入警告：2px --db-warn 左条、上下边框为琥珀色、底色为淡琥珀（非透明）',
      run: async ({ page, theme, fixture }) => {
        if (typeof fixture?.unknownNotice !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 unknownNotice()，无法制造「结果未知」状态' }
        }
        // ≤300 档不再跳过：D55 之后维护入口在该档仍渲染且可达，未知写入链路四档都要真判。
        await fixture.unknownNotice()
        const snapshot = await measure(page)
        const note = snapshot?.warningNote
        if (!note) return { pass: false, actual: '未找到 .db-warning-note' }
        const warn = hexToRgb(design.colors.warn[theme] ?? '')
        const pass = near(note.borderLeftWidth, 2) && note.borderLeftColor === warn &&
          note.borderTopWidth > 0 && note.borderTopColor === warn &&
          note.bg !== 'rgba(0, 0, 0, 0)' && note.bg !== 'transparent'
        return {
          pass,
          actual: `左条=${note.borderLeftWidth}px/${note.borderLeftColor} 上框=${note.borderTopWidth}px/${note.borderTopColor} 底=${note.bg}；期望 2px/${warn} + 琥珀上框 + 淡琥珀底`,
        }
      },
    },
    {
      id: 'M08-C3', dim: 'C', mutation: '把 td.is-cell-match 的 background 改回旧 --db-search-match，断言必须变红',
      designRef: '设计 main-v2#L423-424（td.hit → --db-warn-tint；当前命中 inset 2px --db-warn）；E 的 R-M57 出处有误，已上报',
      expected: '命中单元格底色 = --db-warn-tint；当前命中额外有 2px --db-warn 内描边',
      run: async ({ page, theme }) => {
        await openFind(page)
        await page.locator(`${FIND} .db-grid-search-input`).fill('abc')
        await page.waitForFunction(() => document.querySelectorAll('td.is-cell-match').length > 0, undefined, { timeout: 5000 }).catch(() => {})
        const hits = await page.evaluate(() => {
          const match = document.querySelector('td.is-cell-match')
          const current = document.querySelector('td.is-cell-match-current')
          const note = (node) => (node ? getComputedStyle(node) : null)
          return {
            count: document.querySelectorAll('td.is-cell-match').length,
            matchBg: match ? note(match).backgroundColor : null,
            currentShadow: current ? note(current).boxShadow : null,
          }
        })
        const tint = hexToRgb(design.colors.warnTint[theme] ?? '')
        const warn = hexToRgb(design.colors.warn[theme] ?? '')
        const pass = hits.count > 0 && hits.matchBg === tint && !!hits.currentShadow &&
          hits.currentShadow.includes('2px') && hits.currentShadow.includes(warn)
        return { pass, actual: `命中=${hits.count} 底色=${hits.matchBg}（期望 ${tint}）当前命中描边=${hits.currentShadow}（期望含 2px ${warn}）` }
      },
    },
    {
      id: 'M08-F1', dim: 'F', mutation: '把 match.ts 的比较改成恒区分大小写，大写命中行失配（3→2），断言必须变红',
      designRef: `设计 main-v2#L829（Esc 前显示「1 / 3」）+ 实现计数格式 n/m`,
      expected: `真实键入 abc → 命中 ${FIXTURE.findHits} 处，计数显示 1/${FIXTURE.findHits}`,
      mutate: {
        file: 'src/client/grid-search/match.ts',
        // 大小写开关落地后，比较式变成三元：只翻 matchCase 分支不会有副作用，必须把默认分支也改成区分大小写。
        find: 'return (matchCase ? value : value.toLowerCase()).includes(needle)',
        replace: 'return value.includes(needle)',
        description: '把比较改成恒区分大小写：大写命中行 ABC 不再命中，计数与高亮格都必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        const input = page.locator(INPUT).first()
        await input.click()
        await page.keyboard.type('abc', { delay: 20 })
        await page.waitForFunction((selector) => /^\d+\/\d+$/.test(document.querySelector(selector)?.textContent?.trim() ?? ''), COUNT, { timeout: 3000 }).catch(() => {})
        const snapshot = await measure(page)
        const hits = await page.evaluate(() => document.querySelectorAll('td.is-cell-match').length)
        return { pass: snapshot?.count?.text === `1/${FIXTURE.findHits}` && hits === FIXTURE.findHits, actual: `计数=${snapshot?.count?.text}（期望 1/${FIXTURE.findHits}）命中格=${hits}` }
      },
    },
    {
      id: 'M08-F2', dim: 'F', mutation: '去掉 onNext 的滚动逻辑，流转后网格不滚动，断言必须变红',
      designRef: '设计 spec-v2#L674（n / m 与上一条/下一条归查找条）+ E §9 F2',
      expected: '↓/↑ 与「下一条」按钮切换当前命中，计数随之变化，网格滚到命中处',
      mutate: {
        file: 'src/client/query-result-grid.tsx',
        find: "    revealInScroller(scroller, cell.getBoundingClientRect(), { top: headerHeight })",
        replace: '    void cell',
        description: '去掉命中格的定位滚动，第 3 处命中不再被滚进可视区，断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        await page.locator(INPUT).first().fill('abc')
        await page.waitForFunction(() => document.querySelectorAll('td.is-cell-match').length > 0, undefined, { timeout: 3000 }).catch(() => {})
        const readScroll = () => page.evaluate(() => document.querySelector('.db-query-result-grid .db-grid-scroll')?.scrollTop ?? 0)
        const currentVisible = () => page.evaluate(() => {
          // 「滚到命中处」的判据是命中格落在滚动容器可视区内，而不是 scrollTop 变大：
          // 第 2 处命中可能本来就在视口里，scrollTop 不变也是对的，但必须真的看得见。
          const scroll = document.querySelector('.db-query-result-grid .db-grid-scroll')
          const cell = scroll?.querySelector('td.is-cell-match-current')
          if (!scroll || !cell) return { ok: false, reason: '无当前命中格' }
          const outer = scroll.getBoundingClientRect()
          const inner = cell.getBoundingClientRect()
          return { ok: inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5, top: Math.round(inner.top), bottom: Math.round(inner.bottom), boxBottom: Math.round(outer.bottom) }
        })
        const scrollBefore = await readScroll()
        await page.getByRole('button', { name: '下一条' }).first().click()
        await page.waitForFunction(() => (document.querySelector('.db-grid-search-count')?.textContent ?? '').trim().startsWith('2/'), undefined, { timeout: 3000 }).catch(() => {})
        const afterNext = (await page.locator(COUNT).first().innerText()).trim()
        const secondVisible = await currentVisible()
        const scrollAfter = await readScroll()
        await page.getByRole('button', { name: '下一条' }).first().click()
        await page.waitForFunction(() => (document.querySelector('.db-grid-search-count')?.textContent ?? '').trim().startsWith('3/'), undefined, { timeout: 3000 }).catch(() => {})
        const afterNext2 = (await page.locator(COUNT).first().innerText()).trim()
        // 第 3 处命中在第 41 行，一屏装不下：它必须触发真实滚动且落在可视区内。
        const thirdVisible = await currentVisible()
        const scrollThird = await readScroll()
        await page.getByRole('button', { name: '上一条' }).first().click()
        await page.waitForFunction(() => (document.querySelector('.db-grid-search-count')?.textContent ?? '').trim().startsWith('2/'), undefined, { timeout: 3000 }).catch(() => {})
        const afterPrev = (await page.locator(COUNT).first().innerText()).trim()
        const moving = afterNext === '2/3' && afterNext2 === '3/3' && afterPrev === '2/3'
        return {
          pass: moving && secondVisible.ok && thirdVisible.ok && scrollThird > scrollBefore,
          actual: `下一条=${afterNext}→${afterNext2} 上一条=${afterPrev} scrollTop ${scrollBefore}→${scrollAfter}→${scrollThird} 第3处可见=${thirdVisible.ok}`,
        }
      },
    },
    {
      id: 'M08-F3', dim: 'F', mutation: '让共享补偿函数对 Backspace 返回 null，宿主吞掉退格后值不变，断言必须变红',
      designRef: 'E §9 F3（真机曾红：宿主任 window 捕获阶段 preventDefault(Backspace)，产品需自己补偿删除）',
      expected: '真实键入 abc 后按一次 Backspace，输入值变为 ab（不是整段清空、也不是原样不动）',
      mutate: {
        file: 'src/client/text-input-delete.ts',
        // 落点必须在公共实现里：bar.tsx 只是委托层，改委托层测不到「宿主吞掉退格后仍删掉一个字符」。
        find: '    return { next: value.slice(0, start - 1) + value.slice(start), caret: start - 1 }',
        replace: '    return null',
        description: '让 Backspace 的补偿删除直接返回 null（宿主吞掉退格后输入值原样不动），断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        const input = page.locator(INPUT).first()
        await input.click()
        await page.keyboard.type('abc', { delay: 20 })
        await page.keyboard.press('Backspace')
        await page.waitForFunction((selector) => document.querySelector(selector)?.value === 'ab', INPUT, { timeout: 3000 }).catch(() => {})
        const value = await input.inputValue()
        return { pass: value === 'ab', actual: `Backspace 后值="${value}"（期望 "ab"）` }
      },
    },
    {
      id: 'M08-F4', dim: 'F', mutation: '把 Esc 分支改成只 stopPropagation 不调 onClose，断言必须变红',
      designRef: '设计 spec-v2#L698（Esc 只关查找条，不改网格选中）',
      expected: '按 Esc 后查找条关闭、输入清空，网格选中不变',
      mutate: {
        file: 'src/client/grid-search/bar.tsx',
        // 只锚这一行：外层条带上的 Esc 分支缩进不同（6 空格），12 空格这句只属于输入框分支。
        find: '            onClose()',
        replace: '            void 0',
        description: '输入框里的 Esc 只拦事件不调 onClose：查找条不关，断言必须变红',
      },
      run: async ({ page }) => {
        // 网格的选中格标记是 td.is-cell-selected（DataGrid 的 cellClass），不是 is-selected / aria-selected。
        const readSelected = () => page.evaluate(() => {
          const cell = document.querySelector('.db-query-result-grid .db-grid-scroll td.is-cell-selected')
          return cell ? `${cell.dataset.row}:${cell.dataset.col}` : ''
        })
        // 顺序要紧：openFind 会点一下网格拿焦点，点击本身就会改选中格。先开查找条再选格，
        // 否则「选中没变」测到的是我自己的点击，而不是 Esc 的行为。
        await openFind(page)
        await selectCell(page, 2, 2)
        const selectedBefore = await readSelected()
        await page.locator(INPUT).first().fill('abc')
        await page.locator(INPUT).first().press('Escape')
        await page.locator(FIND).first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
        const snapshot = await measure(page)
        const selectedAfter = await readSelected()
        return {
          // Esc 只关查找条：关掉这一条，选中格必须还是同一个格子，不能被清空也不能跳到别处。
          pass: snapshot?.findOpen !== true && selectedBefore !== '' && selectedAfter === selectedBefore,
          actual: `查找条仍在=${snapshot?.findOpen} 选中格 ${selectedBefore || '无'}→${selectedAfter || '无'}`,
        }
      },
    },
    {
      id: 'M08-F5', dim: 'F', mutation: '把 copy() 改成复制空串，断言必须变红',
      designRef: '设计 spec-v2#L274（详情面板含「复制」）+ E §9 F5（E 写「复制摘要」，设计无该入口，缺口见 designGaps）',
      expected: '点详情面板「复制」后剪贴板 = 该单元格原文',
      mutate: {
        file: 'src/client/cell-detail-viewer.tsx',
        find: "const text = isNull ? 'NULL' : value === '' ? '' : (value ?? '')",
        replace: "const text = ''",
        description: '把详情「复制」改成复制空串，剪贴板比对必须变红',
      },
      run: async ({ page }) => {
        await selectCell(page, 3, 2)
        const cellText = (await page.locator('.db-grid-scroll tbody tr:nth-child(3) td:nth-child(2)').first().innerText()).trim()
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied = text } } })
        })
        await page.locator(`${VIEWER} .db-cell-detail-actions`).getByRole('button', { name: /复制/ }).first().click()
        await page.waitForFunction(() => typeof window.__copied === 'string', undefined, { timeout: 3000 }).catch(() => {})
        const copied = await page.evaluate(() => window.__copied ?? null)
        return {
          pass: typeof copied === 'string' && copied.trim() === cellText,
          actual: `剪贴板=${JSON.stringify(copied)} 单元格=${JSON.stringify(cellText)}`,
          designGaps: [{
            id: 'DESIGN-GAP-m08-F5',
            title: '「复制摘要」入口',
            reason: '设计 main-v2#L858-863 页脚无复制动作，复制在结果头（m06）与详情面板（spec-v2#L274）；E §9 F5 的「复制摘要」无设计出处',
            keep: '详情面板「复制」',
            guardrail: '详情面板复制必须与单元格原文逐字一致',
          }],
        }
      },
    },
    {
      id: 'M08-F6', dim: 'F', mutation: '把 WarningNote 的 className 从 db-warning-note 改成 db-warning-note-off，断言必须变红',
      designRef: 'E §9 F6（超限/未知写入时出现「结果未知」提示）',
      expected: '出现「结果未知」警告块，且块内给出原操作与核验入口',
      mutate: {
        file: 'src/client/sql/unknown-grid-notice.tsx',
        // 旧写法 `if (false) return null` 是空操作：新增分支永不可达，页面不会变，断言自然恒绿。
        // 换成改 className：节点真的不再是 .db-warning-note，量具必然读不到。
        find: '<aside className="db-warning-note"',
        replace: '<aside className="db-warning-note-off"',
        description: '把警告块的 className 改掉（节点不再匹配 .db-warning-note），断言必须变红',
      },
      run: async ({ page, fixture }) => {
        if (typeof fixture?.unknownNotice !== 'function') {
          return { status: 'NOT-QUANTIFIABLE', actual: '夹具未提供 unknownNotice()，无法制造「结果未知」状态' }
        }
        // ≤300 档不再跳过：D55 之后维护入口在该档仍渲染且可达，未知写入链路四档都要真判。
        await fixture.unknownNotice()
        const snapshot = await measure(page)
        const note = snapshot?.warningNote
        const hasAction = await page.locator(`${WARNING_NOTE} button`).count()
        return { pass: !!note && note.text.includes('结果未知') && hasAction > 0, actual: `警告文案="${note?.text ?? ''}" 核验按钮=${hasAction}` }
      },
    },
    {
      id: 'M08-I1', dim: 'I', mutation: '把「展开字段详情」按钮的 onClick 去掉，断言必须变红',
      designRef: `设计 spec-v2#L378/L424（预览条 ↔ 展开面板）+ L898（${collapsed} ↔ ${detail}）`,
      expected: '点预览条「展开字段详情」从 24 条切到 150 面板；点面板「收起字段详情」回到 24 条',
      mutate: {
        file: 'src/client/cell-detail-viewer.tsx',
        find: '    onClick={() => onExpandedChange(true)}',
        replace: '    onClick={() => undefined}',
        description: '把预览条「展开字段详情」的 onClick 去掉，展开/收起断言必须变红',
      },
      run: async ({ page, viewport, theme }) => {
        await selectCell(page, 2, 2)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(VIEWER).first().waitFor({ state: 'visible', timeout: 3000 })
        const expandedSnap = await measure(page)
        // 设计 150 是「详情内容」高；面板总高 = 内容 + 分隔条（V6 已单独钉住 154/4 的拆分）。
        // 直接拿 viewer 的盒子高去比 150 会把分隔条算进内容，属于量错盒子。
        const expandedHeight = expandedSnap?.viewer?.h == null ? undefined
          : expandedSnap.viewer.h - (expandedSnap?.resizer?.h ?? 0)
        await page.getByRole('button', { name: '收起字段详情' }).first().click()
        await page.locator(PREVIEW).first().waitFor({ state: 'visible', timeout: 3000 })
        const collapsedHeight = (await measure(page))?.preview?.h
        return { pass: near(expandedHeight, detail) && near(collapsedHeight, collapsed), actual: `视口=${viewport.width}/${theme} 展开内容=${round(expandedHeight)}（期望 ${detail}）收起=${round(collapsedHeight)}（期望 ${collapsed}）` }
      },
    },
    {
      id: 'M08-I2', dim: 'I', mutation: '把 onResize 的像素换算改成 ×2，断言必须变红',
      designRef: '设计 spec-v2#L898（字段详情可拖高）+ E §9 I2（位移 1:1）',
      expected: `拖分隔条上移 40px，面板高度 +40（150→190），误差 ≤1`,
      mutate: {
        file: 'src/client/cell-detail-viewer.tsx',
        find: '    onHeightChange(Math.round(dragOrigin.current + start.clientY - current.clientY))',
        replace: '    onHeightChange(Math.round(dragOrigin.current + (start.clientY - current.clientY) * 2))',
        description: '把拖动位移换算改成 ×2，40px 拖动变成 80px，1:1 断言必须变红',
      },
      run: async ({ page }) => {
        await selectCell(page, 2, 2)
        await page.getByRole('button', { name: '展开字段详情' }).first().click()
        await page.locator(RESIZER).first().waitFor({ state: 'visible', timeout: 3000 })
        const before = (await measure(page))?.viewer?.h
        const box = await page.locator(RESIZER).first().boundingBox()
        if (!box) return { pass: false, actual: '未找到分隔条' }
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 8 })
        await page.mouse.up()
        await page.waitForFunction(([selector, expected]) => {
          const node = document.querySelector(selector)
          return node ? Math.abs(node.getBoundingClientRect().height - expected) <= 1 : false
        }, [VIEWER, (before ?? detail) + 40], { timeout: 3000 }).catch(() => {})
        const after = (await measure(page))?.viewer?.h
        return { pass: near(after - before, 40, 1), actual: `拖前=${round(before)} 拖后=${round(after)} 差=${round(after - before)}（期望 40）` }
      },
    },
    {
      id: 'M08-I4', dim: 'I', mutation: '把 onClose 里的 grid focus 去掉，断言必须变红',
      designRef: '设计 spec-v2#L698（Esc 关查找条）+ E §9 I4（关闭后焦点回网格）',
      expected: 'Esc 与条尾可见关闭钮都能关闭查找条：关后焦点回 .db-grid-scroll、命中高亮清零；Ctrl+F 重开后输入值/计数/高亮均无残留',
      mutate: {
        file: 'src/client/query-result-grid.tsx',
        find: "root.current?.querySelector<HTMLElement>('.db-grid-scroll')?.focus({ preventScroll: true })",
        replace: 'void 0',
        description: '去掉关闭查找条后的网格回焦，焦点断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        // 路径一：Esc 仍然关闭（既有语义不能因为新增关闭钮而失效）。
        await page.locator(INPUT).first().press('Escape')
        await page.locator(FIND).first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
        const escFocus = await page.evaluate(() => !!document.activeElement?.closest('.db-grid-scroll'))
        // 路径二：条尾可见关闭钮。先造命中，再点 ×。
        await openFind(page)
        const menu = page.locator(`${FIND} .db-grid-search-menu`)
        if (!(await menu.count())) await page.locator(`${FIND} .db-grid-search-scope>button`).first().click()
        await page.locator(`${FIND} .db-grid-search-menu label`).filter({ hasText: '查找数据' }).first().click()
        const input = page.locator(INPUT).first()
        await input.fill('abc')
        await page.waitForFunction(() => document.querySelectorAll('.db-query-result-grid td.is-cell-match').length > 0, undefined, { timeout: 3000 }).catch(() => {})
        const hitsBefore = await page.locator('.db-query-result-grid td.is-cell-match').count()
        await page.locator(`${FIND} > button[aria-label="关闭查找"]`).first().click()
        await page.locator(FIND).first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
        const closed = await page.evaluate(() => ({
          bars: document.querySelectorAll('.db-query-result-search-slot .db-grid-search').length,
          hits: document.querySelectorAll('.db-query-result-grid td.is-cell-match').length,
          focus: !!document.activeElement?.closest('.db-grid-scroll'),
        }))
        // 重开：输入值、计数、列头/单元格高亮都必须是空的。
        await openFind(page)
        const reopened = await page.evaluate((selector) => {
          const bar = document.querySelector(selector)
          return {
            visible: !!bar,
            value: bar?.querySelector('.db-grid-search-input')?.value ?? null,
            count: bar?.querySelector('.db-grid-search-count')?.textContent?.trim() ?? null,
            headerMatch: document.querySelectorAll('.db-query-result-grid th.is-column-header-match').length,
            cellMatch: document.querySelectorAll('.db-query-result-grid td.is-cell-match').length,
          }
        }, FIND)
        const pass = escFocus && hitsBefore > 0 && closed.bars === 0 && closed.hits === 0 && closed.focus
          && reopened.visible && reopened.value === '' && reopened.count === '' &&
          reopened.headerMatch === 0 && reopened.cellMatch === 0
        return {
          pass,
          actual: `Esc 关后回焦=${escFocus}；× 前命中=${hitsBefore} 关后 条=${closed.bars} 命中=${closed.hits} 回焦=${closed.focus}；重开 可见=${reopened.visible} 值="${reopened.value}" 计数="${reopened.count}" 列头高亮=${reopened.headerMatch} 单元格高亮=${reopened.cellMatch}`,
        }
      },
    },
    {
      id: 'M08-I5', dim: 'I', mutation: '把字段候选的输入过滤换成 fields.slice()（永远平铺全部列名），过滤/空态/键盘选中三处必须一起变红',
      designRef: '设计 main-v2#L921-931（查找条件「查找字段」：范围仍是列名单选，不改语义）+ E §9（查找字段只在列名范围匹配）',
      expected: '「查找字段」候选输入即过滤（大小写不敏感）：NAM→仅 name；zzz→显示「无匹配字段」；a 后 ↓+Enter 选中 remark，列头高亮只落在 remark 列',
      mutate: {
        file: 'src/client/grid-search/bar.tsx',
        find: 'fields.filter(name => name.toLowerCase().includes(fieldQuery))',
        replace: 'fields.slice()',
        description: '去掉字段候选的输入过滤（候选恒为全部列名），过滤/空态/键盘选中断言必须变红',
      },
      run: async ({ page }) => {
        await openFind(page)
        // 切到「查找字段」走真实条件下拉（点击 label 触发 radio onChange），不碰组件内部状态。
        await page.locator(`${FIND} .db-grid-search-scope>button`).first().click()
        await page.locator(`${FIND} .db-grid-search-menu label`).filter({ hasText: '查找字段' }).first().click()
        const input = page.locator(INPUT).first()
        await input.click()
        await page.locator(`${FIND} .db-grid-search-fields`).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
        const items = page.locator(`${FIND} .db-grid-search-fields-item`)
        // 大小写不敏感：输入大写 NAM 也应只剩 name。
        await input.fill('NAM')
        await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, `${FIND} .db-grid-search-fields-item`, { timeout: 3000 }).catch(() => {})
        const upper = await items.allInnerTexts()
        // 空态：无匹配时浮层必须给出明确文案，不能只剩空白。
        await input.fill('zzz')
        await page.locator(`${FIND} .db-grid-search-fields-empty`).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
        const emptyText = (await page.locator(`${FIND} .db-grid-search-fields-empty`).first().innerText().catch(() => '')).trim()
        // 键盘：a 命中 name/remark 两项，↓ 移到第 2 项，Enter 确认后列头高亮只能落在 remark（data-col=2）。
        await input.fill('a')
        await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 2, `${FIND} .db-grid-search-fields-item`, { timeout: 3000 }).catch(() => {})
        const filtered = await items.allInnerTexts()
        await input.press('ArrowDown')
        await input.press('Enter')
        const value = await input.inputValue()
        const headers = await page.evaluate((selector) => [...document.querySelectorAll(selector)]
          .map(node => node.getAttribute('data-col')), '.db-query-result-grid .db-data-grid th.is-column-header-match')
        const pass = upper.join('|') === 'name' && emptyText === '无匹配字段' &&
          filtered.join('|') === 'name|remark' && value === 'remark' && headers.join('|') === '2'
        return {
          pass,
          actual: `NAM→${JSON.stringify(upper)}（期望 ["name"]）zzz 空态="${emptyText}"（期望 无匹配字段）a→${JSON.stringify(filtered)}（期望 ["name","remark"]）↓+Enter→${JSON.stringify(value)}（期望 "remark"）表头高亮列=${JSON.stringify(headers)}（期望 ["2"]）`,
        }
      },
    },
  ]

  // 逐档取证：runner 的报表把「4 视口 × 2 主题」折叠成一条断言，只留首个通过/失败记录的 actual，
  // 320 与 575 的读数会互相覆盖（V4 的 320 右内距争议正因此无法在报告里对账）。
  // 包装一层记录每次执行的原始结果，单跑后落一份 sidecar，供四档逐条引用；判据与 pass 表达式不动。
  const tiers = []
  const observed = checks.map((check) => ({
    ...check,
    run: async (ctx) => {
      const output = await check.run(ctx)
      tiers.push({
        id: check.id,
        width: ctx.viewport.width,
        theme: ctx.theme,
        status: output?.status ?? (output?.pass === true ? 'PASS' : 'FAIL'),
        actual: output?.actual ?? '',
      })
      return output
    },
  }))

  const summary = await runModule('m08', {
    regions: REGIONS,
    viewports: VIEWPORTS,
    theme: THEMES,
    fixture: FIXTURE,
    checks: observed,
    // 纯几何/样式类（必须临时改 style.css 分片或产物）仍待样式窗口，其余已做 TS/TSX 侧变异取证；
    // 每条取证完成后从这里删 id。
    unverifiedByMutation: [
      // 纯几何/样式类：要改 style.css 分片或产物，等样式窗口发号后再落刀。
      'M08-V1', 'M08-V3', 'M08-V4', 'M08-V5', 'M08-V7',
      'M08-C2', 'M08-C3',
      // 该条只写了变异文字、没有可执行的 mutate（find/replace）：样式窗口补齐后从这里删。
      'M08-320-UNDEFINED',
    ],
  })

  // 单条变异跑（VERIFY_ONLY）只覆盖部分断言，落盘会拿半份记录覆盖整轮口径，故只在整模块跑时写。
  if (!process.env.VERIFY_ONLY) {
    await writeFile(new URL('../../verify-report/m08-tier-readings.json', import.meta.url),
      `${JSON.stringify({ ranAt: new Date().toISOString(), tiers }, null, 2)}\n`)
  }
  return summary
}

run().catch((error) => {
  console.error('[m08] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
