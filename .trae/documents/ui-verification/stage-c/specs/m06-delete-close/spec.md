# m06「删除结果」与「末位关闭置灰」裁定落地 · 规格

> 状态：待批准。批准后才允许改产品与验收脚本。
> 依据：Leader 2026-11-15 两条裁决（A 保留删除结果并定为「删当前结果集 + 二次确认」；B 按设计 L1745 改「最后一枚结果页签关闭位置灰」）。
> 范围：仅 m06。产品改动仅 `sql-workspace-tab.tsx` / `query-result-frame.tsx`；不改 `src/client/styles/**`、`src/client/style.css`、其他模块脚本。

## 1. 已核实的事实（出处）

| 事实 | 出处 |
|---|---|
| 设计结果头动作组无「删除结果」 | `main-v2` L873-880：单元格编辑器 / 收起结果 / 复制 / 导出 CSV / 导出 JSON / 更多结果操作；`spec-v2` L509 同口径 |
| 每个结果页签自带 `.rtab-close` | `main-v2` L863-870（`span.rtab-label` + `button.rtab-close`，aria-label「关闭结果页签 N」）、L1729-1731、CSS L230-235（16×16、字形 9、三级显隐） |
| 结果区不可全部关闭 | `main-v2` L1745：「剩一个时 × 置灰（只清结果，不关任务页签）」；显隐口径 L1732/1744 |
| I-04 为自写 spec，且自相矛盾 | `m06-结果头与结果页脚.md` §3.1 L301：「清空本批 steps → 结果页签 −1」（清空整批应归零） |
| A25 原 designRef 无设计出处 | 脚本 A25 `designRef` 原文「设计未定义删除入口（我方新增）；文档 §8.1 A25」 |
| 全局偏差最大号 | `.trae/documents/ui-verification/deviations.md` 当前最大 **D46** → 本条取 **D47** |

## 2. 产品改动（两处，均为裁定 B 放行）

### 2.1 `src/client/workspace/parts/layout/query-result-frame.tsx`

新增 prop：

```tsx
/** 是否允许关闭结果页签：设计 main-v2#L1745 规定只剩一个结果集时关闭位置灰（不可关尽）。 */
canCloseResultTab?: boolean
```

默认值 `true`，解构处 `canCloseResultTab = true`。

`closeTab` 改为：

```tsx
const closeTab = (label: string, close?: () => void) => {
  const handler = close ?? onDelete
  if (!handler) return null
  // 设计 main-v2#L1745：结果区不可全部关闭，剩最后一个结果页签时关闭位置灰、点击不生效。
  // 置灰/禁用光标复用设计 L206 的 disabled 配方（产品全局规则 style.css:998）。
  const disabled = !canCloseResultTab
  return (
    <button type="button" className="rtab-close" aria-label={`关闭${label}`} title={`关闭${label}`}
      disabled={disabled}
      onClick={(event) => { event.stopPropagation(); handler() }}>
      <X size={9} strokeWidth={1.7} aria-hidden="true" />
    </button>
  )
}
```

- 置灰态仍渲染按钮（保留 A35 的 opacity 读数与 1:1 label/close 结构）。
- 用原生 `disabled`，不写内联样式、不改 CSS：`style.css:1203` 的 `.db-workbench button:disabled` 已给 `opacity:.45;cursor:not-allowed`（设计 `main-v2` L206 的同一配方）。
- 原生 `disabled` 天然吞掉 click，不触发外层页签切换。

### 2.2 `src/client/sql-workspace-tab.tsx`

结果头接线补一行：

```tsx
canCloseResultTab={steps.length > 1}
```

`showResult` 逻辑保留，注释改为：

```tsx
/** 设计 main-v2#L1745 规定不可关尽，正常路径不可达；删除结果可清空唯一结果集，故展示层仍保留兜底。 */
```

`removeResult` / `deleteResult` / `onResultTabClose` 逻辑不动（A31(a)：关闭只移除该结果集、无确认；A25：删除结果仍二次确认）。

## 3. 验收脚本改动 `scripts/verify-modules/m06-result-head.mjs`

### 3.1 量具扩展（只加读数，不放宽）

`measure()` 的 `close` 读数补两项：

```js
disabled: close.disabled === true,
cursor: closeStyle.cursor,
```

### 3.2 A31 判据拆三段（删除「关尽 → 切消息」）

