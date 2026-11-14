# B. style.css 拆分与所有权校验（rev5 · 按位置切，逐字节等价）

> rev5 按 `review-stage3.md` 定稿：分片 = 原文件的**连续区间**，拼接产物与冻结原件逐字节等价；顺序类判据全部删除，只留一条等价性判据。rev4 的 F1/F2/F4/F5 保留，但修掉三处恒真/可绕（F1 漏 `createsCss`、F3 CI 恒真、F5 词法可绕）。

## 1. 切分方式：按位置，不按语义

1. 冻结原件到 `.trae/documents/ui-verification/stage-c/baseline/style-frozen.css`（拆分前的 `src/client/style.css`，只读），sha256 记进 manifest。
2. m00 把原件按**连续区间**切成 N 片，每片一文件，名 `<owner>-<序号>.css`（`m14-a.css`、`m03-b.css`…）：owner 写在文件名里，归属不用查 manifest。
3. 区间边界只能落在两条顶层规则之间；`@media` / `@layer` / `@scope` / `@container` / `@keyframes` 容器**整块落在同一片内**，不得拆开容器。
4. 一个模块在原文件中分散几处就有几片，`-a`/`-b`/`-c` 按原文件出现顺序编号；全部按编号顺序排列，**层叠顺序由位置保证，不靠 `order` 字段去凑**。
5. 同一区间服务多个模块的，**整块归 m14 共有区**，其它模块要改走跨模块申请（A §5），不许为归属拆块重排。点名两处（行号对冻结件）：
   - L1584-1588 `@media (max-width:1024)`：m09 变量 + m03 命令条 `padding`；
   - L1705-1727 `@media (max-width:1024)`：m03 命令条 `padding:1.5px 6px;gap:4px`（L1706）+ m04 picker `max-width:82px`（L1709）。
   → **DG-01 的 82px 由 m14 持有**，m04 要改走跨模块申请，数值不变。
6. `style.css` = 分片按 manifest `ranges` 平铺拼接，第 1 行固定 `@import './theme.css';`；任何模块不得手改 `style.css`。

### 1.1 manifest 形态

```json
{
  "frozen": "baseline/style-frozen.css",
  "frozenSha256": "…",
  "ranges": [
    { "file": "m14-a.css", "owner": "m14", "start": 1, "end": 96 },
    { "file": "m03-a.css", "owner": "m03", "start": 97, "end": 1583 },
    { "file": "m14-b.css", "owner": "m14", "start": 1584, "end": 1588, "shared": true },
    { "file": "m14-c.css", "owner": "m14", "start": 1705, "end": 1727, "shared": true }
  ],
  "sharedRules": [{ "rule": ".db-mono", "reason": "编辑器与网格共用等宽字体，两侧都会覆盖" }]
}
```

- `ranges` 必须**连续、无洞、无重叠**覆盖冻结件 `[1, 末行]`，`start/end` 即冻结件行号。
- 不再有 `order`、`importantCounts`：顺序由位置决定；`!important` 基线只有一份独立文件（§2 F5）。
- 唯一允许的额外文本：片首 `/* slice: m03-a (frozen 97-1583) */`。

## 2. 校验规则（F1–F5）

| # | 规则 | 判定 | 失败信息 |
|---|---|---|---|
| F1 | 文件级所有权 | 模块 diff 中每个文件 ∈ `files` ∪ `writeSetCss` ∪ `createsCss`；CSS 分片按 `styles/<owner>-*.css` 通配，owner 取自文件名。**`createsCss` 必须计入**，否则 `--batch 0` 新建 17 个分片会把 m00 自己判红（review-stage3 M1） | `foreign-file:<path> (owner=<mXX>)` |
| F2 | CSS 单一写者 | 每个分片只出现在一个模块的 `writeSetCss`；`style.css` / `style-css.ts` / `theme.css` 出现在任何写集即红 | `duplicate-css-owner:<file>` / `generated-file-edited:<file>` |
| F3 | 拼接等价（唯一顺序判据） | 两处调用：①**迁移**（仅 m00）`norm(concat(ranges)) === norm(frozen)`；②**常驻**（所有批次）`sha256(磁盘 style.css) === sha256(concat(当前分片))`。`norm` 只删归属注释/片界注释与行尾空白，其余字节（缩进、换行、声明顺序、at-rule 内部空白）全保留；另断言第 1 行是 `@import './theme.css';`、`ranges` 连续无重叠 | `style-not-equivalent:<首个差异行>` / `stale-style-css` |
| F4 | 共用规则唯一（粗筛） | 同一选择器+声明不得出现在两个分片；m14 的 base 片同样参与比较；`manifest.sharedRules` 未登记即红 | `duplicated-shared-rule:<selector>` |
| F5 | `!important` 只减不增 | 唯一基线 `scripts/style-ownership.important-counts.json`，形状 `{ "<file>": { "total": n, "bySelector": { "<sel>": k } } }`；词法归一 `/!\s*important/gi`（`! important`、`!IMPORTANT` 同计）；文件 total 与任一 selector 计数都只减不增；新文件按 0 起算 | `important-count-increased:<file> <old>→<new>` |

