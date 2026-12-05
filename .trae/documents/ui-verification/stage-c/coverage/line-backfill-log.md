# 行号回填记录（v4.3 基线）

> 生成时间：2026-11-15｜执行：构建槽统一回填（不分散给各作者，避免两套写法）
> 本文件只记录「行号 + 原文片段」的回填状态与未覆盖清单；判据、数值、断言 id 一律未动。

## 0. 版本基线（先对 hash 再用行号）

| 稿 | 行数 | SHA256（前 8 / 后 8） | 与 `params/frozen.json` |
| --- | --- | --- | --- |
| main-v2 | 1814 → **1859**（v4.3 文末 +45，读取端 split 多 1） | `D32A7D21…0EB556` | 一致（`frozenAt 03:53:46`） |
| narrow-v2 | 721 → **755**（+34） | `33D55F94…C101FD` | 一致 |
| spec-v2 | 1171 → **1224**（+53） | `FA8BC31E…398A2F` | 一致 |

- 回填版本标记统一写法：`v4.3 main D32A7D21` / `v4.3 narrow 33D55F94` / `v4.3 spec FA8BC31E`。两版混排时，**没有版本标记的行号视为未回填**。
- 自校验：`node .trae/documents/ui-verification/stage-c/final-lines-audit.cjs` → **OK=88 BAD=0**。
- v4.3 只做「同行内容替换（8 处）+ 文末追加」，既有行号一处未移动；v4.2 的引用行号除这 8 处外全部照用。
- `params/frozen.json` 已由构建槽更新为 v4.3 三 hash（`frozenAt 2026-11-15T03:53:46+08:00`），与本节表格逐字节一致。

## 1. 已回填清单（回应「先报清单，再决定保留或重做」）

**清单为空：本轮之前没有任何文档被写入设计行号，因此没有需要保留或重做的存量。**

- 本会话此前只新增过 `style.css` **自身**行号（`modules/m09-工作台外壳与状态栏.md` §1.2.1、`coverage/ownership-patch-rev2.md` §6 的分片路标），那是源码行号，与设计稿版本无关。
- 本轮已做的动作（不改行号，只做基线声明）：
  1. `params/A-result-grid.md`、`modules/m05`、`modules/m07`、`modules/m09`、`E-每模块验收句.md` 各加一行「行号基线（2026-11-15）」；
  2. `modules.json` 新增 `designRefVersion` 字段。
- **0 条行号被改写**：hash 未变、无位移，改写只会引入无法复核的差异；命中项只做确认，未命中项进 §3。

## 2. 对账表

| 文档 | 原有行号引用 | 命中 final-lines（已确认） | 仍待回填（未覆盖） | 去重后 | 其中 final-lines 缺项 |
| --- | --- | --- | --- | --- | --- |
| `params/A-result-grid.md` | 82 | 51 | 31 | 22 | 22（表内无对应 M/N/S 项） |
| `params/B-layout-3tier.md` | 0 | 0 | 0 | 0 | 0（该表未用行号，全部走「设计值 + 状态」） |
| `modules/m02-连接树与搜索树.md` | 0 | 0 | 0 | 0 | 0（用「待回填」占位而非行号） |
| `modules/m05-编辑器查找面板.md` | 89 | 13 | 76 | 38 | 38（其中 21 处指向**已作废**的 `.cm-find` 浮层，见 §4） |
| `modules/m06-结果头与结果页脚.md` | 1 | 1 | 0 | 0 | 0 |
| `modules/m07-结果网格.md` | 16 | 3 | 13 | 9 | 9 |
| `modules/m09-工作台外壳与状态栏.md` | 30 | 5 | 25 | 20 | 20 |
| `E-每模块验收句.md` | 5 | 1 | 4 | 4 | 4 |
| `modules.json` | 56 | 10 | 46 | 36 | 36 |

合计：引用 279 条，命中 84 条，待回填 195 条（去重 129 条）。

## 3. 待回填清单（final-lines 未覆盖，不按相邻行猜）

### 3.1 `params/A-result-grid.md`（22 项去重）
`M#L24`、`M#L240`、`M#L240-241`、`M#L242`、`M#L243`、`M#L244`、`M#L251-254`、`M#L251-258`、`M#L252`、`M#L255-258`、`M#L179-180`、`M#L424`、`M#L425`、`M#L427`、`M#L429`、`M#L431`、`M#L432`、`M#L436`、`M#L525`、`M#L543-545`、`M#L557`、`M#L1020`

