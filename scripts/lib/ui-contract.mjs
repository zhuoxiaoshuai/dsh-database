/**
 * UI 契约数值唯一真源（2026-12-11 起）。
 *
 * 为什么需要这个文件：
 *   验收脚本原先各自内联尺寸与色值（26 / 21 / 180 / 38 / rgb(...)），
 *   改一次设计要改十几处，且 `.trae` 设计稿不入库，跨机器无法复现期望值。
 *   现统一：**期望值只在这里改**；脚本通过 import 消费，不再写死。
 *
 * 取值口径：
 *   - 颜色一律 RGB 字符串，取自 src/client/workspace/parts/theme/theme-tokens.ts
 *     （浏览器 computed style 输出 rgb(r, g, b)，脚本按三通道比较）。
 *   - 尺寸单位 px，取自 src/client/style.css 的 `.db-workbench` 刻度块与布局常量。
 *   - 本文件是“当前实现应满足的值”，不是“设计愿望”；两者不一致时先改实现再改这里。
 *
 * 变更纪律：
 *   改这里 = 改验收契约。必须同步 src/client/style.css / theme-tokens.ts，
 *   并跑 test:region、test:plugin-ui、verify:m06/m09/m14 确认计数无漂移。
 */

/** 布局与刻度。键名按“组件域”分组，避免脚本里出现散装数字。 */
export const UI = Object.freeze({
  /** 页签条 28px：design/mockup-2026-12-17/query-header-design.md §3 / §4（页签条 28 + 白卡卡头 28）。 */
  tabs: Object.freeze({ strip: 28, tab: 28, close: 16, dirty: 5, padX: 8, gap: 4 }),
  status: Object.freeze({ height: 24, font: 11, gap: 10 }),
  /** 结果头整行高 = 页签高 + 1px 底线（--db-rtab-height:35 + 1）。 */
  resultHead: 36,
  grid: Object.freeze({ row: 27, head: 30, rowNumber: 36 }),
  control: Object.freeze({
    height: 26,
    /** 窄容器下 --db-control-height 收到 24（style.css 的 640 档），保持独立。 */
    inline: 24,
    /** 查询页卡头整行 28（query-header-design.md §3：卡头 28、运行 24、scope 搜索框 18）。 */
    toolbar: 28,
    toolbarNarrow: 28,
    /** 命令条动作按钮 24、主按钮 24、scope 内搜索框 18。 */
    action: 24,
    picker: 18,
    secondary: 26,
    ghost: 26,
    icon: 26,
    iconNarrow: 24,
  }),
  /** 圆角：控件 / 面板 / 浮层（theme-tokens.ts 的 --db-radius-*）。 */
  radius: Object.freeze({ control: 6, panel: 8, overlay: 10 }),
  /** 左栏：content 为拖拽内容宽，wide/compact 为含 gutter + 滚动槽 + 边框的外宽。 */
  sidebar: Object.freeze({ content: 236, compactContent: 176, wide: 257, compact: 197, connRow: 28, treeRow: 28, search: 22 }),
})

/**
 * 语义色。key 与 theme-tokens.ts 的 `--db-*` 一一对应（去掉前缀、驼峰化）。
 * 只有 light 参与多数断言（深色由 style gate 的对比度规则覆盖），但两套都列全，避免二次查找。
 */
export const PALETTE = Object.freeze({
  light: Object.freeze({
    bg: 'rgb(245, 247, 250)',
    panel: 'rgb(255, 255, 255)',
    editor: 'rgb(255, 255, 255)',
    surface: 'rgb(251, 252, 254)',
    overlay: 'rgb(255, 255, 255)',
    nav: 'rgb(238, 242, 247)',
    hover: 'rgb(241, 245, 250)',
    sel: 'rgb(225, 235, 251)',
    text: 'rgb(27, 36, 46)',
    muted: 'rgb(85, 97, 110)',
    mutedStrong: 'rgb(72, 83, 95)',
    placeholder: 'rgb(102, 114, 127)',
    line: 'rgb(226, 232, 239)',
    lineStrong: 'rgb(201, 212, 223)',
    gridLine: 'rgb(231, 237, 243)',
    controlLine: 'rgb(124, 139, 157)',
    accent: 'rgb(37, 99, 235)',
    onAccent: 'rgb(255, 255, 255)',
    accentHover: 'rgb(29, 78, 216)',
    tint: 'rgb(230, 238, 252)',
    ok: 'rgb(31, 122, 69)',
    warn: 'rgb(154, 74, 8)',
    error: 'rgb(180, 35, 24)',
    info: 'rgb(26, 95, 168)',
    okTint: 'rgb(230, 242, 234)',
    warnTint: 'rgb(247, 237, 225)',
    errorTint: 'rgb(251, 233, 231)',
    infoTint: 'rgb(231, 240, 250)',
    diffAdd: 'rgb(230, 242, 234)',
    diffRemove: 'rgb(251, 233, 231)',
    diffAddText: 'rgb(22, 101, 52)',
    diffRemoveText: 'rgb(153, 27, 27)',
  }),
  dark: Object.freeze({
    bg: 'rgb(20, 24, 30)',
    panel: 'rgb(29, 34, 42)',
    editor: 'rgb(27, 32, 40)',
    surface: 'rgb(35, 42, 51)',
    overlay: 'rgb(29, 34, 42)',
    nav: 'rgb(34, 40, 49)',
    hover: 'rgb(42, 49, 59)',
    sel: 'rgb(47, 65, 96)',
    text: 'rgb(243, 246, 250)',
    muted: 'rgb(183, 193, 205)',
    mutedStrong: 'rgb(220, 227, 234)',
    placeholder: 'rgb(138, 150, 163)',
    line: 'rgb(51, 59, 69)',
    lineStrong: 'rgb(74, 84, 96)',
    gridLine: 'rgb(44, 51, 60)',
    controlLine: 'rgb(166, 177, 190)',
    accent: 'rgb(107, 170, 255)',
    onAccent: 'rgb(19, 24, 32)',
    accentHover: 'rgb(140, 190, 255)',
    tint: 'rgb(42, 58, 80)',
    ok: 'rgb(123, 221, 138)',
    warn: 'rgb(240, 183, 94)',
    error: 'rgb(255, 180, 169)',
    info: 'rgb(121, 188, 242)',
    okTint: 'rgb(31, 58, 40)',
    warnTint: 'rgb(69, 56, 33)',
    errorTint: 'rgb(69, 40, 40)',
    infoTint: 'rgb(32, 52, 74)',
    diffAdd: 'rgb(31, 58, 40)',
    diffRemove: 'rgb(69, 40, 40)',
    diffAddText: 'rgb(163, 242, 174)',
    diffRemoveText: 'rgb(255, 208, 200)',
  }),
})
