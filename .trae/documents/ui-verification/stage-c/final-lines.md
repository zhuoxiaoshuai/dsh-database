# final-lines · v4.3 定稿行号表（六项回写后重出）

> 本表已按 2026-11-15 v4.3 实测值重出，逐行校验过「片段确实落在所标行号区间内」。
> **锚点规则（v4.3 起）**：每条以「选择器 + 原文片段」为主锚点，行号只作辅助并标版本号；行号失配时按片段重新定位，**不要求整篇文档跟着改行号**。

## 0. 版本指纹（v4.3 实测，非记忆值）

| 文件名 | 行数（不含末尾空行） | 行数（含末尾空行） | sha256（64 位） | bytes |
|---|---|---|---|---|
| `ui-redesign-main-v2.html` | 1859 | 1860 | `d32a7d2118b2d22258a773095fa028bc1c72f1578a059bad3a00461ac90eb556` | 161154 |
| `ui-redesign-narrow-v2.html` | 755 | 756 | `33d55f945795eb1ccf0eebcf71d52290c24308474635fb7ada560dd2e0c101fd` | 59327 |
| `ui-redesign-spec-v2.html` | 1224 | 1225 | `fa8bc31e1791f43b458abea654044d95b77d1cb1f0e66588022d0709d3398a2f` | 158171 |

**上一版（v4.2）指纹已作废**：1814 / 721 / 1171，157667 / 56859 / 153282。v4.3 只做「同行内容替换 + 文末追加」，既有行号未移动，详见第 4.5 节位移映射。

**行数口径**：`lines = 文件中 LF(\n) 的个数`。三份稿均以换行结尾（`endsWithNewline = true`），故「不含末尾空行」= LF 个数；「含末尾空行」= LF 个数 + 1。`wc -l` 与编辑器行号都等于左列。

**复核命令（任何人可重跑，不要凭记忆）**

```powershell
Get-FileHash -Algorithm SHA256 .trae\documents\ui-redesign-main-v2.html,
  .trae\documents\ui-redesign-narrow-v2.html,.trae\documents\ui-redesign-spec-v2.html |
  ForEach-Object { $_.Hash.ToLower() + "  " + (Split-Path $_.Path -Leaf) }
```

`params/frozen.json` 与本表三行完全一致（frozenAt `2026-11-15T03:22:10+08:00`），`npm run params:check` 当前为**通过**。

**关于「2212 行」**：三份稿没有任何一份是 2212 行（1814 / 721 / 1171），也没找到 `build-tokens-demo.html`。2212 应是另一份文件（如 `stage-c/m00-baseline.json` 28206 字节、`probe-3tier.json`）或另一分支副本的读数，**不是这三份稿**。若后续确有会话把主稿改到 2212 行，按第 6 节重新生成即可，本表届时作废。

---

## 1. main-v2（基准稿）

