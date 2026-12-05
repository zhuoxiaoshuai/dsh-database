# UI 验收体系（以设计稿为基准）

> 文档阶段未修改 `src/`、未修改任何现有验收脚本、未提交 git。
> 后续经拍板仅新增一处纯测试接缝：`database-workspace.tsx` 的**可选** `bridge` 入参（不传时行为与原来完全一致），用于整页夹具注入固定数据；其余运行时路径、导出语义均未改。
> 建立目的：解决「组件级测试全绿，但真实整页与设计稿明显不一致」。

## 1. 文档索引

| 文件 | 内容 | 核心产出 |
| --- | --- | --- |
| [01-region-registry.md](./01-region-registry.md) | 区域清单与逐项现状 | **78 个区域编号**（主稿 49 / 窄稿 14 / 状态板 10 / 本轮补充 5），每条含设计取值、证据行号、实现状态、判定方式 |
| [02-whole-page-comparison.md](./02-whole-page-comparison.md) | 整页组装态比对方案 | 3 条运行通道、6 场景 × 3 宽度 × 2 主题 = 36 张整页截图规范、产物结构与无法自动化清单 |
| [03-state-matrix.md](./03-state-matrix.md) | 空态与异常态矩阵 | **23 条用例**（ST-01–ST-23），覆盖结果/字段/树/元数据/Kafka/Redis/Nacos/状态栏/toast |
| [04-layer-assertions.md](./04-layer-assertions.md) | 层叠断言清单 | **16 个层 + 16 条不相交约束**（LA-01–LA-16）+ 机器判定方法与反向验证要求 |
| [05-baseline-source-rules.md](./05-baseline-source-rules.md) | 基准来源规则 | 取值四元组、D/N/I 优先级、冲突裁决、`unbacked` 处理、四阶段审核 |
| [06-interaction-acceptance.md](./06-interaction-acceptance.md) | 交互验收层（行为断言） | **20 条 IA 用例**（IA-01–IA-20），真实按键/输入/拖拽；BHV-01–BHV-04 + **BHV-05a/05b**（Esc 清空并关闭 / 清除只清空） |
| [07-completeness-and-regression.md](./07-completeness-and-regression.md) | 清单完备性与回归捕捉 | 设计↔实现双向差集方法、首轮差集数据、区域-断言绑定、CSS 影响面与第五闸门；§7 三通道与必走通道 B 清单 |
| [08-region-matrix.md](./08-region-matrix.md) | **按区独立验收矩阵（现行口径）** | 13 区（GA-01–GA-13）× 4 维 = **52 格实测**：pass 33 / 暂缓 8 / fail 1 / 部分通过 2 / n/a 8；GA-12 交互红（LA-02 多目标，真机 195 查找条 7535px²）；GA-06 / GA-08 暂缓收口（真机反馈与四维 PASS 冲突）；§5 为真机 195 逐格实测；78 条区域与 20 条 IA 全量映射；单区命令与退出码；每次测量附 `styleCssMd5` |
| [regions.json](./regions.json) | 机器可读区域注册表 | 供后续断言脚本按编号取值，含设计实测矩形 |
| [evidence/design-measure.json](./evidence/design-measure.json) | 设计稿实测原始数据 | 1440 / 1024 两版设计稿的 `getBoundingClientRect` + `getComputedStyle` |
| [evidence/interactive-diff.json](./evidence/interactive-diff.json) | 设计↔实现可交互元素差集 | 1440：54/39/22；1024：42/39/18（设计项/实现项/已匹配） |

## 2. 为什么之前的验收会假绿

| 根因 | 证据 |
| --- | --- |
| 基准取自实现 | 规范页 §22 明确「只登记设计值 → 产品实测值」（`ui-redesign-spec-v2.html` L884–885），验收再引用该表 |
| 只测组件，不测组装 | 验收夹具只挂单组件（`scripts/style-gate-ui-acceptance.mjs` L11–22），没有外壳/状态栏/右栏/toast |
| 只防"更大"，不防"没有" | 闸门是上限断言（`scripts/style-gate-metrics.mjs` L363 起） |
| 没有整页截图 | `ui-landing-evidence/measure/v4/` 是单页/单面板截图，不是 1440 组装态 |

## 3. 本次登记的核心缺口

**明确缺失（6 项，不含宿主域与设计稿未定义项）**

1. R-M27 结果状态 chip（成功/失败）
2. R-M33 单元格状态徽章（值只有纯文本）
3. R-M44 右栏索引 chips
4. R-B08 结果页签右键菜单
5. R-B10 摘要页签
6. R-B02 不可编辑原因（未证实，需首轮实测）

**非本插件交付范围（宿主域，3 项）**：R-M01 应用顶栏、R-M02 品牌区、R-M05 顶栏主题与头像。插件不渲染这些区域，**不计欠账**，宿主验收单列。

**位置/形态不同（11 项）**：连接芯片、目标库、收起左右栏、搜索提示、结果动作组、网格查找条、字段详情、右栏默认态、窄稿两处、AI 记录。

**设计稿未定义的 4 项**：toast、0 行空态、报错态、加载态。已单列 01 §8「待我们定标准的空白区」并给出建议准则，**不拿设计稿审判实现**。