- **同文件内搬移**：F5 按 selector 分组即可拦（把 `!important` 从 A 规则挪到 B 规则 → B 的 selector 计数上升）。这是「按文件汇总」下的最小粒度，不再做行号基线。
- F4 只拦肉眼可辨的复制；换格式/换序的复制归 RV-2/RV-3 评审，不再指望脚本。
- **已删除**：`manifest.order` 全员顺序判定、1318 条规则逐条打 owner 的语义搬家、F3 旧语义（partials 哈希 + order）。

## 3. 生成链与新鲜度守卫

| 位置 | 行为 |
|---|---|
| `scripts/gen-database-css.cjs` | 解析 `ranges` → 平铺拼接 → 写 `style.css`；`--check` 只读不写，执行 F3② |
| `scripts/lib/css-freshness.mjs` | 单一入口：调 F3②；所有 `test:*` 与 `verify:<id>` 第一行调用 |
| `scripts/build.mjs` | 构建前跑 `style:build` |
| `package.json` | `check` 末尾追加 `style:build:check`；新增 `style:gate` 一次跑 F1–F5 |
| `ci.yml` | 顺序必须是 `style:freshness` → `style:owner` → `style:build` → 测试；把 freshness 放在 `style:build` 之后等于恒真（review-stage3 M6） |

> 失败形态自检：①改分片不重建 → F3② 红；②重建后层叠变了 → 只有 m00 的 F3① 能拦，之后靠 31 路由计算样式快照 + RV-2；③分片里加 `!important` → F5 红；④把规则复制到别家分片 → F4 红（仅明显复制）。

## 4. 迁移步骤（m00 一次性完成）

1. 冻结 `style.css` 到 `baseline/style-frozen.css`，记 sha256。
2. 按连续区间切分（脚本出候选边界，人工确认片数与 owner），写 `ranges`。
3. 生成分片（片首加 slice 注释），拼接后跑 F3① 必须 0 差异；有差异就调边界，**不许调顺序**。
4. 由冻结件生成 F5 初值（按行号把每处 `!important` 归到所属分片，再按 selector 汇总），提交唯一基线文件。
5. 跑 31 路由计算样式快照与 DOM 签名（`verify:m00`）。
6. 接 `css-freshness.mjs` 到 15 个 verify 与 `test:*`；CI 顺序按 §3。
7. 记录 `style.css` 为生成物（生成 banner），之后手改被 F2 拦。

## 5. 与上一版对比（本轮自查）

| 项 | rev4 | rev5 | 变化 |
|---|---|---|---|
| 切分依据 | 语义归属（1318 条规则逐条打 owner） | **位置**（连续区间） | 换向 |
| 顺序保证 | `manifest.order` 人工排列 | 位置 + 逐字节等价 | 不再靠人 |
| 顺序类判据 | 1 条（order 与 manifest 一致） | **0 条** | 全删 |
| 等价性判据 | 无（只证 partials 未变） | 1 条（F3，两处调用） | 新增且唯一 |
| 校验规则条数 | 5（F1–F5） | **5（F1–F5）** | 同 |
| 恒真/可绕口 | F1 漏 `createsCss`、F3 CI 恒真、F5 词法可绕 | 三处已修 | — |
| 分片数量 | 18 个固定名 | 由区间决定，名 = `<owner>-<序号>` | 不再固定 |
| 样式相关脚本 | 4 | **4** | 同 |