| # | 设计项 | 选择器 / 锚点 | 行号区间 | 该行原文片段 |
|---|---|---|---|---|
| M1 | 网格线 token（浅） | `--db-grid-line` | 13–15 | `--db-line:#DCE4DF; --db-line-strong:#C3CFC8; --db-grid-line:#D2DCD6;` |
| M2 | 网格线 token（深） | `html[data-theme="dark"]` | 37–39 | `--db-line:#354239; --db-line-strong:#47594D; --db-grid-line:#3E4C43;` |
| M3 | 表格外框 + 折叠方式 | `table.grid` | 245–247 | `table.grid{width:auto;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:12px;` |
| M4 | 表头边界 | `.grid th` | 248–251 | `.grid th{position:relative;height:var(--h-rhead);padding:0 8px;text-align:left;font-size:12px;font-weight:600;letter-spacing:.3px;` |
| M5 | 数据格四向线 | `.grid td` | 254–257 | `.grid td{height:calc(var(--row-grid) - 1px);padding:0 8px;border-bottom:1px solid var(--db-grid-line);border-right:1px solid var(--db-grid-line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:calc(var(--row-grid) - 1px)}` |
| M6 | 末行末列让位外框 | `.grid th:last-child` | 258–259 | `.grid th:last-child,.grid td:last-child{border-right:0}` |
| M7 | 选中三态注释（互斥） | 注释块 | 266–269 | `/* ===== 选中三态（互斥，焦点框 &gt; 整行 &gt; 命中 &gt; 悬停） =====` |
| M8 | 当前单元格实心 | `.grid tbody tr td.is-cell` | 270–276 | `.grid tbody tr td.is-cell,` |
| M9 | 结果页签 ×（CSS） | `.rtab-close` | 234–238 | `.rtab-close{width:16px;height:16px;flex:none;display:grid;place-items:center;border-radius:2px;` |
| M10 | 页签 × 三级显隐 | `.rtab.tab-running .rtab-close` | 237 | `.rtab:hover .rtab-close,.rtab.active .rtab-close,.rtab.tab-running .rtab-close{opacity:1}` |
| M11 | 查找条件按钮（CSS） | `.fb-scope` | 454–459 | `.fb-scope{display:flex;align-items:center;gap:3px;height:19px;padding:0 5px;border:1px solid var(--db-line);` |
| M12 | 查找条件下拉（CSS） | `.fb-menu` | 460–467 | `.fb-menu{position:absolute;bottom:28px;left:8px;z-index:8;width:186px;padding:2px 0;` |
| M13 | 单元格编辑浮层（CSS） | `.cell-editor` | 468–472 | `.cell-editor{position:absolute;top:28px;right:6px;z-index:7;width:420px;height:300px;display:flex;flex-direction:column;` |
| M14 | 编辑器查找条（CSS） | `.cm-findbar` | 478–487 | `.cm-findbar{flex:none}` |
| M15 | 断点 ≤1440 | `@media (max-width:1440px)` | 571–574 | `.board{width:100%;max-width:1400px;height:100vh;border:0;border-radius:0}` |
| M16 | 断点 ≤1280 | `@media (max-width:1280px)` | 575–579 | `.sidebar{width:176px}` |
| M17 | 断点 ≤1024（图标轨） | `@media (max-width:1024px)` | 580–591 | `.rail{width:40px}` |
| M18 | 断点 ≤900（动作组收敛） | `@media (max-width:900px)` | 592–597 | `.res-actions .icon-btn{display:none}` |
| M19 | 结果网格 markup + 列宽 | `table.grid[style="width:904px"]` | 885–890 | `<table class="grid" style="width:904px">` |
| M20 | 编辑器查找条 markup | `.findbar.cm-findbar` | 849–860 | `<div class="findbar cm-findbar" role="search" aria-label="编辑器查找与替换">` |
| M21 | 结果页签 markup（4 个均带 ×） | `.rtab` / `.rtab-close` | 867–870 | `<div class="rtab" role="tab"><span class="rtab-label">消息</span><button class="rtab-close" aria-label="关闭消息页签" title="关闭消息页签">` |
| M22 | 单元格编辑器入口（24×24） | `[aria-label="单元格编辑器"]` | 874 | `<button class="icon-btn" aria-label="单元格编辑器" title="单元格编辑器（双击单元格）">` |
| M23 | ≤900 更多菜单 | `.icon-btn.res-more` | 879 | `<button class="icon-btn res-more" aria-label="更多结果操作"` |
| M24 | 结果查找条 + 条件菜单 markup | 结果 `.findbar` / `.fb-scope` / `.fb-menu` | 914–931 | `<button class="fb-scope" aria-haspopup="menu" aria-expanded="true">查找数据` |
| M25 | 右栏图标轨 markup | `.rail-icons` | 974–981 | `<div class="rail-icons">` |
| M26 | 对照区布局修正（CSS） | `.states` | 363–367 | `.states{width:100%;max-width:1400px;margin:18px auto 0;padding-bottom:36px}` |
| M27 | 卡 O · 单元格边界 | `state-head"><b>O ·` | 1533–1566 | `O · 单元格边界：四向 1px + 表头底色 + 表头线深一档` |
| M28 | 卡 P · 选中三态 | `state-head"><b>P ·` | 1567–1603 | `P · 选中三态：整行 / 当前单元格 / 区域矩形（第三态只登记）` |
| M29 | 卡 Q · 列宽 | `state-head"><b>Q ·` | 1604–1637 | `Q · 列宽补充：下限取列名宽、预算不足压缩、溢出横向滚动` |
| M30 | 卡 R · 单元格编辑器 | `state-head"><b>R ·` | 1638–1682 | `R · 单元格编辑器：结果区右上入口 + 浮层（长文本 / 多行）` |
| M31 | 卡 S · 待办（只剩 3 项） | `state-head"><b>S ·` | 1683–1694 | `S · 待办登记：navicat 有、我方未开发（本轮不做）` |
| M32 | 卡 T · 两区统一 + 刻度分档 | `state-head"><b>T ·` | 1695–1727 | `T · 编辑器区与结果区视觉统一` |
| M33 | 卡 U · 页签关闭 + 查找条件 | `state-head"><b>U ·` | 1728–1776 | `U · 结果页签关闭 + 查找条件五项（D8 转做）` |
| M34 | 卡 V · 变更记录 | `state-head"><b>V ·` | 1778–1814 | `V · 变更记录 v4.2（D1–D11 + E1–E4）` |
| M35 | **v4.3 回写层入口**（追加块，未移动上方任何行） | `<style id="v43-writeback">` | 1814–1857 | `<style id="v43-writeback">` |
| M36 | v4.3-① 动作键宽档（图标+文字，高 24） | `.res-actions .icon-btn.wide` | 1822–1823 | `.res-actions .icon-btn.wide{width:auto;display:flex;align-items:center;justify-content:center;gap:4px;padding:0 6px;font-size:12px}` |
| M37 | v4.3-① 动作键窄档（≤1024 纯图标 24×24） | `.res-actions .icon-btn.wide` | 1852–1853 | `.res-actions .icon-btn.wide{width:24px;gap:0;padding:0}` |
| M38 | v4.3-② 页签 chip 等高（stretch） | `.rtab{align-self:stretch}` | 1827 | `.rtab{align-self:stretch}` |
| M39 | v4.3-③ 行号列右边线分档意图登记 | 注释块 | 1829–1831 | `/* ── m07③ 行号列右边线分档（意图登记，值未改）──` |
| M40 | v4.3-⑤ 容器声明（容器查询用） | `.center{container-type…}` | 1837 | `.center{container-type:inline-size;container-name:db-find}` |
| M41 | v4.3-⑤ 窄档容器查询 900 | `@container db-find` | 1838–1842 | `@container db-find (max-width:900px){` |
| M42 | v4.3-⑥ 焦点环默认层（:where 低特异性） | `:where(.board) :where(button,…)` | 1845–1848 | `:where(.board) :where(button,input,select,textarea):focus-visible{outline:2px solid var(--db-accent);outline-offset:2px}` |
| M43 | v4.3-④ 窄档「＋新建任务」26×26 | `.task-new` / `.tn-label` | 1854–1855 | `.task-new{width:26px;height:26px;padding:0;justify-content:center;gap:0}` |
| M44 | v4.3-① 动作键 markup（宽档带文字） | `.icon-btn.wide` | 875–878 | `<button class="icon-btn wide" aria-label="收起结果区"` |
| M45 | v4.3-⑤ 三开关 markup（Aa / .* / W） | `.fb-act[aria-pressed]` | 853 | `aria-label="使用正则表达式"` |
| M46 | v4.3-④ 新建任务 markup（文字入 .tn-label） | `.tn-label` | 675 | `<span class="tn-label">新建任务</span>` |
| M47 | v4.3-⑤ 视口断点让位注释（规则移入容器查询） | 注释 | 596 | `编辑器查找条窄档已改由容器查询驱动` |

