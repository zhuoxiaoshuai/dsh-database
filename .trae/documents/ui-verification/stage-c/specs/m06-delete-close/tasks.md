# 任务清单 · m06 删除结果与末位关闭

> 前置：spec.md 获批。产品改动仅 `sql-workspace-tab.tsx` / `query-result-frame.tsx`；全量与变异不并行。

## T1 产品：末位关闭置灰
- [ ] 1.1 `query-result-frame.tsx`：新增 `canCloseResultTab?: boolean`（默认 true）；`closeTab` 加 `aria-disabled`、`cursor:not-allowed`（内联）、点击守卫。
- [ ] 1.2 `sql-workspace-tab.tsx`：接线 `canCloseResultTab={steps.length > 1}`；`showResult` 注释改为「设计不可达 + 删除结果兜底」。
- [ ] 1.3 `npm run typecheck` 通过。

## T2 验收：A31 拆两段 + 量具读数
- [ ] 2.1 `measure()` 的 `close` 增 `ariaDisabled` / `cursor`。
- [ ] 2.2 重写 `closeResultTabs`：(a) 关单个 −1、无确认、消息/摘要原样；(b) 剩一枚时 aria-disabled=true、cursor=not-allowed、点击后数量不变。
- [ ] 2.3 删除「关尽 → 切消息」判据；保留 1:1 label/close、无确认、aria-label 非空。
- [ ] 2.4 A31 的 `expected` / `designRef` 更新；`mutate` 改为 `canCloseResultTab={steps.length > 1}` → `{true}`。

## T3 验收：A25 出处改挂
- [ ] 3.1 A25 `designRef` 改为「有意偏离 D47 + 实现不变式：删当前结果集后页签 −1、切消息并回执可见」；断言不动。

## T4 文档
- [ ] 4.1 `m06-结果头与结果页脚.md` §3.1 I-04 标 `voided`（原文保留 + 矛盾说明）。
- [ ] 4.2 同文档 §8.1 A25/A31 依据同步。
- [ ] 4.3 `deviations.md` 追加 D47（取号时最大 D46）。

## T5 验证
- [ ] 5.1 `VERIFY_ONLY=M06-A31` 单跑全绿。
- [ ] 5.2 `VERIFY_ONLY=M06-A25` / `M06-A24` 回归全绿。
- [ ] 5.3 `--mutate m06 M06-A31`：红 → 逐字节还原 → sha 一致 → 绿；写入 `verify-report/mutations.json`。
- [ ] 5.4 全量 26 条等 Leader 发号后串行执行，单独报告 pass/fail/NQ 与 A24/A31 读数。

## T6 汇报
- [ ] 6.1 报 D47、I-04 `voided`、A31 两段判据、产品改动范围（仅两个 TSX）。
- [ ] 6.2 另报 A23/A27/A28 诊断结论：量具时序问题 + 夹具激活器修复建议（未改，待发号）。
