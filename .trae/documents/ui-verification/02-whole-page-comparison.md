# 整页组装态比对方案

> 目标：用**真实打包产物**跑固定场景矩阵，整页截图与设计稿同区域并排对照，解决「组件级测试全绿、真实整页与设计稿明显不一致」。
> 本文只描述方案与前置，不含实现代码，不修改 `src/` 与现有验收脚本。

## 1. 为什么现有链路挡不住

| 现状 | 证据 | 后果 |
| --- | --- | --- |
| 验收夹具只挂单组件 | `scripts/style-gate-ui-acceptance.mjs` L11 `await build({` 用 esbuild 内联 fixture，L22 起只 import `QueryResultGrid` 等单组件 | 没有外壳（页签条、状态栏、右栏 dock、toast）的组装态，无法发现"缺一条右栏""状态栏被压" |
| 夹具数据是成功态常量 | 同文件 L41 固定 80 行结果；L42 起固定 connection / executionRecord / bridge 返回值 | 0 行、报错、超长、禁用、多 toast 全部不在覆盖范围内 |
| 闸门阈值是"上限不超" | `scripts/style-gate-metrics.mjs` L464–476（`controlMaxHeight:28`、`tableRowMaxHeight:28`、`hintMaxHeight:24` 等） | 只防"更大"，不校验"是否在正确位置/是否存在" |
| 设计基线取自实现 | `.trae/documents/ui-redesign-spec-v2.html` 第 884–885 行明确「本节只登记设计值 → 产品实测值」，第 359 行把实测值直接列为刻度 | 规范页 §22 无法作为独立基准，形成循环论证 |
| 没有整页截图产物 | `.trae/documents/ui-landing-evidence/measure/v4/` 下为 `shell-*.png` / `object-*.png` 等**单页/单面板**，不是 1440 整页组装 | 层级重叠、越界裁切、空态缺失都看不出来 |

## 2. 三条运行通道与取舍

| 通道 | 启动方式 | 数据能力 | 能覆盖的区域 | 不能覆盖 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A. 真实打包 + preview | `npm run build` → `npm run preview`（`scripts/preview.mjs` L10–15） | 真实 host API（`ConnectionService` + `ExecutionStore`），临时存储；**必须手工建连接且目标库可达** | 插件内全部区域 + 真实执行链路 + 真实状态栏 | 宿主 appbar/主题/宿主通知；CI 内无可达数据库 | 作为**发布前人工整页基线**，不作为 CI 闸门 |
| B. 宿主真机 | `npm run install:desktop` 后打开 DSH | 真实数据库、真实宿主通知 | 唯一能同时看到宿主顶栏 + 插件 + 两条 toast 的通道 | 不可无人值守；依赖本机环境 | 作为**人工终审通道**，每轮 UI 改动至少一次 |
| C. 场景化整页夹具（需新增） | 独立脚本 + esbuild 内联场景，挂载 `DatabaseWorkspace` | 由场景声明返回 0 行 / 报错 / 超长 / 禁用 | 插件内整页（含状态栏、toast、右栏） | 宿主 appbar 与宿主级通知 | **推荐作为 CI 闸门通道** |

### 2.1 通道 C 的唯一阻塞点（已解除）

`DatabaseWorkspace` 原先在组件内部自行构造 bridge：

- `src/client/workspace/shell/database-workspace.tsx` L8 引入 `connectionBridge`，原 props 只有 `conversationId / visible / preview / onActive / onDialogChange`，没有注入点。
- `preview` 仅切换接口前缀（`src/client/connection-bridge.ts` L9–11），仍然打真实 host API。

已落地的最小注入缝：`DatabaseWorkspace` 新增**可选** `bridge?: WorkspaceBridge`，默认回退到原 `connectionBridge(...)`，仅测试夹具传入。运行时路径、导出语义均未变。