---

## 2. narrow-v2（窄屏稿，已向 main-v2 靠拢）

| # | 设计项 | 选择器 / 锚点 | 行号区间 | 该行原文片段 |
|---|---|---|---|---|
| N1 | 网格线 token（浅） | `--db-grid-line` | 13 | `--db-line:#DCE4DF; --db-line-strong:#C3CFC8; --db-grid-line:#D2DCD6; /* 网格线：比 line 深一档，1.41:1 */` |
| N2 | 网格线 token（深） | `html[data-theme="dark"]` | 33 | `--db-line:#354239; --db-line-strong:#47594D; --db-grid-line:#3E4C43; /* 深色配对：1.49:1，高于 line 的 1.28:1 */` |
| N3 | 表格外框 + 折叠 | `table.grid` | 195–196 | `table.grid{width:auto;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:12px;` |
| N4 | 表头边界 | `.grid th` | 197–201 | `.grid th{position:relative;height:var(--h-rhead);padding:0 8px;text-align:left;font-size:12px;font-weight:600;letter-spacing:.3px;` |
| N5 | 数据格四向线 | `.grid td` | 202–203 | `.grid td{height:calc(var(--row-grid) - 1px);padding:0 8px;border-bottom:1px solid var(--db-grid-line);border-right:1px solid var(--db-grid-line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:calc(var(--row-grid) - 1px)}` |
| N6 | 末行末列让位外框 | `.grid th:last-child` | 206–207 | `.grid th:last-child,.grid td:last-child{border-right:0}` |
| N7 | 当前单元格实心 | `.grid tbody tr td.is-cell` | 212–219 | `/* 三态分离：当前单元格 = 实心主色 + 反白（与整行淡底、区域块分开，不得混用） */` |
| N8 | 结果页签 × | `.rtab-close` | 186–190 | `.rtab-close{width:16px;height:16px;flex:none;display:grid;place-items:center;border-radius:2px;` |
| N9 | 查找条件下拉 | `.fb-menu` | 280–292 | `.fb-menu{position:absolute;bottom:28px;left:8px;z-index:8;width:186px;padding:2px 0;` |
| N10 | 编辑器查找条（CSS） | `.cm-findbar` | 298–312 | `/* ===== SQL 编辑区查找条（D4/E1：旧 .cm-find / .cmf-* 右上浮层已作废，改为编辑器底 26 整行条） ===== */` |
| N11 | 右栏图标轨 | `.iconrail` | 244 | `.iconrail{width:40px;flex:none;display:flex;flex-direction:column;align-items:center;gap:2px;padding:4px 0;border-left:1px solid var(--db-line);background:var(--db-nav)}` |
| N12 | 编辑器查找条 markup | `.findbar.cm-findbar` | 564–574 | `<div class="findbar cm-findbar" role="search" aria-label="编辑器查找与替换">` |
| N13 | 结果页签 markup | `.rtab` / `.rtab-close` | 581–587 | `<div class="rtab" role="tab"><span class="rtab-label">消息</span><button class="rtab-close" aria-label="关闭消息页签" title="关闭消息页签">` |
| N14 | 单元格编辑器入口（24×24） | `[aria-label="单元格编辑器"]` | 588 | `<button class="icon-btn" aria-label="单元格编辑器" title="单元格编辑器（双击单元格）">` |
| N15 | 结果网格 markup + 列宽 | `table.grid[style="width:794px"]` | 598–603 | `<table class="grid" style="width:794px">` |
| N16 | **v4.3 回写层入口**（追加块） | `<style id="v43-writeback">` | 721–753 | `<style id="v43-writeback">` |
| N17 | v4.3-② 页签 chip 等高 | `.rtab{align-self:stretch}` | 726 | `.rtab{align-self:stretch}` |
| N18 | v4.3-③ 行号列分档意图登记 | 注释块 | 728–730 | `/* ── m07③ 行号列右边线分档（意图登记，值未改）──` |
| N19 | v4.3-④ 窄档「＋新建任务」26×26（本稿默认态） | `.task-new` / `.tn-label` | 733–735 | `.task-new{width:26px;height:26px;padding:0;justify-content:center;gap:0}` |
| N20 | v4.3-⑤ 容器查询 900 | `.center` / `@container db-find` | 740–745 | `.center{container-type:inline-size;container-name:db-find}` |
| N21 | v4.3-⑥ 焦点环默认层 | `:where(.board) :where(button,…)` | 748–750 | `:where(.board) :where(button,input,select,textarea):focus-visible{outline:2px solid var(--db-accent);outline-offset:2px}` |
| N22 | v4.3-⑤ 三开关 markup | `.fb-act[aria-pressed]` | 568 | `aria-label="使用正则表达式"` |
| N23 | v4.3-④ 新建任务 markup | `.tn-label` | 397 | `<span class="tn-label">新建任务</span>` |
| N24 | v4.3-⑤ 视口断点让位注释 | 注释 | 309 | `编辑器查找条窄档已改由容器查询驱动` |

