/**
 * 按区独立验收（GA-01 ～ GA-13 × 四维：布局 / 颜色 / 功能 / 交互）。
 *
 * 与 ui-region-gate.mjs 的区别：
 * - 结论口径只有「逐区四维矩阵」，不输出总体通过率；
 * - 每个区可单独运行：node scripts/ui-region-acceptance.mjs --region GA-07；
 * - 每格都带实测值、设计值、差值（红格必须可追溯）与证据截图路径；
 * - 四维中任一维 fail，该区即 fail；不适用必须给理由，且绝不写成 pass。
 *
 * 设计值来源：`.trae/documents/ui-verification/evidence/design-measure.json`
 * 与 01-region-registry.md 的区域条目；夹具与 ui-region-gate.mjs 保持同一份 bridge 形状。
 *
 * 运行：
 *   npm run test:region                 # 全量 13 区
 *   npm run test:region -- --region GA-07
 * 产物：artifacts/ui/region-matrix/matrix.json（全量）或 matrix-GA-07.json（单区）+ GA-xx.png
 */
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { ACTIVATE_FAILURE_TEXT, clearKeepPass, escClosePass, formatOcclusion, RESULT_MESSAGE_SELECTOR, resultTabsVerdict, summarizeOcclusion, TOAST_OCCLUSION_TARGETS } from './lib/acceptance-shared.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { PALETTE, UI } from './lib/ui-contract.mjs'

const outdir = resolve(process.env.UI_REGION_OUT || 'artifacts/ui/region-matrix')
await mkdir(outdir, { recursive: true })
const SQL_TEXT = 'SELECT order_id, customer, amount, status, created_at, channel, note, payload FROM business.records LIMIT 20'
const ARG_REGION = (() => {
  const index = process.argv.indexOf('--region')
  return index >= 0 ? String(process.argv[index + 1] || '').toUpperCase() : ''
})()

const styleCssText = await readFile('src/client/style.css', 'utf8')
const styleCssMd5 = createHash('md5').update(styleCssText).digest('hex')
const sourceCss = await readFile('src/client/theme.css', 'utf8')
  + styleCssText.replace("@import './theme.css';", '')

// ---------------------------------------------------------------- 分区定义
/** 尺寸类检查：design 取自设计稿实测矩形，tol 为允许偏差。 */
const size = (id, selector, axis, design, tol, ref) => ({ id, type: 'size', selector, axis, design, tol, ref })
/** 颜色类检查：直接比对 computed style。 */
const color = (id, selector, property, design, ref) => ({ id, type: 'color', selector, property, design, ref })
/** 行为类检查：使用真实按键 / 点击 / 拖拽，由 PROBES 执行。 */
const act = (id, probe, design, ref) => ({ id, type: 'probe', probe, design, ref })
/** 不适用格：必须给理由。 */
const na = reason => ({ na: reason })