### 3.2 `modules/m05-编辑器查找面板.md`（38 项去重）
`main-v2 L16`、`main-v2 L142`、`main-v2 L212`、`main-v2 L427`、`main-v2 L428`、`main-v2 L446`、`main-v2 L446-448`、`main-v2 L446-456`、`main-v2 L447`、`main-v2 L447-448`、`main-v2 L448`、`main-v2 L449`、`main-v2 L449-456`、`main-v2 L450-451`、`main-v2 L450-456`、`main-v2 L451`、`main-v2 L452`、`main-v2 L453`、`main-v2 L784-798`、`main-v2 L786`、`main-v2 L787-790`、`main-v2 L789`、`main-v2 L794-795`、`main-v2 L797`、`main-v2 L1265`、`narrow-v2 L20`、`narrow-v2 L563-576`、`spec-v2 L644-666`、`spec-v2 L674-681`、`spec-v2 L674-692`、`spec-v2 L675`、`spec-v2 L676`、`spec-v2 L677`、`spec-v2 L679`、`spec-v2 L680`、`spec-v2 L681`、`spec-v2 L692`、`spec-v2 L695`
> **其中 21 处集中在 `main-v2 L427–456` / `L784–798`**，正是 final-lines §4 判为「已作废」的 `.cm-find` 右上浮层区段（326×76）。这些不是「待回填」，而是**判据要改**：新权威是 `.findbar.cm-findbar` 整行 26（main M14 478–487 / M20 849–860；narrow N10 298–312 / N12 564–574）。已单列进 §4，不在此重复回填。

### 3.3 `modules/m07-结果网格.md`（9 项去重）
`main-v2 L234-266`、`main-v2 L1058`、`spec-v2 L855`、`spec-v2 L882`、`spec-v2 L884`、`spec-v2 L889`、`spec-v2 L891`、`spec-v2 L915`、`spec-v2 L916`

### 3.4 `modules/m09-工作台外壳与状态栏.md`（20 项去重）
`main-v2 L23`、`main-v2 L109`、`main-v2 L218`、`main-v2 L294`、`main-v2 L295`、`main-v2 L355-356`、`main-v2 L1018`、`main-v2 L1020`、`main-v2 L1022`、`main-v2 L1023`、`narrow-v2 L210`、`narrow-v2 L224`、`narrow-v2 L225`、`narrow-v2 L227`、`narrow-v2 L230`、`narrow-v2 L231`、`narrow-v2 L243-244`、`narrow-v2 L417-418`、`narrow-v2 L580-586`、`spec-v2 L861`

### 3.5 `E-每模块验收句.md`（4 项）
`main-v2 L97-101`、`main-v2 L109`、`main-v2 L351-352`、`narrow-v2 L239-240`

### 3.6 `modules.json`（36 项去重）
`main-v2 L22-25`、`main-v2 L24`、`main-v2 L24-25`、`main-v2 L25`、`main-v2 L27`、`main-v2 L66`、`main-v2 L110`、`main-v2 L115-116`、`main-v2 L119`、`main-v2 L124-125`、`main-v2 L128`、`main-v2 L139`、`main-v2 L144`、`main-v2 L145-150`、`main-v2 L190`、`main-v2 L209`、`main-v2 L218-219`、`main-v2 L225`、`main-v2 L235-239`、`main-v2 L295`、`main-v2 L322`、`main-v2 L382`、`main-v2 L383`、`main-v2 L386`、`main-v2 L412-421`、`main-v2 L554`、`main-v2 L672-675`、`main-v2 L672-690`、`main-v2 L700-715`、`main-v2 L858-863`、`main-v2 L900-915`、`main-v2 L957`、`narrow-v2 L21-22`、`spec-v2 L662`、`spec-v2 L664`、`spec-v2 L861`

## 4. `modules.json` designRef 复核：引到作废位置的三类

| # | 位置 | 现值 | 判定 | 处置建议 |
| --- | --- | --- | --- | --- |
| 1 | `modules.json` DG-03（两处：`decisions[2].derivation`、`m05` 段） | 「推翻设计 spec-v2 L664『让给宿主』」 | **行号失效**：spec L664 现文是「脏 SQL 三选一确认」，不是键位让渡；L662 为空行 | 改引 spec **L677–696**（键位核实段）或按裁决只写「DG-03」不写行号。**不擅自改判据，待 Leader 确认** |
| 2 | `modules.json` `m07` 段 | 「焦点在网格内时开查找条（spec-v2 L662）」 | **行号失效**：L662 空行 | 改引 spec **L684/L694**（网格 Ctrl+F 两行）或 final-lines §4 表 |
| 3 | `modules/m05-编辑器查找面板.md` SP01.W 等 21 处 | 以 `main-v2 L446 .cm-find{width:326px}` / `L447` / `L449–456` 作**设计值来源** | **位置已作废**：final-lines §4 明确 `.cm-find`/`.cmf-*` 右上浮层作废，改为 `.findbar.cm-findbar` 底 26 整行条 | 判据改判为 M14/M20（478–487 / 849–860），并同步 `M05-V6`；本条属判据变更，须 Leader 裁决后由 m05 作者执行 |