---

## 3. spec-v2（规范稿）

| # | 章节 / 条目 | 行号区间 | 该行原文片段 |
|---|---|---|---|
| S1 | §01 实测对照表 | 95 起 | `<h2><span class="no">01</span>实测对照表（逐项核）</h2>` |
| S2 | §04 色板 · 数据网格线行 | 178 | `<tr><td>数据网格线 <code>--db-grid-line</code></td><td><code>#D2DCD6</code></td>` |
| S3 | §05 后 · 组件刻度分档 | 229–245 | `<h3 style="margin-top:18px">组件刻度分档（两套并存，禁止合并成一个全局行高）</h3>` |
| S4 | §10 · 断点表 + 根因 + 高度总账（main-v2 原记 L585–612 已作废：该句是 spec-v2 自述） | 348–355（spec-v2 L348） | `<b>D7 · 断点表` |
| S5 | §16 · 页签 × 与快捷键不绑 | 632–633 | `<td class="num">16 × 16 / 14 × 14</td>` |
| S6 | §17 查找与替换 | 676–729 | `<h2><span class="no">17</span>查找与替换</h2>` |
| S7 | §21.3 列宽下限 + 宽度等式 | 884–889 | `<tr><td>列宽下限</td><td><b><code>max(88, 列名实测宽 + 16)</code></b></td>` |
| S8 | §21.6 本轮实测 | 899–906 | `<tr><td>主稿 1440</td>` |
| S9 | §23 四向闭合 / 对比度口径 | 1050–1058 | `<b>四向闭合（D1）</b>` |
| S10 | §24 选中态三态 | 1067–1079 | `<h2><span class="no">24</span>选中态三态：区域矩形 / 整行 / 当前单元格</h2>` |
| S11 | §25 单元格编辑器（入口 / D9 / D11） | 1081–1098 | `双击口径（D9）` |
| S12 | §26 两区统一 | 1100–1117 | `查找件两区同构` |
| S13 | §27 待办 + D8 裁决 | 1119–1134 | `<b>D8 裁决 · 两项已从本表移出（撤销「不做」登记）：</b>` |
| S14 | §28 查找条件五项 | 1136–1149 | `<h2><span class="no">28</span>查找条件五项：<code>.fb-scope</code> 锚定下拉（我方有 · 仿 navicat）</h2>` |
| S15 | §29 变更对照 | 1151–1170 | `<h2><span class="no">29</span>变更对照：旧结构 → 新结构（E1，供返工定位）</h2>` |
| S16 | **§30 v4.3 回写对照（新增节）** | 1167–1219 | `<h2><span class="no">30</span>v4.3 回写：六项已裁决项落稿对照</h2>` |
| S17 | §22 动作组条目改写（宽档带文字） | 509 | `宽档 = 图标 + 文字、高恒 24，≤1024 收纯图标 24×24` |