(a) 关单个结果页签：结果页签数 −1；全程无 `[role=dialog]`；消息/摘要页签原样；剩余结果集仍渲染。
(b) 只剩一枚结果页签：其原生 `disabled=true`、`cursor=not-allowed`；点击后结果页签数不变、无确认框。
(c) 点末位 × 后工作区顶层任务页签数不变（设计 L1745「只清结果，不关任务页签」；A25 的删除路径同样断言）。

保留原判据：消息/摘要页签无关闭位；每个结果页签 `labelCount===1 && closeCount===1`；关闭位 `aria-label` 非空。

### 3.3 A31 变异取证

```js
mutate: {
  file: 'src/client/sql-workspace-tab.tsx',
  find: 'canCloseResultTab={steps.length > 1}',
  replace: 'canCloseResultTab={true}',
  description: '末位关闭位不再置灰：aria-disabled 恒 false，点 × 会移除最后一枚',
}
```

预期：改坏后 A31 必红；`--mutate` 逐字节还原并校验 sha 后复绿。

### 3.4 A25 designRef 改写

```js
designRef: '有意偏离 D47（设计 main-v2#L873-880 结果头动作组无删除入口，我方新增、危险操作置末位）+ 实现不变式：删除当前结果集后页签 −1、切消息并回执可见',
```

A25 断言本身不动。

## 4. 文档改动

1. `m06-结果头与结果页脚.md` §3.1 I-04：原文保留，标 `voided`，写明「设计 L873-880 无删除入口；『清空本批 → 页签 −1』自相矛盾；现行语义见 D47 + A25」。
2. 同文档 §8.1：A25 依据改挂 D47 + 实现不变式；A31 判据改两段（末位置灰）。
3. `deviations.md` 追加 **D47**（取号时最大 D46），内容：设计外新增「删除结果」，保留、语义=删当前结果集 + 二次确认、危险操作末位；A25 出处改挂本条。

## 5. 验证矩阵

| 步骤 | 命令 | 预期 |
|---|---|---|
| 类型 | `npm run typecheck` | exit 0 |
| A31 单跑 | `$env:VERIFY_ONLY='M06-A31'; node scripts/verify-modules/m06-result-head.mjs` | 6 档 PASS |
| A25 单跑 | `$env:VERIFY_ONLY='M06-A25'` 同上 | 6 档 PASS |
| A24 回归 | `$env:VERIFY_ONLY='M06-A24'` 同上 | 6 档 PASS |
| 变异 | `node scripts/verify-modules/_runner.mjs --mutate m06 M06-A31` | 红 → 还原 sha 一致 → 绿 |
| 全量 26 | 由 Leader 发号后跑 | 单独报告，不与变异并行 |

## 6. A23/A27/A28 只读诊断结论（另报，不在本次改动内）

- 复现：全量跑 `failed=3`（A23/A27/A28，两次独立全量同三红）；`VERIFY_ONLY` 单跑三条全绿。
- 读数指向「后到的写入覆盖刚完成的交互」：A23 点「消息」后 `消息选中=false / 结果选中=true`；A27 `←` 后仍停在结果2；A28 Enter 后 `消息选中=false`。
- 唯一后到写入方：夹具 `acceptance-shared.mjs` 的 `autoRun.activateResult` 轮询器——`运行` 后每 100ms 找「结果2」并 `.click()`，首次命中即清定时器；它最多可落在运行完成后的 100ms（全量高负载下更晚），`waitRunSettled` 只等 chip，等不到它结束。产品在 run 完成后无第二次 `setPane`/`setActiveStep`。
- 结论：**量具时序问题，不是产品缺陷**；污染源不是某条前序断言，而是每次 reload 都会重新武装的夹具激活器。
- 建议修复（需另批）：夹具在 `activateResult` 点击完成后置一个 settled 标记（如 `window.__fixtureAutoRun='done'`），A23/A27/A28 开跑前等待该标记；或让 `reset()` 等到激活完成再返回。属 `scripts/lib/acceptance-shared.mjs` 改动，需 Leader 发号。

## 7. 风险与边界

- 产品范围仅两个 TSX 文件；无 CSS/样式改动。
- 不改 A24/A25 断言；不放宽 A31 的「点击无效」为「允许变化」。
- A31 的「关尽」删除后，`showResult` 仍保留为删除结果路径的兜底。
- 全量 26 条与变异串行，等 Leader 发号。
