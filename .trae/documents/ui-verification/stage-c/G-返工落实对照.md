# G. 回审落实对照（rev5 · 对着 review-stage2 的 K1–K6）

> 只列「上一轮被推翻的点 → 这一轮怎么改 → 现在判据是什么」。不再展开机制说明，机制在 A/B/E。
> rev5 另按 `review-stage3.md` 改了四处：CSS 按位置切（B §1）、F1/F5/新鲜度三处修正（B §2–§3）、S4 换 `ResourceActions` 为准（A §2.1 判据 7）、`railRun` 死代码记 `deviations.md` D18。

## 1. 六条阻塞项

| # | review-stage2 的结论 | rev4 改法 | 现在的判据（可复验） |
|---|---|---|---|
| K1 | S2 锚点 `const toolbarExtra =` 源码不存在；S4 对应三套并行实现 | S2 改为真实 `toolbarExtra={<`（`sql-workspace-tab.tsx:793`），搬迁只认 `<SqlToolbarSchemaTable`（L676）与 `<SqlToolbarTemplatePicker`（L685）；S4 写成 m00 硬任务：以 `ResourceActions items`(L184-192) 为唯一来源，删 `iconToolbar` 字面量(L169-181)，图标行由同一描述符内联渲染 | A §2 表；m00 判据 7：7 个动作 id `{label,disabled,visible}` 在两种呈现逐项一致，`disabledReason`/`busy` 不得退化；`railRun` 是死代码（D18），不做 rail 断言；S2 的 `Pin` 按钮（L670-675）不搬；S1 的 hook 随段迁入、`keepFoot`/`footClassName`（L695/696）归 S3 |
| K2 | 162 条跨域规则不可复现，「冻结」只是承诺 | **删除冻结机制**；共用规则抽进 m14 的 base 分片，`manifest.sharedRules` 登记一行理由 | F4：同一选择器+声明不得出现在两个分片（base 片同样参与比较） |
| K3 | 43 处 `!important` 实为 82 次声明，且跨 5 个 chunk | 行级基线作废；唯一基线 `{file: {total, bySelector}}`，词法归一 `/!\s*important/gi`，只减不增 | F5：文件 total 或任一 selector 计数变大即 `important-count-increased`；同文件内搬移也拦得住 |
| K4 | E 仍是 BLOCKED，且与 modules.json 数值冲突（7px vs 8px、117/82 vs 140/112） | E 按 decisions 重写：picker **117/82**、导轨 **1px**、拐角 **8px**、横臂 **7px**（=14/2）、步长 **14**；BLOCKED 全部清零 | 全文 `BLOCKED` 0 处（除本对照与 A/B 的「已删除」说明） |
| K5 | `style:build:check` 排在 `style:build` 之后 → 恒等，规则自毁 | `--check` 改为比对「当前分片按 `ranges` 拼接结果 vs 仓库已提交 `style.css`」；CI 顺序 `style:freshness → style:owner → style:build → test:style-gate` | F3②：`stale-style-css`；顺序反了就是恒真 |
| K6 | `test:*` / `verify:<id>` 无 pre-hook，本地仍读旧 `style.css` | 新增 `scripts/lib/css-freshness.mjs`，所有 `test:*` 与 `verify:<id>` 入口第一行调用，跑 F3② | 入口统一拦截；替代 `pretest` 单点 |

## 2. 降级后的规模（本轮自查）

| 项 | 上一版 | 本版 | 变化 |
|---|---|---|---|
| 校验规则 | 11（R1–R8 + R9–R11） | **5**（F1–F5） | −6；rev5 仍是 5 条（F3 内部两处调用） |
| 选择器级分析 | 首段/指纹/特异性/同名/162 冻结 | 无 | 全删 |
| 顺序类判据 | 1 条（manifest.order 一致） | **0 条**（只剩 F3 等价性） | 全删 |
| 样式相关脚本 | 5（gen / style-ownership / style-snapshot / _ownership / _runner） | **4**（gen / style-ownership / css-freshness / _runner） | −1（删 2 增 1） |
| 断言总数 | 248 | **249** | +1（m00 的 S4 归一） |

## 3. 制度三项（上一轮要求，保留）

| 项 | 落点 |
|---|---|
| DoD：实现 → verify → 独立评审 → 完成，评审者 ≠ 实现者，六项固定 | `DoD-模块完成定义.md`；`modules.json.definitionOfDone` |
| 公共件登记表 + 同类实现体检表（10 类重复，含归属与统一方向） | `shared-components.md`；`modules.json.moduleReuse` |
| 止损 SL-1–SL-4 | `DoD-模块完成定义.md` §3；`modules.json.stopLoss` |

## 4. 残留风险（不掩盖）

1. **区间边界的 owner 仍需人工认领一次**：脚本保证「逐字节等价 + 区间连续无重叠」，但「这段区间归哪个模块」要 owner 确认；认领错的代价是该模块改不到自己的规则，由计算样式快照兜底。
2. **`m00` 的 S4 归一是行为改动**：删 `iconToolbar` 字面量后，图标行改由 `ResourceActions` 内联呈现；只能靠「7 动作两呈现一致 + `disabledReason`/`busy` 不退化」断言 + 计算样式快照证明等价，无法证明「未来不改坏」。
3. **未登记区域（R-B11–R-B19 等）改为复用全局刻度**：这是把「没有设计值」转成「按已有刻度判」，不是补了设计。
4. **本轮全部断言没有一条做过变异验证**（未实现、无法运行）；E §16 明确记为「尚无反向验证」。