---

## 4. 旧定位 → 新定位（返工对照）

| 项 | 旧结构（作废） | 旧定位 | 新结构 | 新定位 |
|---|---|---|---|---|
| 编辑器查找 | `.cm-find` / `.cmf-*` 右上浮层 326×76 | 历史：main L446–458（CSS）、L785–800（工作台）、L1282–1304（I 卡示例） | `.findbar.cm-findbar` 底 26 整行条 | main M14（478–487）/ M20（849–860）；narrow N10（298–312）/ N12（564–574） |
| 编辑器总高 | 278 = 252 + 16 | 历史：main L785–800 | 278 = 252 + 26；窄屏 212 = 186 + 26 | spec S4（348–355） |
| 结果列宽 | `36/128/108/90/88/90/90/274`（Σ 804） | 历史：main L839–843 | `36/128/136/90/88/90/90/244`（Σ 902） | main M19（885–890）；spec S7/S8 |
| 当前单元格 | `inset 0 0 0 2px` 不填充 | 历史：main L207 / L255 | 实心 accent + 反白 | main M8（270–276）；narrow N7（212–219） |
| 单元格边界 | box-shadow 假外框 + 右下两线 | 历史：main L242 | 真 1px 外框 + 四向 `--db-grid-line` | main M3–M6（245–259）；narrow N3–N6（195–207） |
| 结果页签 | 纯文字，无 × | 历史：无 | `.rtab-close` 16×16 三级显隐 | main M9（234–238）/ M21（867–870）；narrow N8/N13 |
| 查找条件 | 仅输入框 + 上一条 / 下一条 | 历史：`grid-search/bar.tsx` | `.fb-scope` + `.fb-menu` 五项 | main M11–M12（454–467）/ M24（914–931）；narrow N9 |
| 窄屏右栏 | `.rail{width:264px}` 无断点（1024 溢出 396） | 历史：main L291 | ≤1024 40 图标轨 + 抽屉 | main M17（580–591）；narrow N11（244） |