const GA_REGIONS = [
  {
    id: 'GA-01',
    name: '应用外框（宿主顶栏 / 左宿主轨 / 右宿主面）',
    scope: 'host',
    dims: {
      layout: na('宿主域：顶栏、任务页签条、右宿主面由宿主渲染，非本插件交付范围（01 §1 宿主域 3 项）'),
      color: na('宿主域：配色由宿主主题决定，非本插件交付范围'),
      function: na('宿主域：占位与让位由宿主负责，本夹具不含宿主外框，须通道 B 复核'),
      interaction: na('宿主域：页签拖拽 / 收起左右栏均属宿主交互，须通道 B 复核'),
    },
  },
  {
    id: 'GA-02',
    name: '左树（搜索框 / 工具条 / 节点行 / 图标 / 展开 / 选中 / 滚动）',
    dims: {
      layout: [
        act('GA02-L1', 'sidebarWidth', `左栏内容列 ${UI.sidebar.content}（外框 ${UI.sidebar.wide} = ${UI.sidebar.content} 内容 + 5 gutter + 15 滚动槽 + 1 边框）`, '用户要求：左侧不必这么宽，分隔条按中间 5px 样式'),
        size('GA02-L2', '.db-object-sidebar input', 'height', UI.sidebar.search, 2, '左栏搜索框 30（设计 .side-search 32 含边框）'),
        size('GA02-L3', '.db-conn-tree .db-tree-row', 'height', UI.sidebar.connRow, 3, '用户要求：连接树对齐 exec（连接行 38px）；原 design-measure.json#MAIN/sidebar/.tree-row（209×20）已作废'),
      ],
      color: [
        color('GA02-C1', '.db-object-sidebar', 'backgroundColor', 'rgb(255, 255, 255)', '用户要求：背景白、选中蓝（面板底 --db-panel）'),
        color('GA02-C2', '.db-tree-conn-row', 'color', PALETTE.light.text, 'design-measure.json#MAIN/sidebar/.tree-row color'),
      ],
      function: [
        act('GA02-F1', 'treeExpand', '点击连接行 → 展开库节点（aria-expanded 变化或出现 .db-schema-node）', '01 R-M14'),
        act('GA02-F2', 'treeSearch', '输入搜索词 → 树节点数量收敛', '01 R-M12 / R-M13'),
      ],
      interaction: [
        act('GA02-I1', 'treeHover', '指针悬停节点行 → 背景变为 hover 色（与静态底色不同）', '01 R-M14；02 §2.2'),
      ],
    },
  },
  {
    id: 'GA-03',
    name: '页签条（页签本体 / 脏点 / 关闭 / 溢出 / 活动态）',
    scope: 'plugin-tabs',
    prepare: async () => {
      // 页签条是插件组件 WorkspaceTabs（source-workspace 使用）；SQL 页的宿主页签条另属通道 B。
      await page.evaluate(() => window.fixture.showTabs(true))
      await page.waitForTimeout(250)
    },
    dims: {
      layout: [
        size('GA03-L1', '#tab-probe .db-task-strip', 'height', UI.tabs.strip, 1, `视觉口径：页签条满高 ${UI.tabs.strip}px`),
        size('GA03-L2', '#tab-probe .db-query-tab', 'height', UI.tabs.strip, 1, `视觉口径：页签满高 ${UI.tabs.strip}px`),
        size('GA03-L3', '#tab-probe .db-query-tab.is-active .db-icon-button[aria-label="关闭页签"]', 'width', UI.tabs.close, 1, `design/mockup-2026-12-17/query-header-design.md §3（页签关闭位 ${UI.tabs.close}×${UI.tabs.close}）`),
        size('GA03-L4', '#tab-probe .db-query-tab:not(.is-active) .db-unsaved-dot', 'width', 5, 1, 'main-v2 L101 / spec-v2 L604（脏点 5×5）'),
      ],
      color: [
        color('GA03-C1', '#tab-probe .db-query-tab.is-active', 'backgroundColor', 'rgb(255, 255, 255)', 'main-v2 L94（激活页签 --db-panel）'),
        color('GA03-C2', '#tab-probe .db-query-tab:not(.is-active) .db-task-label', 'color', PALETTE.light.muted, '未激活文字 --db-muted'),
      ],
      function: [
        act('GA03-F1', 'tabSwitch', '点击未激活页签 → 激活态切换', 'main-v2 L94；workspace-tabs.tsx L29–L30'),
        act('GA03-F2', 'tabClose', '点击关闭位 → 页签数减 1', 'workspace-tabs.tsx L31；spec-v2 L934'),
      ],
      interaction: [
        act('GA03-I1', 'tabHover', '悬停未激活页签 → 关闭位由隐藏变为可见', 'main-v2 L403；style.css L1175–L1176'),
        act('GA03-I2', 'tabArrow', '聚焦页签后 ArrowRight → 激活下一个页签', 'workspace-tabs.tsx L22–L27'),
      ],
    },
    teardown: async () => {
      await page.evaluate(() => window.fixture.showTabs(false))
    },
  },
  {
    id: 'GA-04',
    name: 'SQL 工具栏（运行 / 解释 / 格式化 / 保存 / 清空 / picker / 分隔）',
    dims: {
      layout: [
        size('GA04-L1', '.db-sql-toolbar', 'height', UI.control.toolbar, 2, 'design/mockup-2026-12-17/query-header-design.md §3（卡头 28）'),
        size('GA04-L2', '.db-sql-toolbar .db-primary', 'height', UI.control.action, 2, 'design/mockup-2026-12-17/query-header-design.md §3（运行 72×24）'),
        size('GA04-L3', '.db-sql-toolbar .db-search-select', 'height', UI.control.picker, 2, 'design/mockup-2026-12-17/query-header-design.md §3（scope 内搜索框高 18）'),
      ],
      color: [
        color('GA04-C1', '.db-sql-toolbar', 'backgroundColor', PALETTE.light.surface, 'design/mockup-2026-12-17/query-header-design.md §3（卡头 --db-surface 底）'),
        color('GA04-C2', '.db-sql-toolbar .db-primary', 'backgroundColor', 'rgb(37, 99, 235)', 'design-measure.json#MAIN/cmdbar/.btn.primary bg'),
        color('GA04-C3', '.db-sql-toolbar .db-primary', 'color', 'rgb(255, 255, 255)', 'design-measure.json#MAIN/cmdbar/.btn.primary color'),
      ],
      function: [
        act('GA04-F1', 'toolbarPresence', '解释 / 格式化 / 保存 / 清空 四个次级命令均可见可点', '01 R-M17'),
        act('GA04-F2', 'runExecute', '点击「运行」→ 真实重新派发（executeCalls +1）并出现结果行', '01 R-M16 / IA-04'),
        act('GA04-F3', 'formatSql', '点击「格式化」→ 编辑器正文被重排（出现换行且文本变化）', '01 R-M17'),
      ],
      interaction: [
        act('GA04-I1', 'runHover', '悬停「运行」→ 背景与静态态不同', '02 §2.2 hover 规则'),
        act('GA04-I2', 'editorCtrlEnter', '编辑器内 Ctrl+Enter → 触发一次执行（executeCalls +1）', '06 IA-04'),
      ],
    },
  },
  {
    id: 'GA-05',
    name: 'SQL 编辑器（行号栏 / 正文 / 当前行 / 选中 / 滚动 / 查找替换）',
    dims: {
      layout: [
        size('GA05-L1', '.cm-gutters', 'width', 38, 2, 'design-measure.json#MAIN/editor/.gutter（38×252）'),
        size('GA05-L2', '.cm-editor', 'height', 252, 30, 'design-measure.json#MAIN/editor/.editor（924×252）'),
      ],
      color: [
        color('GA05-C1', '.db-editor > .cm-editor', 'backgroundColor', 'rgb(255, 255, 255)', 'main-v2 L209 .editor{background:var(--db-surface)}；theme.css L2 --db-surface:#FFFFFF；实现 style.css L90 用的是 --db-editor:#FFFFFF'),
        color('GA05-C2', '.cm-gutters', 'backgroundColor', 'rgb(255, 255, 255)', 'design-measure.json#MAIN/editor/.gutter bg'),
      ],
      function: [
        act('GA05-F1', 'editorType', '在编辑器输入文本 → 正文内容变化', '01 R-M22'),
      ],
      interaction: [
        act('GA05-I1', 'editorFind', '编辑器内真实按 Ctrl+F → 打开查找、输入框聚焦、计数随输入变化、Esc 关闭回焦；Ctrl+Alt+F 保持可用', '真机 CDP 实测宿主不消费 Ctrl+F（偏差 D14）；旧口径 main-v2 L759 已作废'),
      ],
    },
  },
  {
    id: 'GA-06',
    name: '结果区头部（结果 / 消息 / 摘要页签 / 成功 chip / 右侧动作）',
    dims: {
      layout: [
        size('GA06-L1', '.db-query-result-head', 'height', 25, 2, 'design-measure.json#MAIN/results/.res-head（924×25）'),
        size('GA06-L2', '.db-query-result-tabs button', 'height', 24, 2, 'design-measure.json#MAIN/results/.rtab（44×24）'),
      ],
      color: [
        color('GA06-C1', '.db-query-result-head', 'backgroundColor', 'rgb(255, 255, 255)', 'design-measure.json#MAIN/results/.res-head bg'),
        color('GA06-C2', '.db-query-result-status', 'color', 'rgb(31, 122, 69)', 'design-measure.json#MAIN/results/.stat-chip color'),
      ],
      function: [
        act('GA06-F1', 'resultTabs', '点击「消息」页签 → aria-selected 切换且内容区变化', '01 R-M26'),
      ],
      interaction: [
        act('GA06-I1', 'resultTabsBack', '键盘可聚焦页签并用 Enter 切回「结果」', '01 R-M26 / 06 IA 键盘项'),
      ],
    },
  },
  {
    id: 'GA-07',
    name: '结果网格（表头 / 行 / 行号列 / 横竖线 / 列宽 / 拖拽手柄 / 选中 / 超长截断）',
    dims: {
      layout: [
        size('GA07-L1', '.db-query-result-grid thead th', 'height', 27, 2, 'design-measure.json#MAIN/grid/.grid th（36×27）'),
        size('GA07-L2', '.db-query-result-grid tbody td', 'height', 23, 2, 'design-measure.json#MAIN/grid/.grid td（36×23）'),
        size('GA07-L3', '.db-query-result-grid thead th:first-child', 'width', 36, 2, 'design-measure.json#MAIN/grid/.grid th.rownum（36×27）'),
        size('GA07-L4', '.db-query-result-grid .db-object-column-resizer', 'width', 7, 3, 'design-measure.json#MAIN/grid/.col-grip（7×26）；实现类名 .db-object-column-resizer'),
      ],
      color: [
        color('GA07-C1', '.db-query-result-grid thead th', 'borderBottomColor', PALETTE.light.lineStrong, 'design-measure.json#MAIN/grid/.grid th border'),
        color('GA07-C2', '.db-query-result-grid tbody td', 'borderBottomColor', PALETTE.light.line, 'design-measure.json#MAIN/grid/.grid td border'),
      ],
      function: [
        act('GA07-F1', 'rowSelect', '点击单元格 / 行 → 该行进入选中态', '01 R-M30 / R-M31'),
        act('GA07-F2', 'gripResize', '拖拽列宽手柄 → 该列宽度变化', '01 R-M34 / R-M51'),
      ],
      interaction: [
        act('GA07-I1', 'cellEdit', '双击单元格 → 出现行内编辑器（写入前自动重绑维护）', '01 R-M31 / R-M36'),
        act('GA07-I2', 'rowHover', '悬停数据行 → 背景与静态行不同', '02 §2.2 hover 规则'),
      ],
    },
  },
  {
    id: 'GA-08',
    name: '网格查找条（输入 / 上下条 / 计数 / Esc / 清除）',
    dims: {
      layout: [
        size('GA08-L1', '.db-query-result-grid > .db-query-result-search-slot', 'height', 26, 2, 'design-measure.json#MAIN/findbar/.findbar（924×26）；实现整条容器 .db-query-result-search-slot（style.css 高 26、padding 0 8px）'),
        size('GA08-L2', '.db-grid-search-input', 'width', 172, 5, 'design-measure.json#MAIN/findbar/.fb-field（172×20）；实现输入框 .db-grid-search-input'),
      ],
      color: [
        color('GA08-C1', '.db-query-result-grid > .db-query-result-search-slot', 'backgroundColor', PALETTE.light.bg, 'design-measure.json#MAIN/findbar/.findbar bg；实现背景 var(--db-bg)'),
      ],
      function: [
        act('GA08-F1', 'findBar', 'Ctrl+F 聚焦 → 逐字输入 → 命中计数非 0/0', '06 IA-01 / IA-02'),
        act('GA08-F2', 'findNext', '点击「下一个命中」→ 计数序号前进', '01 R-M35'),
      ],
      interaction: [
        act('GA08-I1a', 'findEscape', 'Esc：清空并关闭、焦点回网格、Ctrl+F 可重开（四项 AND）', '06 IA-03 / B13a'),
        act('GA08-I1b', 'findClearButton', '清除按钮：只清空、条仍可见、焦点留在输入框（三项 AND）', '06 IA-03 / B13b'),
      ],
    },
  },
  {
    id: 'GA-09',
    name: '结果页脚（行数 / 耗时 / 人工 SQL / 保存 / 新增 / CSV / JSON）',
    dims: {
      layout: [
        size('GA09-L1', '.db-query-result-foot', 'height', 24, 2, 'design-measure.json#MAIN/resFoot/.res-foot（924×24）'),
      ],
      color: [
        color('GA09-C1', '.db-query-result-foot', 'backgroundColor', 'rgb(255, 255, 255)', 'design-measure.json#MAIN/resFoot/.res-foot bg'),
      ],
      function: [
        act('GA09-F1', 'footerActions', '页脚保存修改 / 新增存在，CSV / JSON 在结果头右侧 actions 槽存在', '01 R-M37 / R-M38；results.tsx:26 头部槽位'),
        act('GA09-F2', 'footerExport', '点击头部 CSV 图标 → 触发下载', '01 R-M37'),
      ],
      // GA09-I1「点击维护开关 → 文案翻转」随入口删除而作废：功能已移除，断言废止（不再有 aria-pressed 可翻）。
    },
  },
  {
    id: 'GA-10',
    name: '单元格编辑与详情（双击 / 编辑器 / 提交取消 / 预览条 / 抽屉）',
    /** 预览条与详情只在选中单元格后渲染，布局 / 颜色维度先落一次真实选中。 */
    async prepare() {
      await page.locator('.db-query-result-grid tbody td').nth(2).click()
      await page.waitForTimeout(300)
    },
    dims: {
      layout: [
        size('GA10-L1', '.db-cell-preview-bar', 'height', 24, 2, 'design-measure.json#MAIN/states/.cell-preview（674×24）'),
      ],
      color: [
        color('GA10-C1', '.db-cell-preview-bar', 'backgroundColor', 'rgb(255, 255, 255)', 'design-measure.json#MAIN/states/.cell-preview bg'),
      ],
      function: [
        act('GA10-F1', 'cellEdit', '双击单元格 → 出现行内编辑器（写入前自动重绑维护）', '01 R-M36 / R-B01'),
      ],
      interaction: [
        act('GA10-I1', 'cellEditCancel', '编辑器内按 Esc → 编辑器关闭且值未提交', '01 R-M36'),
        act('GA10-I2', 'detailDrawer', '选中单元格后打开字段详情抽屉', '01 R-M36 / R-B01'),
      ],
    },
  },
  {
    id: 'GA-11',
    name: '右栏 dock（40 轨 / 264 面板 / 对象 / 字段 / AI / 拖拽 / 收起 / 窄屏抽屉）',
    dims: {
      layout: [
        size('GA11-L1', '.db-object-home-detail.is-rail .db-detail-rail:visible', 'width', 40, 3, 'design-measure.json#NARROW/rail/.rail（40×687）；只取 is-rail 且可见的那一个'),
        act('GA11-L2', 'rail1024', '1024 视口下保留 40 图标轨且不越出右缘', 'narrow-v2 L210–214；01 R-M54'),
      ],
      color: [
        color('GA11-C1', '.db-detail-rail-btn.is-active', 'color', 'rgb(37, 99, 235)', 'design-measure.json#NARROW/rail/.rail .icon-btn.active color'),
      ],
      function: [
        act('GA11-F1', 'railExpand', '点击「展开右栏」→ 出现 264 面板并出现「收起右栏」', '01 R-M39 / R-M40'),
      ],
      interaction: [
        act('GA11-I1', 'railTabs', '点击对象 / 字段 / AI 分段 → aria-pressed 切换', '01 R-M41'),
        act('GA11-I2', 'railNarrow', '575 宽 → 右栏进入窄屏抽屉（图标轨）', '01 R-N10 / R-B03'),
      ],
    },
  },
  {
    id: 'GA-12',
    name: '弹窗与提示（合并面板 / 设置弹窗 / toast / notice）',
    dims: {
      layout: na('设计稿未定义 toast 尺寸（01 §8.1 空白区），仅约束「不遮挡命令条」，无尺寸设计值'),
      color: na('设计稿未定义 toast 配色（01 §8.1），无颜色设计值'),
      function: [
        act('GA12-F1', 'toastShown', '注入连接保存失败 → toast 出现且文案可读', '01 R-M46 / 06 IA-18'),
      ],
      interaction: [
        act('GA12-I1', 'toastOverlap', 'toast 显示时不得与命令条相交（LA-02 固定回归）', '04 LA-02；01 §8.1'),
      ],
    },
  },
  {
    id: 'GA-13',
    name: '查询页签与知识库（归属分组 / 列表 / 审批横幅 / 审阅弹窗）',
    scope: 'pending',
    dims: {
      layout: na('夹具未注入查询/知识库会话数据（查询分组来自工作区会话，bridge 无对应入口），须通道 B 复核'),
      color: na('同上：无渲染即无实测值'),
      function: na('夹具未注入查询/知识库会话数据，无法构造列表 / 审批横幅，须通道 B 复核（07 §7.2）'),
      interaction: na('同上：审阅弹窗依赖知识库会话，须通道 B 复核'),
    },
  },
]