**本轮补充区域（5 项 / 6 行，R-M51 拆出 R-M51a）**：R-M50 网格内部横/竖线、R-M51 结果网格列宽手柄（缺失）、R-M51a 对象网格手柄（存在）、R-M52 成功 chip、R-M53 0 行空态（实测存在）、R-M54 右侧 40 轨（1024 真机越界）。

## 4. 与既有验收的关系

- 现有 `test:style-gate` / `test:ui` / `v4-verify` 保留，继续做组件级与刻度级闸门。
- 新增整页链路只回答四个问题：**区域在不在、位置对不对、行为对不对、状态有没有**。
- 所有失败必须落到 `01-region-registry.md` 的编号；行为失败落到 `06-interaction-acceptance.md` 的 IA 编号。
- 接缝已落地：`DatabaseWorkspace` 新增可选 `bridge` 入参（`src/client/workspace/shell/database-workspace.tsx`），不传时走原 `connectionBridge`，运行时行为零变化。
- 第一阶段自动化通道已跑通：`scripts/ui-whole-page-acceptance.mjs`，产物在 `artifacts/ui/whole-page/s1-data/`。

## 5. 落地状态

1. ✅ 整页夹具入口（通道 C）已落地，S1「有数据」已跑通 1440/1024 × light/dark。
2. ✅ 层叠断言 LA-01–LA-16 已接入。**LA-02 已扩为 6 目标多面积判据**（命令条 / 结果页脚 / 状态栏 / 结果网格可视区 / 编辑器可视区 / 查找条，各 `≤1px²`，带视口标签）：旧「toast × 命令条 = 0px²」只是挪位置换绿灯；真机 195 实测 toast × 查找条 **7535px²**，LA-02 现判红并记「原单目标判据遗漏」。
3. ✅ S2–S6 已补齐：6 场景 × 3 宽度（1440/1024/575）× 2 主题 = **36 张截图**（`artifacts/ui/whole-page/<scene>/`）。场景断言 S2–S6 全 pass；多 toast 仅单条（插件单值 state），第二条需宿主通知，留通道 B。
4. ✅ `regions.json` 四字段（geometry / behavior / selectors / changeSignals）已补齐，捕获器 `npm run test:ui-gate` 已按区执行存在性 + 几何 + 行为三态。历史冻结快照（`471dfbe9…`）为 auto=19 + LA-02，**pass 20 / fail 0**；R-M10 改判内容列 `clientWidth=210`、R-M54 只认 `:visible` 可见轨（宽 39、right=1024 Δ=0），两处均做过「人为违规 → 判红 → 还原」反向验证。
   **2026-11-14 起 auto 区增至 23**：新增 R-M55（gutter 4px 线 + 无按钮）、R-M56（握把 `#i-chev` 12px rotate90/stroke1.7）、R-M57（Esc 清除 = 9.5px 纯文本贴右）、R-M58（不可维护态 aria-disabled + title + 点击原因），前三者为真机确证的设计差异，**冻结包复跑预期必红**；复跑要等实施侧新包，不在其改 CSS 过程中反复跑。
5. ✅ 双向差集方法论与首轮数据已产出（07 + `evidence/interactive-diff.json`）；差集待收敛为闸门。
6. 每次新增取值按 05 的四元组登记，禁止再从 §22 取基准。
7. ✅ **按区独立验收已落地**：`npm run test:region`（全量）/ `npm run test:region -- --region GA-07`（单区），产物 `artifacts/ui/region-matrix/`；结论只看 52 格矩阵（`08-region-matrix.md`），不再输出整体通过率。历史冻结快照 `471dfbe9…` 为 pass 42 / fail 0 / n/a 10；**当前口径已改为 pass 33 / 暂缓 8 / fail 1 / 部分通过 2 / n/a 8**（见 08 §2）。
8. ✅ 第五闸门 UI-G1–G4：`npm run test:ui-gate`（`scripts/ui-region-gate.mjs`），按 `regions.json` 的四字段（geometry / behavior / selectors / changeSignals）逐区判定。
9. ✅ **量具统一**：toast 文案与相交面积只定义一次（`scripts/lib/acceptance-shared.mjs`：`ACTIVATE_FAILURE_TEXT` + `overlapArea`），按区脚本、整页脚本、第五闸门、GA-12 夹具共用；每次矩阵写 `styleCssMd5`，数值必须带 MD5 与视口标签引用。
10. ✅ **历史终版矩阵（冻结快照 `471DFBE9…`）**：`test:region` 13 区 `fail=[]` / 退出码 0，`test:ui-gate` pass 20 / fail 0 / 退出码 0；`regions/GA-12.json` 同快照重生成。**该快照不代表本轮收口**，见下一条。
11. ✅ **本轮量具纠正（2026-11-14，等实施侧新包后统一复跑）**：
    - LA-02 扩为 6 目标多面积判据；真机 195 查找条 7535px² → GA-12 交互判红；
    - GA-06 / GA-08 改记「暂缓收口」，真机四块反馈见 08 §2.4；`childWhitelist` / `gap` 白名单式结构断言机制就绪，等取证填数；
    - 两处假绿修复：`findEscape` OR → B13a/B13b 纯谓词 AND；GA-08-I05 补可见性；GA-08-I06 与设计冲突已删除；
    - 命中计数交叉校验 `countMatch`（分母 = `.is-cell-match` 数）；不可维护态 R-M58（只加 `aria-disabled`）；
    - 反向验证：`artifacts/ui/ui-gate/reverse-b13.mjs` → `REVERSE-OK`（9/9）。