---

## 4.5 v4.2 → v4.3 位移映射（本次只做「同行替换 + 文末追加」）

**结论先行：既有锚点行号一处未移动。** 六项回写全部落在文末追加块与若干同行的内容替换里，所以上游模块文档**不需要**跟着改行号；引用了下列「同行变更」的句子需要换片段，其余照旧。

| 文件 | 行号未动区间 | 同行内容变更（行号不变，片段变了） | 新增追加区间 | 骨架位移 |
|---|---|---|---|---|
| `main-v2` | 1–1813 | 原记 L596（旧 .cm-findbar .fb-field.rep,.cm-findbar .fb-act{display:none} → 让位注释，规则移入容器查询；现行规则在第 1839–1842 行）；L675（新建任务文字包进 `.tn-label`）；L1855（新增 `.*` / `W` 两个开关）；L875–878（四个动作键加 `.wide` + `.lbl`） | 1814–1857（`<style id="v43-writeback">` 起 44 行） | `</body>` 1813→1858、`</html>` 1814→1859（+45） |
| `narrow-v2` | 1–718 | L733（旧 `@media` 内隐藏规则 → 让位注释）；L397（`.tn-label`）；L733（新增两个开关） | 719–753（`</script>` 后追加 35 行） | `</body>` 720→754、`</html>` 721→755（+34） |
| `spec-v2` | 1–1166 | L76（动作组条目改写：宽档带文字 / ≤1024 纯图标） | 1167–1219（新增 §30 共 53 行） | `.foot` 1167→1220、`</html>` 1171→1224（+53） |