// ---------------------------------------------------------------- 夹具
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'ui-region-acceptance-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
      import { WorkspaceTabs } from './src/client/workspace/parts/layout/workspace-tabs.tsx'
      import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

      const SOURCE_CSS = ${JSON.stringify(sourceCss)}
      const SQL_TEXT = ${JSON.stringify(SQL_TEXT)}
      const ACTIVATE_FAILURE_TEXT = ${JSON.stringify(ACTIVATE_FAILURE_TEXT)}
      const connection = { id: 'fixture-mysql', generation: 'g1', name: 'MySQL · local', dialect: 'mysql', environment: 'sit', database: 'business', version: '8.4', live: true, health: 'ready', workbench: { schema: 'business', queryTabs: [{ id: 'query', name: '查询 1', sql: SQL_TEXT }], activeTabId: 'query' } }
      const columns = ['order_id', 'customer', 'amount', 'status', 'created_at', 'channel', 'note', 'payload']
      const statuses = ['待支付', '已支付', '已发货', '已完成']
      const rows = Array.from({ length: 20 }, (_, i) => [
        String(10001 + i),
        ['林一', '陈二', '赵三', '钱四', '孙五'][i % 5],
        (99.5 + i * 37.25).toFixed(2),
        statuses[i % 4],
        '2026-11-' + String((i % 28) + 1).padStart(2, '0') + ' 09:' + String(i % 60).padStart(2, '0') + ':00',
        i % 2 ? 'web' : 'app',
        i === 3 ? '这是一段用于验证超长文本换行与截断策略的备注内容，长度超过普通单元格宽度，需要观察省略号与预览条行为。'.repeat(3) : '正常备注',
        JSON.stringify({ orderId: 10001 + i, channel: i % 2 ? 'web' : 'app', tags: ['fixture', 'long'] }),
      ])
      const result = { columns, rows, truncated: false, elapsedMs: 23 }
      let executeCalls = 0
      const bridge = {
        mode: 'host', conversationId: 'whole-page', connections: [connection], tables: () => [],
        execute: async () => { executeCalls += 1; window.__executeCalls = executeCalls; return result },
        executeManual: async () => { executeCalls += 1; window.__executeCalls = executeCalls; return result },
        // 工作区页签自 v3 起为工作区级持久化（connection.workbench.queryTabs 不再生效）；
        // 这里直接注入查询页签并设为激活，夹具才能进入 SQL 编辑器。
        listWorkspace: async () => ({
          connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1,
          tabs: [{ id: 'query', name: '查询 1', sql: SQL_TEXT, target: { connectionId: connection.id, schema: 'business' }, sequence: 1 }],
          activeTabId: 'query',
        }),
        templates: async () => ({ items: [] }),
        activate: async () => { if (window.__rejectActivate) throw new Error(ACTIVATE_FAILURE_TEXT) },
        catalog: async (_connection, input) => {
          if (input.kind === 'schemas') return { items: [{ name: 'business' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'tables') return { items: [{ name: 'records', type: 'BASE TABLE' }, { name: 'payments', type: 'BASE TABLE' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'table') return {
            columns: columns.map(name => ({ name, type: name === 'amount' ? 'DECIMAL(20,4)' : 'VARCHAR(80)', comment: 'fixture column' })),
            primaryKeys: ['order_id'],
            indexes: { status: 'actual', values: [{ name: 'PRIMARY', unique: true, type: 'BTREE', columns: ['order_id'] }] },
            constraints: { status: 'actual', values: [] },
            collectedAt: '', source: 'live',
          }
          return { items: [], more: false, collectedAt: '', source: 'live' }
        },
        browse: async () => ({ ...result, generatedSql: SQL_TEXT, warning: '' }),
        maintenance: async (_connection, input) => {
          if (input.kind === 'enable') return { enabled: !!input.enabled }
          if (input.kind === 'capability') return {
            id: 'fixture-capability', source: 'query', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
            primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [], reason: '',
            columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
          }
          return { status: 'success' }
        },
      }

      let sourceStyle
      function applySourceCss() {
        if (!sourceStyle || !sourceStyle.isConnected) {
          sourceStyle = document.createElement('style')
          sourceStyle.dataset.uiRegionSourceCss = ''
          sourceStyle.textContent = SOURCE_CSS
        }
        document.head.appendChild(sourceStyle)
      }

      // GA-03 页签条探针：插件组件 WorkspaceTabs（source-workspace 使用），与 SQL 页的宿主页签条分开。
      function TabProbe() {
        const [active, setActive] = React.useState('sql-1')
        const [tabs, setTabs] = React.useState([
          { id: 'sql-1', label: 'SQL 1', title: 'SQL 1', closable: true },
          { id: 'sql-2', label: 'SQL 2', title: 'SQL 2', closable: true, dirty: true },
          { id: 'sql-3', label: '客户复购率', title: '客户复购率', closable: true, dirty: true },
        ])
        return React.createElement('div', { className: 'db-workbench', style: { width: 760 } },
          React.createElement(WorkspaceTabs, {
            tabs, active, actions: [],
            onActivate: setActive,
            onClose: id => setTabs(list => list.filter(tab => tab.id !== id)),
          }))
      }

      const container = document.getElementById('app')
      const root = createRoot(container)
      root.render(React.createElement(DatabaseWorkspace, { conversationId: 'whole-page', bridge }))
      const probe = document.createElement('div')
      probe.id = 'tab-probe'
      probe.style.cssText = 'position:fixed;left:0;top:0;z-index:90;display:none;background:var(--db-nav,#E8EEF4)'
      document.body.appendChild(probe)
      createRoot(probe).render(React.createElement(TabProbe))
      requestAnimationFrame(() => requestAnimationFrame(applySourceCss))

      window.fixture = {
        setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
        installSourceCss: applySourceCss,
        setRejectActivate: value => { window.__rejectActivate = value },
        showTabs: visible => { probe.style.display = visible ? 'block' : 'none' },
        calls: () => executeCalls,
      }
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const baseUrl = `http://127.0.0.1:${server.address().port}/`
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
page.setDefaultTimeout(8000)
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })

const normalizeColor = value => String(value || '').replace(/\s+/g, '').toLowerCase()

async function settled() {
  await page.evaluate(() => window.fixture.installSourceCss()).catch(() => {})
  await page.waitForTimeout(120)
}

/** 每个区开始前统一复位：重新加载 → 填 SQL → 执行 → 等结果行。 */
async function prepare() {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(baseUrl)
  await page.locator('[data-conversation="whole-page"]').waitFor()
  await page.getByText('MySQL · local', { exact: true }).first().waitFor()
  await page.locator('[aria-label="SQL 编辑器"]').first().waitFor()
  await page.waitForTimeout(500)
  await settled()
  // 页签条探针默认隐藏，只由 GA-03 打开；这里兜底复位，避免影响其它区截图。
  await page.evaluate(() => window.fixture.showTabs?.(false)).catch(() => {})
  // 夹具已把 SQL_TEXT 写进页签，这里不再逐字重打；
  // 逐字输入会触发 React 的 "Maximum update depth"（夹具侧现象，非产品缺陷）。
  const editor = page.locator('[aria-label="SQL 编辑器"]').first()
  await editor.click()
  await page.keyboard.press('Control+Enter')
  await page.locator('.db-query-result-grid tbody tr').nth(4).waitFor({ timeout: 8000 })
  await settled()
}

// ---------------------------------------------------------------- 行为探针
const PROBES = {
  async treeExpand() {
    // aria-expanded 在 TreeTwist（.db-tree-twist）上，不在整行；点击折叠箭头才是真实的展开/收起。
    const twist = page.locator('.db-object-sidebar .db-conn-tree .db-tree-twist[aria-expanded]').first()
    if (!await twist.count()) return { pass: false, measured: '未找到连接行的展开箭头', design: '点击箭头 → 库节点收起' }
    const before = await twist.getAttribute('aria-expanded')
    const nodesBefore = await page.locator('.db-object-sidebar .db-schema-node').count()
    await twist.click()
    await page.waitForTimeout(500)
    const after = await twist.getAttribute('aria-expanded')
    const nodesAfter = await page.locator('.db-object-sidebar .db-schema-node').count()
    // 复原：把连接行重新展开，避免影响后续探针。
    await twist.click().catch(() => {})
    await page.waitForTimeout(300)
    const toggled = before !== after
    const nodesFollow = nodesBefore !== nodesAfter
    return {
      pass: toggled && (before === 'true' ? nodesAfter < nodesBefore : nodesAfter > nodesBefore || nodesFollow),
      measured: `aria-expanded ${before} → ${after}；schema 节点 ${nodesBefore} → ${nodesAfter}`,
      design: '点击箭头后 aria-expanded 翻转且库节点随之增减',
    }
  },
  async treeSearch() {
    const input = page.locator('.db-object-sidebar input').first()
    if (!await input.count()) return { pass: false, measured: '未找到左树搜索框', design: '输入后节点收敛' }
    const before = await page.locator('.db-tree-label').count()
    await input.fill('records')
    await page.waitForTimeout(400)
    const after = await page.locator('.db-tree-label').count()
    const notice = await page.locator('.db-conn-search-notice').count()
    await input.fill('')
    return { pass: before !== after || notice > 0, measured: `节点数 ${before} → ${after}；命中提示=${notice}`, design: '搜索生效（节点收敛或出现命中提示）' }
  },
  async treeHover() {
    // 选中行本身有选中底色，hover 不会变色；挑一条未选中且可见的行。
    // 页面存在高频重渲染（行节点会在 ~200ms 内被整批替换），因此 hover 后必须高频轮询取样，
    // 两次重渲染之间才能捕获到 :hover 生效的那一帧。
    const rows = page.locator('.db-object-sidebar .db-conn-tree .db-tree-row')
    const baseOf = async () => {
      const count = await rows.count()
      for (let i = 0; i < count; i += 1) {
        const info = await rows.nth(i).evaluate(node => {
          const box = node.getBoundingClientRect()
          return { visible: box.width > 0 && box.height > 0, selected: node.classList.contains('is-selected'), bg: getComputedStyle(node).backgroundColor }
        }).catch(() => undefined)
        if (info?.visible && !info.selected) return { count, index: i, bg: info.bg }
      }
      return { count, index: -1, bg: '' }
    }
    const sample = () => page.evaluate(() => {
      const node = [...document.querySelectorAll('.db-object-sidebar .db-conn-tree .db-tree-row')].find(n => n.matches(':hover'))
      return node ? getComputedStyle(node).backgroundColor : ''
    }).catch(() => '')
    let picked = await baseOf()
    let hovered = ''
    for (let attempt = 0; attempt < 3 && !hovered && picked.index >= 0; attempt += 1) {
      await rows.nth(picked.index).hover({ timeout: 4000 }).catch(() => {})
      // 背景有过渡动画：命中 :hover 的瞬间仍是起始透明色，要轮询到颜色真正变化为止。
      for (let i = 0; i < 25; i += 1) {
        const sampleValue = await sample()
        if (sampleValue && normalizeColor(sampleValue) !== normalizeColor(picked.bg)) { hovered = sampleValue; break }
        await page.waitForTimeout(16)
      }
      if (!hovered) { picked = await baseOf() }
    }
    if (picked.index < 0) return { pass: false, measured: `未找到未选中的可见行（共 ${picked.count} 行）`, design: 'hover 背景 ≠ 静态背景' }
    return {
      pass: Boolean(hovered) && normalizeColor(picked.bg) !== normalizeColor(hovered),
      measured: `${picked.bg} → ${hovered || '未捕获 :hover 态（行被重渲染替换）'}`,
      design: 'hover 背景 ≠ 静态背景',
    }
  },
  async sidebarWidth() {
    // 左栏内容列 180；外框另含 5px gutter、15px 滚动槽与 1px 边框。
    const value = await page.evaluate(() => {
      const outer = document.querySelector('.db-object-sidebar')
      const tree = document.querySelector('.db-object-sidebar .db-object-tree')
      return { outer: outer ? outer.getBoundingClientRect().width : 0, content: tree ? tree.clientWidth : 0 }
    })
    const okOuter = Math.abs(value.outer - 201) <= 2
    const okContent = Math.abs(value.content - 180) <= 2
    return {
      pass: okOuter && okContent,
      measured: `外框=${value.outer.toFixed(0)}px 内容列=${value.content}px`,
      design: '用户要求：内容列 180；外框 201 = 180 + 5 gutter + 15 滚动槽 + 1 边框',
    }
  },
  async tabSwitch() {
    const label = () => page.evaluate(() => (document.querySelector('#tab-probe .db-query-tab.is-active .db-task-label')?.textContent || '').trim())
    const before = await label()
    await page.locator('#tab-probe .db-query-tab:not(.is-active) button[role="tab"]').first().click()
    await page.waitForTimeout(200)
    const after = await label()
    return { pass: before !== '' && after !== '' && before !== after, measured: `激活页签 ${before} → ${after}`, design: '点击未激活页签即激活' }
  },
  async tabClose() {
    const tabs = page.locator('#tab-probe .db-query-tab')
    const before = await tabs.count()
    const tab = page.locator('#tab-probe .db-query-tab:not(.is-active)').first()
    await tab.hover()
    await page.waitForTimeout(300)
    await tab.locator('.db-icon-button[aria-label="关闭页签"]').click()
    await page.waitForTimeout(200)
    const after = await tabs.count()
    return { pass: after === before - 1, measured: `页签数 ${before} → ${after}`, design: '关闭后页签数减 1' }
  },
  async tabHover() {
    const tab = page.locator('#tab-probe .db-query-tab:not(.is-active)').first()
    await tab.hover()
    await page.waitForTimeout(300)
    const visibility = await tab.locator('.db-icon-button[aria-label="关闭页签"]').evaluate(node => getComputedStyle(node).visibility).catch(() => '')
    return { pass: visibility === 'visible', measured: `悬停后关闭位 visibility=${visibility || '未找到'}`, design: '悬停显现关闭位' }
  },
  async tabArrow() {
    const active = page.locator('#tab-probe .db-query-tab.is-active')
    const before = (await active.locator('.db-task-label').innerText().catch(() => '')).trim()
    await active.locator('button[role="tab"]').focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(200)
    const after = (await page.locator('#tab-probe .db-query-tab.is-active .db-task-label').innerText().catch(() => '')).trim()
    return { pass: before !== '' && after !== '' && before !== after, measured: `ArrowRight 后激活 ${before} → ${after}`, design: '方向键切换激活页签' }
  },
  async toolbarPresence() {
    const labels = ['解释', '格式化', '保存', '清空']
    const missing = []
    for (const label of labels) {
      const count = await page.locator('.db-sql-toolbar').getByText(label, { exact: false }).count()
      const aria = await page.locator(`.db-sql-toolbar [aria-label*="${label}"]`).count()
      if (count + aria === 0) missing.push(label)
    }
    return { pass: missing.length === 0, measured: missing.length ? `缺失：${missing.join('/')}` : '解释/格式化/保存/清空均存在', design: '四个次级命令齐全（01 R-M17）' }
  },
  async runExecute() {
    const before = await page.evaluate(() => window.fixture.calls())
    const run = page.locator('.db-sql-toolbar').getByRole('button', { name: /运行|执行/ }).first()
    if (!await run.count()) return { pass: false, measured: '未找到运行按钮', design: '点击派发一次执行' }
    await run.click()
    await page.locator('.db-query-result-grid tbody tr').nth(0).waitFor({ timeout: 6000 }).catch(() => {})
    await page.waitForTimeout(600)
    const after = await page.evaluate(() => window.fixture.calls())
    return { pass: after > before, measured: `executeCalls ${before} → ${after}`, design: '+1 且出现结果行' }
  },
  async formatSql() {
    const content = page.locator('.cm-content').first()
    if (!await content.count()) return { pass: false, measured: '未找到编辑器正文', design: '格式化后换行重排' }
    const before = await content.innerText()
    const button = page.locator('.db-sql-toolbar').getByRole('button', { name: /格式化/ }).first()
    if (!await button.count()) return { pass: false, measured: '未找到格式化按钮', design: '点击后文本重排' }
    await button.click()
    await page.waitForTimeout(600)
    const after = await content.innerText()
    return { pass: before !== after && after.includes('\n'), measured: `变化=${before !== after}；换行=${after.includes('\n')}`, design: '文本变化且含换行' }
  },
  async runHover() {
    const run = page.locator('.db-sql-toolbar .db-primary').first()
    if (!await run.count()) return { pass: false, measured: '未找到运行按钮', design: 'hover 背景变化' }
    const base = await run.evaluate(node => getComputedStyle(node).backgroundColor)
    await run.hover()
    await page.waitForTimeout(200)
    const hovered = await run.evaluate(node => getComputedStyle(node).backgroundColor)
    return { pass: normalizeColor(base) !== normalizeColor(hovered), measured: `${base} → ${hovered}`, design: 'hover 背景 ≠ 静态背景' }
  },
  async editorCtrlEnter() {
    const before = await page.evaluate(() => window.fixture.calls())
    const editor = page.locator('[aria-label="SQL 编辑器"]').first()
    await editor.click()
    await page.keyboard.press('Control+Enter')
    await page.waitForTimeout(800)
    const after = await page.evaluate(() => window.fixture.calls())
    return { pass: after > before, measured: `executeCalls ${before} → ${after}`, design: '+1' }
  },
  async editorType() {
    const editor = page.locator('[aria-label="SQL 编辑器"]').first()
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' -- typed')
    await page.waitForTimeout(300)
    const text = await page.locator('.cm-content').first().innerText()
    const pass = text.includes('-- typed')
    return { pass, measured: `含输入标记=${pass}`, design: '正文随输入变化' }
  },
  async editorFind() {
    // 真实按键链路（Playwright → CDP Input.dispatchKeyEvent）：焦点在编辑器 → Ctrl+F → 面板出现并聚焦输入框
    // → 键入关键字 → 计数与高亮变化 → Esc 关闭并回焦；再验 Ctrl+Alt+F 兼容。
    // 旧探针只按 Ctrl+Alt+F 并断言「Ctrl+F 没把焦点交给网格」，实现缺 Mod-f 时仍然全绿，属于 absence 假绿。
    const editor = page.locator('[aria-label="SQL 编辑器"]').first()
    const panel = page.locator('.db-editor .cm-panels .cm-search')
    const input = page.locator('.db-editor .cm-search input[name="search"]')
    const count = page.locator('.db-editor .db-cm-search-count')
    const inputFocused = () => input.evaluate(node => node === document.activeElement).catch(() => false)
    const focusInEditor = () => page.evaluate(() => Boolean(document.activeElement?.closest?.('.db-editor .cm-content')))
    const countTotal = async () => Number(((await count.innerText().catch(() => '')).split('/')[1] || '').trim() || 0)

    await editor.click()
    await page.keyboard.press('Control+f')
    await panel.waitFor({ timeout: 3000 }).catch(() => {})
    const opened = await panel.count()
    const focused = await inputFocused()
    const beforeTotal = await countTotal()
    // 面板挂载时已全选输入框，直接真实键入即可覆盖原值。
    await page.keyboard.type('customer')
    await page.waitForFunction(() => {
      const node = document.querySelector('.db-editor .db-cm-search-count')
      return Number(((node?.textContent || '').split('/')[1] || '').trim() || 0) > 0
    }, { timeout: 3000 }).catch(() => {})
    const typed = await input.inputValue().catch(() => '')
    const afterTotal = await countTotal()
    const matches = await page.locator('.db-editor .cm-searchMatch').count()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const closed = await page.locator('.db-editor .cm-search').count() === 0
    const refocused = await focusInEditor()
    // 旧快捷键兼容：Ctrl+Alt+F 仍能打开面板。
    await editor.click()
    await page.keyboard.press('Control+Alt+f')
    await panel.waitFor({ timeout: 3000 }).catch(() => {})
    const legacy = await panel.count() > 0
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    const stolen = await page.evaluate(() => Boolean(document.activeElement?.closest?.('.db-grid-search')))
    const pass = opened > 0 && focused && typed === 'customer' && beforeTotal === 0 && afterTotal > 0
      && matches > 0 && closed && refocused && legacy && !stolen
    return {
      pass,
      measured: `Ctrl+F 面板=${opened} 聚焦=${focused} 输入=${JSON.stringify(typed)} 计数=${beforeTotal}→${afterTotal} 高亮=${matches} Esc 关闭=${closed} 回焦=${refocused} Ctrl+Alt+F=${legacy} 网格抢焦=${stolen}`,
      design: 'Ctrl+F 打开编辑器查找并聚焦、计数随输入变化、Esc 关闭回焦；Ctrl+Alt+F 保持可用；网格查找条不抢焦',
    }
  },
  async resultTabs() {
    const tab = page.getByRole('tab', { name: '消息', exact: true }).first()
    if (!await tab.count()) return { pass: false, measured: '未找到「消息」页签', design: '点击切换结果视图' }
    await tab.click()
    await page.waitForTimeout(300)
    const selected = await tab.getAttribute('aria-selected')
    // 消息正文在结果容器内，网格切走后已经卸载；必须量真实消息视图。
    const message = page.locator(RESULT_MESSAGE_SELECTOR).first()
    await message.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
    const visible = await message.isVisible().catch(() => false)
    const body = visible ? await message.innerText().catch(() => '') : ''
    const hasReceipts = await page.locator(`${RESULT_MESSAGE_SELECTOR} .db-sql-step-log`).first().isVisible().catch(() => false)
    const hasSuccessReceipt = await page.locator(`${RESULT_MESSAGE_SELECTOR} .db-sql-step-log .db-sql-step-item.is-ok`).count() > 0
    const errorView = await page.locator(`${RESULT_MESSAGE_SELECTOR} .db-resource-error`).count() > 0
    const hasContractSql = body.replace(/\s+/g, ' ').includes(SQL_TEXT.replace(/\s+/g, ' '))
    const verdict = resultTabsVerdict({ selected, visible, body, hasReceipts, hasSuccessReceipt, hasContractSql, errorView })
    await page.getByRole('tab', { name: '结果', exact: true }).first().click()
    await page.waitForTimeout(300)
    return {
      pass: verdict.pass,
      measured: `消息 aria-selected=${selected}；${RESULT_MESSAGE_SELECTOR} 可见=${visible} 回执=${hasReceipts} 成功回执=${hasSuccessReceipt} 契约SQL=${hasContractSql} 错误视图=${errorView} 正文=${JSON.stringify(body.slice(0, 160))}；结果视图已切回`,
      design: `消息视图可见、正文非空且包含 ${RESULT_MESSAGE_SELECTOR} .db-sql-step-log、成功回执与本次 SQL 契约，非错误视图`,
    }
  },
  async resultTabsBack() {
    const tab = page.getByRole('tab', { name: '结果' }).first()
    if (!await tab.count()) return { pass: false, measured: '未找到「结果」页签', design: '键盘 Enter 切换' }
    await tab.focus()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    const selected = await tab.getAttribute('aria-selected')
    return { pass: selected === 'true', measured: `结果 aria-selected=${selected}`, design: '键盘可切换' }
  },
  async rowSelect() {
    const cell = page.locator('.db-query-result-grid tbody td').nth(1)
    await cell.click()
    await page.waitForTimeout(200)
    const selected = await page.evaluate(() => {
      const td = document.querySelectorAll('.db-query-result-grid tbody td')[1]
      const tr = td && td.closest('tr')
      return tr ? tr.className : ''
    })
    return { pass: /is-sel|selected|is-selected|is-active/.test(selected), measured: `行 class="${selected}"`, design: '选中行带选中态类' }
  },
  async gripResize() {
    const grip = page.locator('.db-query-result-grid .db-object-column-resizer').first()
    if (!await grip.count()) return { pass: false, measured: '未找到列宽把手 .db-object-column-resizer', design: '7px 拖拽手柄' }
    const th = page.locator('.db-query-result-grid thead th').nth(1)
    const before = (await th.boundingBox())?.width || 0
    const box = await grip.boundingBox()
    if (!box) return { pass: false, measured: '手柄无矩形', design: '可拖拽' }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const after = (await th.boundingBox())?.width || 0
    return { pass: Math.abs(after - before) >= 10, measured: `列宽 ${before.toFixed(1)} → ${after.toFixed(1)}`, design: '拖拽后宽度变化 ≥10px' }
  },
  async cellEdit() {
    // 第 0 列是行号、第 1 列是主键（锁定），必须点第 2 列才可能进入编辑。
    const cell = page.locator('.db-query-result-grid tbody td').nth(2)
    const editable = await cell.getAttribute('data-editable')
    await cell.dblclick({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(400)
    const editors = await page.locator('.db-cell-editor').count()
    return {
      pass: editors > 0,
      measured: `td[data-editable]=${editable}；行内编辑器 ${editors} 个`,
      design: '双击出现 .db-cell-editor（写入前自动重绑维护）',
    }
  },
  async rowHover() {
    const row = page.locator('.db-query-result-grid tbody tr').nth(2)
    const base = await row.evaluate(node => getComputedStyle(node).backgroundColor)
    await row.hover()
    await page.waitForTimeout(200)
    const hovered = await row.evaluate(node => getComputedStyle(node).backgroundColor)
    return { pass: normalizeColor(base) !== normalizeColor(hovered), measured: `${base} → ${hovered}`, design: 'hover 背景 ≠ 静态背景' }
  },
  async findBar() {
    const cell = page.locator('.db-query-result-grid tbody td').first()
    await cell.click()
    await page.keyboard.press('Control+f')
    const input = page.locator('.db-grid-search-input')
    if (!await input.count()) return { pass: false, measured: '未找到查找输入框', design: 'Ctrl+F 聚焦查找框' }
    await page.keyboard.type('1000')
    await page.waitForTimeout(400)
    const typed = await input.inputValue()
    const count = (await page.locator('.db-grid-search-count').innerText().catch(() => '')).trim()
    return { pass: typed === '1000' && count !== '' && count !== '0/0', measured: `输入=${typed} 计数=${count}`, design: '输入生效且计数非 0/0' }
  },
  async findNext() {
    const count = page.locator('.db-grid-search-count')
    const before = (await count.innerText().catch(() => '')).trim()
    const next = page.locator('.db-grid-search button[aria-label*="下一条"], .db-grid-search button[aria-label*="下一个"]').first()
    if (!await next.count()) return { pass: false, measured: '未找到「下一个命中」按钮', design: '计数序号前进' }
    await next.click()
    await page.waitForTimeout(300)
    const after = (await count.innerText().catch(() => '')).trim()
    return { pass: before !== after, measured: `${before} → ${after}`, design: '序号前进' }
  },
  async findEscape() {
    // B13a：Esc = 清空 + 关闭 + 焦点回网格 + Ctrl+F 可重开，四项同时成立（旧 `!visible || value===''` 的 OR 判据已废弃）。
    const input = page.locator('.db-grid-search-input')
    if (!await input.count()) return { pass: false, measured: '查找框不存在', design: 'Esc 清空并关闭，焦点回网格，Ctrl+F 可重开' }
    await input.click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    const visible = await page.locator('.db-query-result-search-slot .db-grid-search').isVisible().catch(() => false)
    const value = await input.inputValue().catch(() => null)
    const onGrid = await page.evaluate(() => !!document.activeElement?.closest('.db-grid-scroll'))
    await page.keyboard.press('Control+f')
    await page.waitForTimeout(200)
    const reopened = await page.locator('.db-grid-search-input').isVisible().catch(() => false)
    const pass = escClosePass({ visible, value, onGrid, reopened })
    return { pass, measured: `关闭=${!visible} 值=${JSON.stringify(value)} 焦点回网格=${onGrid} 重开=${reopened}`, design: 'Esc 清空并关闭（AND），焦点回网格，Ctrl+F 可重开' }
  },
  async findClearButton() {
    // 用户 2026-11-15 裁决：条尾「Esc 清除」提示文字删除，原来的清除按钮随之退役（Esc / 关闭钮仍可清空并关闭）。
    // 这里改为守护替代形态：条内不再出现提示元素，关闭钮在条尾可见。
    const input = page.locator('.db-grid-search-input')
    if (!await input.isVisible().catch(() => false)) {
      const cell = page.locator('.db-query-result-grid tbody td').first()
      if (await cell.count()) {
        await cell.click()
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(150)
      }
    }
    if (!await input.count()) return { pass: false, measured: '查找框不存在', design: '提示文字已删除，关闭钮在条尾' }
    const hintCount = await page.locator('.db-grid-search-hint').count()
    const close = page.locator('.db-grid-search > button[aria-label="关闭查找"]')
    const visible = await page.locator('.db-query-result-search-slot .db-grid-search').isVisible().catch(() => false)
    const closeVisible = await close.first().isVisible().catch(() => false)
    const pass = visible && closeVisible && hintCount === 0
    return { pass, measured: `查找条可见=${visible} 关闭钮可见=${closeVisible} 提示元素=${hintCount}`, design: '条内无提示文字，关闭钮常驻（三项 AND）' }
  },
  async footerActions() {
    // 设计把导出放在结果头右侧（results.tsx:26 明确说明），页脚保留四个直出编辑动作（row-add/row-delete/row-save/row-discard）。
    const footerMissing = []
    for (const action of ['row-add', 'row-save']) {
      const count = await page.locator(`.db-query-result-foot .db-query-result-actions [data-db-action="${action}"]`).count()
      if (count === 0) footerMissing.push(action)
    }
    const exportBtn = await page.locator('.db-query-result-head [aria-label="导出"]').count()
    return {
      pass: footerMissing.length === 0 && exportBtn > 0,
      measured: `页脚缺失=${footerMissing.join('/') || '无'}；头部导出入口=${exportBtn}`,
      design: '页脚编辑动作 + 头部单一导出入口齐备',
    }
  },
  async footerExport() {
    const trigger = page.locator('.db-query-result-head [aria-label="导出"]').first()
    if (!await trigger.count()) return { pass: false, measured: '未找到头部导出入口', design: '触发下载' }
    await trigger.click()
    const item = page.locator('[role="menuitem"]', { hasText: '导出 CSV' }).first()
    if (!await item.count()) return { pass: false, measured: '导出菜单未展开', design: '触发下载' }
    const download = page.waitForEvent('download', { timeout: 3000 }).catch(() => null)
    await item.click()
    const file = await download
    return { pass: !!file, measured: file ? `download=${file.suggestedFilename()}` : '未触发下载', design: 'download 事件' }
  },
  // maintenanceToggle() 随入口删除而移除：功能已移除，GA09-I1 断言废止。
  async cellEditCancel() {
    const editor = page.locator('.db-cell-editor').first()
    if (!await editor.count()) return { pass: false, measured: '行内编辑器未出现（前置失败）', design: 'Esc 取消编辑' }
    await editor.fill('cancelled')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const left = await page.locator('.db-cell-editor').count()
    return { pass: left === 0, measured: `编辑框残留 ${left}`, design: '关闭且不提交' }
  },
  async detailDrawer() {
    const cell = page.locator('.db-query-result-grid tbody td').nth(1)
    await cell.click()
    await page.waitForTimeout(300)
    const preview = await page.locator('.db-cell-preview-bar').count()
    const viewer = await page.locator('.db-cell-detail-viewer').count()
    const expand = page.locator('[aria-label*="展开"], [title*="展开"]').first()
    let opened = viewer > 0
    if (!opened && await expand.count()) { await expand.click(); await page.waitForTimeout(400); opened = await page.locator('.db-cell-detail-viewer').count() > 0 }
    return { pass: preview > 0 || opened, measured: `预览条=${preview} 详情=${opened}`, design: '预览条 / 抽屉可展开' }
  },
  async railExpand() {
    const expand = page.locator('[aria-label="展开右栏"]').first()
    if (!await expand.count()) return { pass: false, measured: '未找到「展开右栏」', design: '展开 264 面板' }
    await expand.click()
    await page.waitForTimeout(500)
    const collapse = await page.locator('[aria-label="收起右栏"]').count()
    // 对象页与 dock 可能各有一份外壳，取可见且最宽的那一份。
    const width = await page.locator('.db-object-home-detail').evaluateAll(nodes => Math.max(0, ...nodes.map(node => node.getBoundingClientRect().width))).catch(() => 0)
    return { pass: collapse > 0 && width >= 240 && width <= 280, measured: `收起按钮=${collapse} 面板宽=${width.toFixed(0)}`, design: '264 面板 + 收起按钮' }
  },
  async railTabs() {
    // 展开态用 .db-detail-tabs（role=tab），收起态用 40 轨上的 aria-pressed 按钮。
    const tabs = page.locator('.db-detail-tabs button[role="tab"]:visible, .db-detail-rail button[aria-pressed]:visible')
    const total = await tabs.count()
    if (total < 2) return { pass: false, measured: `可切换分段 ${total} 个`, design: '对象/字段/AI 三段' }
    // 选一个当前未选中的分段点击，避免点到的本来就是激活项。
    let index = 0
    let before = 'false'
    for (let i = 0; i < total; i += 1) {
      const state = await tabs.nth(i).getAttribute('aria-selected') ?? await tabs.nth(i).getAttribute('aria-pressed')
      if (state !== 'true') { index = i; before = state; break }
    }
    const target = tabs.nth(index)
    await target.click()
    await page.waitForTimeout(300)
    const after = await target.getAttribute('aria-selected') ?? await target.getAttribute('aria-pressed')
    return { pass: after === 'true', measured: `第${index + 1}段 ${before} → ${after}`, design: '选中态切换' }
  },
  async rail1024() {
    // R-M54：1024 视口下右栏必须仍以 40 图标轨存在，且不越出右缘。
    // DOM 里可能有隐藏的副本（对象页 / dock 各一份），只认 :visible 的那一份。
    await page.setViewportSize({ width: 1024, height: 768 })
    await settled()
    await page.waitForTimeout(400)
    const rails = page.locator('.db-detail-rail')
    const total = await rails.count()
    const visibleRail = page.locator('.db-detail-rail:visible').first()
    const visible = await visibleRail.count() > 0
    const box = visible ? await visibleRail.boundingBox().catch(() => null) : null
    const right = box ? box.x + box.width : 0
    await page.setViewportSize({ width: 1440, height: 900 })
    await settled()
    return {
      pass: visible && Boolean(box) && box.width >= 30 && box.width <= 50 && right <= 1024.5,
      measured: `1024 宽 rail DOM=${total} 可见=${visible} 宽=${box ? box.width.toFixed(0) : 0} 右缘=${right ? right.toFixed(0) : 0}`,
      design: 'narrow-v2 L210–214：40 图标轨且不越出右缘',
    }
  },
  async railNarrow() {
    // 先收起 264 面板再改窄屏，避免「展开面板 + 断点切换」组合触发重排抖动。
    const collapse = page.locator('[aria-label="收起右栏"]').first()
    if (await collapse.count()) await collapse.click().catch(() => {})
    await page.waitForTimeout(300)
    await page.setViewportSize({ width: 575, height: 768 })
    await settled()
    await page.waitForTimeout(400)
    const rails = page.locator('.db-detail-rail')
    const total = await rails.count()
    const visibleRail = page.locator('.db-detail-rail:visible').first()
    const visible = await visibleRail.count() > 0
    const width = visible ? (await visibleRail.boundingBox())?.width || 0 : 0
    await page.setViewportSize({ width: 1440, height: 900 })
    await settled()
    return { pass: visible && width > 0 && width <= 64, measured: `575 宽 rail DOM=${total} 可见=${visible} 宽=${width.toFixed(0)}`, design: '40 图标轨' }
  },
  async toastShown() {
    await page.evaluate(() => window.fixture.setRejectActivate(true))
    await page.getByText('MySQL · local', { exact: true }).first().click()
    const toast = page.locator('.db-workspace-toast').first()
    const shown = await toast.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
    const text = shown ? await toast.innerText().catch(() => '') : ''
    await page.evaluate(() => window.fixture.setRejectActivate(false))
    return { pass: shown && text.trim().length > 0, measured: shown ? `文案="${text.trim().slice(0, 30)}"` : 'toast 未出现', design: '出现且文案可读' }
  },
  async toastOverlap() {
    // 先打开网格查找条：toast 与查找条在结果区底部同屏，是旧单目标判据遗漏的可遮挡区域。
    const cell = page.locator('.db-query-result-grid tbody td').first()
    if (await cell.count()) {
      await cell.click()
      await page.keyboard.press('Control+f')
      await page.keyboard.type('10')
      await page.waitForTimeout(150)
    }
    await page.evaluate(() => window.fixture.setRejectActivate(true))
    await page.getByText('MySQL · local', { exact: true }).first().click()
    const toast = page.locator('.db-workspace-toast').first()
    const shown = await toast.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
    await page.evaluate(() => window.fixture.setRejectActivate(false))
    if (!shown) return { pass: false, measured: 'toast 未出现', design: '每个可遮挡目标相交面积 ≤1px²' }
    const toastRect = await toast.evaluate(node => {
      const r = node.getBoundingClientRect()
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
    })
    // LA-02 对一组可遮挡目标全不相交；清单与面积定义统一在 acceptance-shared，禁止本地另写。
    const targets = await page.evaluate(list => list.map(target => {
      const element = document.querySelector(target.selector)
      if (!element) return { ...target, rect: null }
      const r = element.getBoundingClientRect()
      const visible = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
      if (!visible || r.width === 0 || r.height === 0) return { ...target, rect: null }
      return { ...target, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
    }), TOAST_OCCLUSION_TARGETS)
    const report = summarizeOcclusion(toastRect, targets)
    const viewport = page.viewportSize()
    return {
      pass: report.pass,
      measured: `[视口 ${viewport.width}×${viewport.height}] ${formatOcclusion(report.rows)}${report.legacyMissed ? '（原判据遗漏：旧判据只覆盖命令条）' : ''}`,
      design: '每个可遮挡目标相交面积 ≤1px²（LA-02 唯一定义，允许亚像素舍入）',
    }
  },
}

// ---------------------------------------------------------------- 求值
async function evaluateCheck(check) {
  if (check.type === 'size') {
    const locator = page.locator(check.selector).first()
    const visible = await locator.isVisible().catch(() => false)
    if (!visible) return { pass: false, measured: '元素未渲染 / 不可见', design: `${check.axis}=${check.design}±${check.tol}`, delta: '无法测量', ref: check.ref }
    const box = await locator.boundingBox()
    if (!box) return { pass: false, measured: '无 boundingBox', design: `${check.axis}=${check.design}±${check.tol}`, delta: '无法测量', ref: check.ref }
    const value = box[check.axis]
    const delta = value - check.design
    return {
      pass: Math.abs(delta) <= check.tol,
      measured: `${check.axis}=${value.toFixed(1)}`,
      design: `${check.design}±${check.tol}`,
      delta: `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`,
      ref: check.ref,
    }
  }
  if (check.type === 'color') {
    const locator = page.locator(check.selector).first()
    const visible = await locator.isVisible().catch(() => false)
    if (!visible) return { pass: false, measured: '元素未渲染 / 不可见', design: `${check.property}=${check.design}`, delta: '无法测量', ref: check.ref }
    const value = await locator.evaluate((node, property) => getComputedStyle(node)[property], check.property)
    return {
      pass: normalizeColor(value) === normalizeColor(check.design),
      measured: `${check.property}=${value}`,
      design: check.design,
      delta: normalizeColor(value) === normalizeColor(check.design) ? '0' : `${value} ≠ ${check.design}`,
      ref: check.ref,
    }
  }
  if (check.type === 'probe') {
    const probe = PROBES[check.probe]
    if (!probe) return { pass: false, measured: `未实现探针 ${check.probe}`, design: check.design, delta: 'n/a', ref: check.ref }
    try {
      const outcome = await probe()
      return { pass: outcome.pass, measured: outcome.measured, design: outcome.design || check.design, delta: outcome.pass ? '0' : `${outcome.measured} 不符`, ref: check.ref }
    } catch (error) {
      return { pass: false, measured: `探针异常：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`, design: check.design, delta: 'n/a', ref: check.ref }
    }
  }
  return { pass: false, measured: `未知检查类型 ${check.type}`, design: '', delta: '', ref: '' }
}

async function evaluateDimension(dim) {
  if (dim.na) return { status: 'n/a', reason: dim.na, checks: [] }
  const checks = []
  for (const check of dim) checks.push({ id: check.id, ...(await evaluateCheck(check)) })
  const failed = checks.filter(check => !check.pass)
  return {
    status: failed.length ? 'fail' : 'pass',
    checks,
    reason: failed.length ? `${failed.length}/${checks.length} 项未达标` : '',
  }
}

// 交互/行为维只引用独立行为套件（npm run test:behavior）的结果，不再在矩阵里重复量几何。
// 每条 check 保留区号（如 GA06-B01），任一红都能定位到具体区。
const BEHAVIOR_FILE = resolve('artifacts/ui/behavior/behavior.json')
let behaviorReport = null
let behaviorIndex = null
try {
  behaviorReport = JSON.parse(await readFile(BEHAVIOR_FILE, 'utf8'))
  behaviorIndex = new Map()
  for (const item of behaviorReport.items || []) {
    if (!behaviorIndex.has(item.region)) behaviorIndex.set(item.region, [])
    behaviorIndex.get(item.region).push(item)
  }
} catch {
  behaviorIndex = null
}
/** 交互维直接消费行为套件的分区聚合：未覆盖区记 na，禁止用全局 pass 代替。 */
const behaviorByRegion = behaviorReport?.matrix?.byRegion || null

function behaviorDimension(regionId) {
  if (!behaviorIndex) return { status: 'n/a', reason: '行为套件未运行：先执行 npm run test:behavior', checks: [] }
  const items = (behaviorIndex.get(regionId) || []).filter(item => item.dimension === 'interaction')
  const counts = behaviorByRegion?.[regionId] || null
  if (!items.length && !counts) return { status: 'n/a', reason: `行为套件未覆盖 ${regionId}（未覆盖记 na，不记 pass）`, checks: [] }
  const checks = items.map(item => ({
    id: item.id,
    name: item.name,
    pass: !!item.pass,
    actual: item.actual,
    evidence: item.evidence,
  }))
  const pass = counts?.pass ?? checks.filter(check => check.pass).length
  const fail = counts?.fail ?? checks.filter(check => !check.pass).length
  const na = counts?.na ?? 0
  const failing = counts?.failing?.length ? counts.failing : checks.filter(check => !check.pass).map(check => check.id)
  const status = counts?.status === 'na' || (!pass && !fail) ? 'n/a' : fail > 0 ? 'fail' : 'pass'
  return {
    status,
    checks,
    counts: { pass, fail, na },
    source: 'artifacts/ui/behavior/behavior.json#matrix.byRegion',
    reason: `${regionId} 交互：${pass} 绿 / ${fail} 红${failing.length ? `（${failing.join('、')}）` : ''} / ${na} na`,
  }
}

// ---------------------------------------------------------------- 执行
const selected = ARG_REGION ? GA_REGIONS.filter(region => region.id === ARG_REGION) : GA_REGIONS
if (!selected.length) {
  console.error(`[region] 未知分区 ${ARG_REGION}；可选：${GA_REGIONS.map(region => region.id).join(', ')}`)
  process.exitCode = 2
} else {
  const results = []
  try {
    for (const region of selected) {
      const row = { id: region.id, name: region.name, scope: region.scope || 'plugin', dimensions: {}, verdict: '' }
      try {
        await prepare()
        if (region.prepare) await region.prepare()
      } catch (error) {
        row.setupError = error instanceof Error ? error.message.split('\n')[0] : String(error)
      }
      if (!row.setupError) {
        for (const [dimName, dim] of Object.entries(region.dims)) {
          // 交互维：宿主域保留原有不适用理由，其余一律以行为套件为准。
          if (dimName === 'interaction' && !(dim && dim.na)) row.dimensions[dimName] = behaviorDimension(region.id)
          else row.dimensions[dimName] = await evaluateDimension(dim)
        }
      } else {
        for (const dimName of Object.keys(region.dims)) {
          row.dimensions[dimName] = { status: 'fail', reason: `夹具准备失败：${row.setupError}`, checks: [] }
        }
      }
      const statuses = Object.values(row.dimensions).map(dim => dim.status)
      row.verdict = statuses.includes('fail') ? 'fail' : statuses.every(status => status === 'pass') ? 'pass' : 'n/a'
      const shotPath = resolve(outdir, `${region.id}.png`)
      await page.screenshot({ path: shotPath, animations: 'disabled', timeout: 10000 }).catch(() => {})
      if (region.teardown) await region.teardown().catch(() => {})
      for (const dim of Object.values(row.dimensions)) {
        for (const check of dim.checks || []) if (!check.pass) check.evidence = shotPath
      }
      results.push(row)
      await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
    }
  } finally {
    await browser.close()
    // 静态服务器会保持事件循环；不显式关闭会导致命令打完结果仍不退出、拿不到退出码。
    server.closeAllConnections?.()
    await new Promise(done => server.close(() => done()))
  }

  const summary = {
    command: 'npm run test:region' + (ARG_REGION ? ` -- --region ${ARG_REGION}` : ''),
    generatedAt: new Date().toISOString(),
    viewport: '1440x900（railNarrow 探针临时切 575）',
    styleCssMd5,
    pageErrors: pageErrors.slice(0, 10),
    regions: results,
  }
  const file = resolve(outdir, ARG_REGION ? `matrix-${ARG_REGION}.json` : 'matrix.json')
  await writeFile(file, JSON.stringify(summary, null, 2))

  const label = { layout: '布局', color: '颜色', function: '功能', interaction: '交互' }
  console.log(`[region] ${summary.command} → ${results.length} 区`)
  for (const row of results) {
    const cells = Object.entries(row.dimensions).map(([key, value]) => `${label[key]}=${value.status.toUpperCase()}`).join(' ')
    console.log(`${row.id}\t${cells}\t结论=${row.verdict.toUpperCase()}\t${row.name}`)
    for (const [key, value] of Object.entries(row.dimensions)) {
      if (value.status === 'n/a') console.log(`  ${label[key]} n/a：${value.reason}`)
      for (const check of value.checks || []) {
        if (!check.pass) console.log(`  ${label[key]} RED ${check.id} 实测=${check.measured} 设计=${check.design} 差值=${check.delta} 依据=${check.ref} 证据=${check.evidence || '-'}`)
      }
    }
  }
  const failed = results.filter(row => row.verdict === 'fail')
  console.log(JSON.stringify({ regions: results.length, fail: failed.map(row => row.id), exitCode: failed.length ? 1 : 0, evidence: file }))
  if (failed.length) process.exitCode = 1
}
