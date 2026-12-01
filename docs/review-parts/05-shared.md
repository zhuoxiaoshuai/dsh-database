# 05 · shared 层与跨层冗余评审

> 范围：src/shared/*（约66文件，含 .ts/.mjs 同名对）+ 跨 host/client 的重复排查。只读评审。
> 总体判断：shared 多数为纯逻辑/类型，平台中立做得较好（Uint8Array/TextEncoder/globalThis.crypto，Node 与浏览器两端通用）。主要问题集中在 **.mjs/.ts 双份约定不一致** 与 **少量校验/逻辑跨层重复**。

## 功能实现问题

- [🟡] 连接指纹完整性依赖各方言自报后缀，基类易漏字段 — 证据: src/shared/connection-input.ts:45-69 `connectionFingerprint` → 仅把 dialect/host/port/username/database + `connectionFingerprintSuffix(input)` 拼成指纹；与 02-drivers 报告一致（Nacos 指纹忽略 protocol/contextPath 等），若某方言的 suffix 漏字段，则两条不同连接被判“同登录/重复导入”，静默复用错误凭据。属 shared 与驱动间的契约缝隙。
- [🟡] `validateConnection` 字段长度超限统一报同一文案、且密码长度超限走“置空”而非报错 — 证据: src/shared/connection-input.ts:8,20 → `str()` 对所有超长字段抛“连接字段格式或长度不正确。”，用户无法定位是哪个字段；password >4096 直接当空串（见 01-host 同步条目）。
- [🟢] `reusableLogin` 用 `JSON.stringify(kafkaTarget(...))` 比较键序 — 证据: src/shared/connection-login.ts:6 → 若 `kafkaTarget` 输出对象键顺序变化，相同配置会被判需重登（与 01-host 互引）。建议规范化后比较。
- [🟢] sha256 纯 JS 兜底实现需自检 — 证据: src/shared/sha256.ts:38-77 → WebCrypto 不可用（内网 http://IP）时回退手写 SHA-256；实现看起来标准（填充/位长/轮函数正确），但自带 crypto 无测试向量易出错；建议补一组已知向量单测（注释称“两处产出同样十六进制”，应固化验证）。

## 架构设计问题

- [🔴] `.mjs` 实现 + `.ts` 类型化 re-export 的“桥接对”约定只覆盖 4/约12 个跨端模块，不一致 — 证据: 有桥接对的仅 `limits.ts/.mjs`、`primary-keys.ts/.mjs`、`maintenance-capability.ts/.mjs`、`connection-permission.ts/.mjs`（.ts 纯 re-export，真实现只在 .mjs）；而 `cell-format.mjs`、`column-write-policy.mjs`、`connection-rules.mjs`、`oracle-types.mjs`、`oracle-temporal.mjs`、`kafka-command.mjs`、`kafka-shell.mjs`、`nacos-*.mjs` 等被 client 直接 `import '.../xxx.mjs'`（src/client/kafka/builder-model.ts:1、object-workspace.tsx:29、workspace/connection/connection-form.tsx:1、shared/cell-value.ts:9、oracle-literal.ts:1-2、kafka-batch.ts:1）。结果：多数跨端逻辑对 TS 消费者以 `.mjs` 裸导入（依赖 `allowJs`/隐式类型），仅少数有显式类型 shim。应统一“要么都配 .ts shim，要么都不配”，否则类型边界与打包 `files` 清单维护成本高。
- [🟢] worker 运行时副本注释揭示 .mjs 的“双份”动因是 worker 不能 import .ts — 证据: src/shared/connection-permission.mjs:1 `Runtime copy for host worker threads (shipped as lib/shared/...)` → 设计可理解，但缺一份“哪些模块必须有 .mjs 运行时副本/哪些可仅 .ts”的清单，新增 shared 模块时易漏配导致 worker 端运行期找不到。

## 冗余(代码/设计/校验)

### 同名 .ts/.mjs 对照结论清单

| 模块 | 关系 | 结论 |
| --- | --- | --- |
| limits.ts / limits.mjs | .ts 仅 re-export .mjs 的 8 个常量 | 互补（类型/打包桥接），非重复；建议保留但纳入统一约定 |
| primary-keys.ts / .mjs | .ts 仅 `export { resolvePrimaryKeys } from '.mjs'` | 互补，非重复 |
| connection-permission.ts / .mjs | .ts 加 `type Environment` + re-export 三函数 | 互补，非重复 |
| maintenance-capability.ts / .mjs | .ts 加类型定义 + 把 .mjs 工厂再导出 | 互补，非重复 |

> 4 对全部为“真实现仅在 .mjs、.ts 做类型 shim”的有意模式，**不是代码重复冗余**；真正问题是该模式覆盖率不一致（见架构🔴）。

### 跨层 / shared 内重复

- [🟡] Kafka 写动作集合在 shared 与 host 两处各维护一份 — 证据: src/shared/kafka-command.mjs `isKafkaWrite`（被 client/src/client/kafka/command-builder.tsx:10、builder-model.ts、kafka-batch.ts:1 使用）vs src/host/worker-lane.ts:10-22 `HEAVY_ACTIONS` vs src/host/kafka-worker.mjs:11-12 `writeActions` → 同一“哪些 action 是写”的判定有 **三处独立清单**，已出现 worker-lane 漏 `kafka-create-partitions/delete-topic/create-acls` 的漂移（见 01-host）。应收敛为 shared 单一来源（`isKafkaWrite`），host/lane 改用它。
- [🟢] 错误/离线分类在 shared 与 host 存在两套判定入口 — 证据: src/shared/connection-errors.ts `inferConnectionErrorCode`/`shouldMarkConnectionOffline`（文案正则）与 src/host/connection-failure.mjs `connectionFailure`（category 分类）→ 两者语义部分重叠（都判定“连接是否失效/属于何种失败”），靠 worker 回包同时携带 `category` + `connectionCategory` + `code` 来桥接，存在“两套失败模型并行”的设计冗余，建议归一为单一结构化失败类型。
- [🟢] cell 值格式化在 shared 内分层 — 证据: src/shared/cell-value.ts:9 依赖 cell-format.mjs，另有 column-write-policy.mjs 参与可写判定 → 三者职责有交叉区（单元格显示/类型/可写），与 client/data-grid、host 可编辑校验各调一部分，属轻度重复定义风险，宜在 shared 收敛单元格策略单一入口。