实现：`scripts/ui-whole-page-acceptance.mjs`
- 单一 bundle 挂载真实 `DatabaseWorkspace`，场景切换用 `window.fixture.mount(scene)` 重新挂载；
- 注入 `theme.css + style.css` 源文件文本（绕开滞后的 `style-css.ts` 副本）；
- 输出 `artifacts/ui/whole-page/<scene>/<width>-<theme>.png` 与 `summary.json`。

### 2.2 场景矩阵实测（2026-11-14）

6 场景 × 3 宽度（1440 / 1024 / 575）× 2 主题 = **36 张**，断言 19 pass / 1 fail（LA-02 toast 遮挡命令条）/ 6 skip。LA-13（双页签）按实现断点「分栏宽 < 480」判定，575 时实测分栏 ≥480 故记 skip，不再当作缺陷。

| 场景 | 目录 | 场景断言 | 说明 |
| --- | --- | --- | --- |
| S1 有数据 | `s1-data/` | pass | 20 行 × 8 列；LA-02 唯一失败（1024 档：toast × 命令条 7840px²；数值随视口档位变，须带视口标签） |
| S2 0 行 | `s2-empty/` | pass | 表头保留 + "没有返回行。" + "重新执行" |
| S3 超长文本 | `s3-long/` | pass | 显示截断 81 字符，`title` 携带 2001 字符完整值 |
| S4 报错 | `s4-error/` | pass | 回执卡"1 · 失败" + SQL + 错误文案 + "仅重试此条" |
| S5 执行中 | `s5-running/` | pass | 主按钮切"停止"，结果区 spinner + "执行中…" |
| S6 toast | `s6-toast/` | pass（单条） | 插件为单值 state，同屏第二条需宿主通知 → 通道 B |

宽度 575 用于暴露窄屏抽屉与右栏挤压，截图仅作对照，不参与几何阈值判定。

## 3. 场景矩阵（固定，不随版本变化）

每个场景 × 3 个宽度 × 2 个主题 = **36 张整页截图**；主宽度 1440，窄宽度 1024，真实右栏 575。

| 场景 ID | 场景 | 数据构造要求 | 必须出现的区域（编号见 `01-region-registry.md`） | 可自动化 |
| --- | --- | --- | --- | --- |
| S1 | 有数据（正常） | 8 列 × 20 行，含数字/日期/短文本，1 列超长文本 | 全部主稿区域 | 是（通道 C） |
| S2 | 返回 0 行 | `columns` 非空、`rows: []` | R-M47、R-M37、R-M29 | 是 |
| S3 | 超长文本 | 单值 ≥ 2000 字符 + 单行 200 字符的多列 | R-M31、R-M36、R-M35 | 是 |
| S4 | 查询报错 | 执行返回 `failed` + 错误文案（含堆栈式长文） | R-M48、R-M26、R-M37 | 是 |
| S5 | 控件禁用 | 未连接 + 非只读环境 + 执行中三态各一张 | R-M16、R-M17、R-M18、R-M21 | 是 |
| S6 | 多条 toast | 1 条工作区 toast + 1 条宿主通知同时在屏 | R-M46 + 宿主层 | 通道 A/B 人工；通道 C 只能注入单条（`database-workspace.tsx` L76 为单值 state） |

补充约束：

- S6 在当前实现里**无法由插件自身产生两条**：`toast` 是单个 state（`database-workspace.tsx` L139 `const [toast, setToast] = useState<WorkspaceToast>()`），后一条覆盖前一条。两条同屏只能来自"宿主通知 + 工作区 toast"，因此该场景必须在通道 B 取证，不能伪造。
- 所有场景截图前必须固定：主题（`light` / `dark`）、字体就绪（`document.fonts.ready`）、减少动画（`prefers-reduced-motion: reduce`）、两帧尺寸稳定（连续两次 `rAF` 后 `getBoundingClientRect` 一致）。
- 场景数据只允许来自场景声明，不允许从当前实现截图反推。

## 4. 产物结构与命名