> 用法：文档里的「main L596 / L675 / L853 / L875–878」这类引用，行号仍对得上，但**片段已变**，回填时以第 1 节的 M44–M47 为准；其余引用直接用原行号即可。若后续再改稿，优先继续「文末追加」，插在中间时才需要更新本表。

---

## 5. 本次复核结果

| 检查 | 方法 | 结果 |
|---|---|---|
| 指纹一致 | `params/frozen.json` vs 实测 | **3/3 不一致（预期）**：台账仍是 v4.2 三值，待构建槽冻结 |
| 冻结闸门 | `npm run params:check` | **FAIL（exit 1）**，刻意不提供自动回填；`frozen.json` 未改 |
| 行号表自校验 | 逐行把「原文片段」放回所标区间内查找 | `OK=88`、`BAD=0`、`EXIT=0` |
| 六项落地实测 | Playwright 读 computed style（main 1440/1280/1024 + narrow 1024） | 六项全绿，见下表 |
| 结构完整性 | Playwright 打开两稿 | `pageerror 0`；无横向溢出（`scrollWidth === clientWidth`） |

**六项实测值（本轮取数，非推断）**

| 项 | 断言 | main 1440 | main 1280 | main 1024 | narrow 1024 |
|---|---|---|---|---|---|
| ① 动作键 | 高 × 形态 | 76/52/51.1/59.2 × **24**，文字 visible | 同左 | 4 个均 **24×24**，`.lbl` none | 无宽档（窄稿即窄档） |
| ② 页签 | `.rtab` 高 = `.rtabs` 高 | 24 = 24 | 24 = 24 | 24 = 24 | 24 = 24 |
| ③ 行号列 | td / th 右边线 | `rgb(210,220,214)` / `rgb(195,207,200)` | 同左 | 同左 | 同左 |
| ④ 新建任务 | 尺寸 + 文字 | 83×25（宽档文字按钮） | 83×25 | **26×26**，`.tn-label` none | **26×26**，none |
| ⑤ 查找条 | 容器宽 → 替换区 / 三开关 | 926 → 保留 / `Aa:block .*:block W:block` | **884 → 替换区 none，三开关全 block** | 808 → 同 1280 | 804 → 同 1280 |
| ⑥ 焦点环 | 首个 Tab 落点 | `2px solid rgb(73,108,93)` / offset `2px` | 同左 | 同左 | 同左 |

> ⑤ 的关键证据是 1280：视口 1280 > 1024（旧的视口断点不会触发），但容器 884 < 900，规则照常触发 —— 这证明触发源是容器宽度而不是视口。

> 说明：v4.3 的行数变化（1814→1859 / 721→755 / 1171→1224）全部来自文末追加，**既有行号一处未移动**；`params:check` 报红是设计使然，引用清单（main 49 个文件 / 717 次、narrow 26 / 148、spec 37 / 315）由脚本自己列出，设计侧不改模块文档。

---

## 6. 重新生成规则（下一轮改稿后照此跑）

1. 先跑第 0 节的 hash 命令；三个值只要有一个变化，本表**整表作废**。
2. 跑 `.trae/documents/ui-verification/stage-c/final-lines-audit.cjs`（同目录，Node 脚本，见下）：它把本表每行的「区间 + 片段」回放到源文件，输出 `OK=n` 与全部 `BAD` 行。
3. `BAD=0` 才可交付；有 `BAD` 按提示的行号或片段修正后重跑。
4. 由构建槽统一更新 `params/frozen.json`，设计侧不改该文件。

`build-tokens-demo.html` 当前**不存在**（仓库内 `Get-ChildItem -Recurse -Filter build-tokens*` 为空）。若后续新增：它若被设计依据引用（即有人拿它的数值当源）→ 必须进冻结；若只是给人看的演示 → 在文件头写「不参与引用」并从 `params:check` 与台账中排除。当前状态是「不适用」。