**不构成问题、只作事实记录的两类**（不得当设计值引用）：
- `#F0F0F0` / `#DCDCDC` / `#4DA0E3`：`modules.json` 内 **0 命中**；`modules/m07` §色值采信边界已明确只作 navicat 形态旁证，`D-navicat对照.md` 属真机事实记录，属合规。
- `m02` 的 17 处「待回填」占位：不是行号，等下一版 `final-lines` 覆盖后再填。

## 5. 复核命令

```powershell
# 1. 自校验（必须 OK=88 BAD=0）
node .trae/documents/ui-verification/stage-c/final-lines-audit.cjs

# 2. 三稿 hash（应与 §0 一致）
Get-FileHash .trae\documents\ui-redesign-main-v2.html,.trae\documents\ui-redesign-narrow-v2.html,.trae\documents\ui-redesign-spec-v2.html -Algorithm SHA256 | ForEach-Object { $_.Hash.ToLower() + "  " + (Split-Path $_.Path -Leaf) }
```

## 6. 不依赖行号的一件事：`assertions` 与实跑条数对齐（2026-11-15）

口径：`assertions` 只写脚本实际执行条数，以 `verify-report/mNN.json` 的 `executed` 为准；计划但未进脚本的条目写进 `scriptNote`，不虚报。`dimensions` 按报告里每条断言的 `dim` 归一（V→layout / C→color / F→function / I→interaction），四项之和必须等于 `assertions`。

| 模块 | 原声明 | 实跑 executed | 处置 |
| --- | --- | --- | --- |
| m00 | 7 | 4 | 改 4；`checks` 里 DOM 签名 / check / style-gate / style-ownership / S4 未进脚本，写 scriptNote |
| m01 | 14 | 16 | 改 16 |
| m02 | 20 | 49 | 改 49 |
| m03 | 17 | 17 | 不变（本会话新建脚本首跑 17） |
| m04 | 22 | 22 | 不变 |
| m05 | 15 | 0（skipped 17，NA） | 改 17（脚本条数）；加 scriptNote：fixture.build 未接 runner 契约 |
| m06 | 26 | 26 | 不变 |
| m07 | 20 | 21 | 改 21 |
| m08 | 21 | 0（skipped 21，NA） | 条数不变；加 scriptNote 说明 NA 原因 |
| m09 | 33 | 33 | 不变（本会话 12 条收口后 33/33 PASS） |
| m10 | 17 | 17 | 不变 |
| m11 | 14 | 14（failed 14 / na 56） | 条数不变；加 scriptNote：全红是实现未收敛，不是条数问题 |
| m12 | 16 | 18 | 改 18（本轮实跑补出 m12.json） |
| m13 | 14 | 14 | 不变 |
| m14 | 20 | 22 | 改 22（本轮实跑补出 m14.json） |

另：顶层 `designRefVersion` 先按 v4.2（`OK=64`）写入，v4.3 重出后已改为 `v4.3 / main D32A7D21 · narrow 33D55F94 · spec FA8BC31E（OK=88 BAD=0）`，供后续判断「这批行号是哪一版」。

## 7. v4.3 八处「同行内容变更」的核对结论（2026-11-15）

v4.3 的三份稿行号未移动，但有 8 处同行片段被替换。按 `final-lines.md` 的 M44–M47 / N22–N24 / S17 重新核对，引用一律写成「稿名 + 选择器锚 + 新原文片段」，旧片段作废。