```
artifacts/ui/whole-page/
  <version-hash>/
    s1-data/1440-light.png
    s1-data/1440-dark.png
    s2-empty/1440-light.png
    ...
    compare/s1-data/1440-light.png     # 左=设计稿裁切，右=实现截图，等高拼接
    compare/s1-data/1440-light.json    # 区域矩形 + 断言结果
    summary.json                        # 场景×宽度×主题的通过情况
```

`compare/*.json` 每条记录固定四元组：

```json
{
  "region": "R-M37",
  "expected": { "x": 231, "y": 834, "w": 924, "h": 24 },
  "actual":   { "x": 232, "y": 835, "w": 920, "h": 24 },
  "verdict":  "pass|fail|unbacked"
}
```

- `unbacked` 专用于设计稿未定义的区域（R-M46–R-M49 等），只记录、不判失败。
- 设计稿裁切区域由 `regions.json` 里同一区域的 `design.rect` 直接得到，禁止手工框选，避免基准漂移。

## 5. 前置条件

| 前置 | 说明 | 现状 |
| --- | --- | --- |
| 打包 | `npm run build`（`package.json` L96） | 已具备 |
| 预览服务 | `npm run preview`（L101）→ `http://127.0.0.1:<port>/` | 已具备，但需要可达数据库才能出数据 |
| 浏览器 | `playwright` + `chromium`，统一走 `scripts/lib/browser.mjs` L5–12（支持 `DSH_TEST_BROWSER`） | 已具备 |
| 场景夹具 | 通道 C 所需的整页挂载入口 | **缺失**，需新增（见 2.1） |
| 稳定性 | 关闭无限动画、等待字体与尺寸稳定 | 已有可复用经验（样式闸门的等待策略） |

## 6. 落地步骤

1. 冻结被测版本：`git rev-parse HEAD` + `lib/client.js` 的 MD5，写入 `summary.json`，避免并行改动污染结果。
2. 通道选择：CI 用通道 C；发布前人工跑通道 A；每轮视觉改动跑一次通道 B 终审。
3. 逐场景驱动：每个场景先进入固定入口（SQL 页签 / 对象页签 / Kafka 概览），再断言场景前置条件（例如 S2 必须先把页脚读到「0 行」）。
4. 整页截图：只截 `.db-workbench`（或宿主内容区）容器，不含浏览器 chrome；输出到第 4 节目录。
5. 区域测量：对 `regions.json` 中每个 `selector` 取 `getBoundingClientRect`，与 `design.rect` 比对容差（位置 ±2px、尺寸 ±1px、字号 0px）。
6. 生成并排图与 `summary.json`；失败项必须带上区域编号，而不是"截图看起来不对"。

## 7. 明确无法自动化的部分

| 项 | 原因 | 替代方式 |
| --- | --- | --- |
| 宿主应用顶栏（R-M01/M02/M05） | 不在本插件 DOM 内，由 DSH 宿主渲染 | 通道 B 人工整页基线，只记录不设闸门 |
| 宿主级通知与工作区 toast 叠加（S6） | 插件只有单条 toast state（L74），第二条来自宿主 | 通道 B 人工取证；若必须自动化，需宿主提供通知注入接口 |
| 真实数据库的 0 行/报错语义 | preview 需要可达数据库；不同方言错误文案不同 | 通道 C 用场景声明覆盖结构与布局；文案正确性由各自的执行验收覆盖 |
| 字体渲染差异 | 系统字体/缩放导致像素差 | 只做区域矩形与结构断言，不做全图像素阈值 |
| 悬停/焦点态 | 需要交互序列，截图不稳定 | 以 DOM 断言（`:hover` 后的计算样式）替代截图 |
| 真实 toast 消失时序（5s） | `database-workspace.tsx` 第 94 行定时器 | 截图前固定在同一时序点，或直接断言存在性 |

## 8. 与现有验收的关系

- 不替换 `test:style-gate` / `test:ui` / `v4-verify`：它们继续作为**组件级与刻度级**闸门。
- 新增的整页链路只回答三个问题：**区域在不在、位置对不对、状态有没有**。
- 任何一条整页失败都必须能落到 `01-region-registry.md` 的编号；落不到编号的失败先补登记，再修复。
