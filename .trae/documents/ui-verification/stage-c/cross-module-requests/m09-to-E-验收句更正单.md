# m09 → E 验收句更正单

- 提交对象：`stage-c/E-每模块验收句.md` 维护者
- 来源：Leader 2026-11-15 裁决 + `npm run verify:m09` 实测（`verify-report/m09.json`，21/21 PASS）
- 原则：**本单不改 E 原文**，由 E 维护者合并；m09 侧脚本 `scripts/verify-modules/m09-frame.mjs` 已按裁决落地

## 1. 已核对一致（无需改动，供复核）

| 项 | E §10 现值 | 与裁决/实现 |
|---|---|---|
| 断言规模 | 21 条（V7 / C3 / F8 / I3） | 一致（V1–V7 7 + C1–C3 3 + F1–F8 8 + I1–I3 3） |
| V6 右栏 | 「右栏常驻面板 264（320 无设计出处，已作废）」 | 一致（main-v2 L310 `.rail{width:264px;flex:none` = 264；`m09-frame.mjs` 已改 `DOCK.panel=264`，该常量为**脚本实现值、无设计原文**；原记行号实为「维护模式」注释，已作废） |
| V6 左栏 | 「>1024 = 240 / 640–1024 = 206 / <640 = 280」 | 一致（2026-11-15 V6 三档均通过） |
| V7 / D33 | 「窄稿 L239-240 原文即 12/10，D33 依据失效已关闭」 | 一致（narrow-v2 L239-244） |
| V1 | 脏点 5「未覆盖」，不设 NQ 出口 | 一致（V1 只判 26/26/20） |
| F2 | 只判 absence「无脏点页签关闭不拦截」 | 一致（脏点确认分支仍未覆盖） |
| F8 | 有结果不得显示「未连接」（P0） | 一致（已加入脚本；夹具为绿，真机未复现） |

## 2. 需更正（3 处）

| 序号 | 位置 | 现值 | 更正为 | 依据 |
|---|---|---|---|---|
| E-C1 | §10 导语 L293「真机：状态行 28」；V7 行 L305「状态行高 21（真机 28）」 | 把 28 表述为真机现值 | 「修复前真机 28；**现值 21**（2026-11-15 `verify:m09` V7 实测 21）」 | `verify-report/m09.json` V7 `height:21`；m09 文档 P110 |
| E-C2 | §10 F5 行 L311 | 「状态行文案与结果一致（有结果时不得显示『未连接』）」 | F5 只保留「可见状态行明细含『N 行』+『ms』、连接名非空、env 以 `/` 开头」；**「有结果不得显示未连接」已独立为 F8**，避免一条断言两个判据 | 脚本 F5 与 F8 的实际判据（`m09-frame.mjs`） |
| E-C3 | §10 F5 行 L311 设计值列「L322 语义」 | main-v2 行号已漂移（L355 不再指向 `.statusbar`） | 「main-v2 L351-356（`.statusbar` CSS）/ L1017-1024（标记）」 | `ui-redesign-main-v2.html` 当前行号 |

## 3. 附注

- `modules.json` 路径已收口：m01 卡 `files` 为 `connection-search.tsx`（L614），`notes` L1557 记录「m09 的 connection-search.ts → .tsx」；本单不要求再改。
- P0 现状：F8 在夹具为**绿**（`已连接` + `dotLive:true`），说明夹具不复现真机 F5；根因假设与复现步骤见 m09 文档 R-09-02，**根因定位前不得放宽/删除 F8**。
- 证据文件：`verify-report/m09.json`（有效跑：assertions 21 / pass 21 / failed 0 / notQuantifiable 0，`staleCss=false`）。03:12 并发会话修改 `src/client/styles/m09-16.css` 后 `style.css` 待重建，其后以 `VERIFY_ALLOW_STALE_CSS=1` 复跑仍 21/21（`staleCss=true`，不作验收结论）。