| # | final-lines id | 稿名 · 行号（v4.3） | 选择器 / 锚点 | 新原文片段（作废旧片段） | 本文档系引用情况 |
| --- | --- | --- | --- | --- | --- |
| 1 | M47 | main-v2 · L596 | 注释（断点让位） | `编辑器查找条窄档已改由容器查询驱动`（旧 `.cm-findbar .fb-field.rep,.cm-findbar .fb-act{display:none}` 作废） | 仅 m05 文档引用，m05 自改，本轮不动 |
| 2 | M46 | main-v2 · L675 | `.task-new` / `.tn-label` | `<span class="tn-label">新建任务</span>`（旧无 `.tn-label` 包裹） | 见下「误引登记」，非本文档系有效引用 |
| 3 | M45 | main-v2 · L853 | `.fb-act[aria-pressed]` | `aria-label="使用正则表达式"`（新增 `.*` / `W` 两开关） | 仅 m05 文档引用 |
| 4 | M44 | main-v2 · **L875–878（四行区间）** | `.res-actions .icon-btn.wide` | `<button class="icon-btn wide" aria-label="收起结果区"`（四键均加 `.wide` + `.lbl`） | **m06 文档 2 处已改**（§3.1 ACTION.glyph、§7 C-06-11），旧 `L870-875` / `L871` 作废 |
| 5 | N24 | narrow-v2 · L309 | 注释（断点让位） | `编辑器查找条窄档已改由容器查询驱动` | 仅 m05 文档引用 |
| 6 | N23 | narrow-v2 · L397 | `.tn-label` | `<span class="tn-label">新建任务</span>` | 无引用 |
| 7 | N22 | narrow-v2 · L568 | `.fb-act[aria-pressed]` | `aria-label="使用正则表达式"`（新增两开关） | 仅 m05 文档引用 |
| 8 | S17 | spec-v2 · L509 | §22 动作组条目 | `宽档 = 图标 + 文字、高恒 24，≤1024 收纯图标 24×24` | 无直接引用；m06 按 M44 落实 |

**L672-675 误引已裁决并处理（2026-11-15，见 `deviations.md` D45）**：Leader 明确「不改引到 L679」——`.ver` 是绑定页签属性，拿来给 picker 背书只是换个更隐蔽的错锚点。按断言对象拆两类：

| 类 | 判定 | 处置 | 落点 |
| --- | --- | --- | --- |
| ① 绑定页签版本徽标 | 引用改指 `main-v2 L679` 的 `.ver`，并注明作用域 | 已改 | `D-navicat对照.md` 第 124 行 |
| ② 查询 picker 带版本 tag | 源码核实：`sql-toolbar-template-picker.tsx:87-88` 只渲染 `<strong>title</strong>` + `<small>summary</small>`，**无版本徽标** → 判据作废，改「不得出现版本 tag」，设计稿与本实现均无此元素 | 已改 6 处 | `C-逐条问题定位.md`（第 115、117、215 行）、`E-每模块验收句.md`（F4/F5）、`modules.json`（DG-04 derivation、m04 checks） |
| ③ 查询列表本身带版本徽标（m11） | 源码核实有两处实渲染：`queries-page.tsx:155` `.db-queries-version`、`connection-tree.tsx:106` `.db-tree-note` → 「实现事实 + 我方独有」，设计依据栏写「无设计依据，样式参照 L679 `.ver`」，登记 D45 | 已改 2 处 | `E-每模块验收句.md` §12 V1、`modules.json` m11 checks |

`E-每模块验收句.md` 第 358 行的泛引 `main-v2 L672-715` 同步删除，改「按结构断言判（设计稿无第三个 picker）」。m05 文档未动。

**已批准改引（本轮已执行）**：`modules.json` DG-03 两处 `spec-v2 L664` → `spec-v2 L677–696`（§17 键位实测表）；`modules.json` m07 段 `spec-v2 L662` → `L684` / `L694`（网格 Ctrl+F 两行）。m05 文档（含 §11.3 与 21 处 `.cm-find`）按批示未动。

**本轮已填文件清单（文件 / 条数 / 版本）**：

| 文件 | 条数 | 版本 |
| --- | --- | --- |
| `modules/m06-结果头与结果页脚.md` | 3 处引用（M44 区间）+ 1 条基线声明 | `v4.3 main D32A7D21` |
| `modules.json` | 6 处引用（DG-03 ×2、m07 ×1、DG-04 ×1、m04 ×1、m11 ×1）+ `designRefVersion` | `v4.3` 三 hash |
| `coverage/line-backfill-log.md` | 本表 8 条 + 误引裁决表 + 基线改写 | `v4.3` 三 hash |
| `params/A-result-grid.md`、`modules/m07-结果网格.md`、`modules/m09-工作台外壳与状态栏.md` | 各 1 条基线声明（0 处命中变更行） | `v4.3` 三 hash |
| `E-每模块验收句.md` | 4 处引用（F4/F5/§12 前导/V1）+ 1 条基线声明 | `v4.3` 三 hash |
| `C-逐条问题定位.md` | 3 处（picker 版本 tag 判据作废） | `v4.3` 三 hash |
| `D-navicat对照.md` | 1 处（绑定页签 `.ver` 改引 L679） | `v4.3 main D32A7D21` |
| `deviations.md` | 新增 D45（1 条） | `v4.3` 三 hash |
| `modules/m05-编辑器查找面板.md` | **0（按批示不动）** | — |

每次填完均跑 `final-lines-audit.cjs`，最后一次输出 `OK=88 BAD=0`。

