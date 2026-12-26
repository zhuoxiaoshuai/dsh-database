# Kafka 工作台 v11 改版落地说明

对照 `ui-design-runs/一个是样式有点丑一个是交-20261217-164501-b808/doc/design.md` 与 `console/index.html`，v11 的视觉与交互已落到产品代码。

## 范围与私有化边界

- 所有新视觉都在 `.db-kfk-*` 私有作用域与 `.db-kfk-root` 的 `--kfk-*` 变量内，不改全局 `--db-*` token，不触碰连接弹窗 / `.db-form-*` / 公共 `FormField`、`SearchField`、`Button`、`DialogFrame`、`DbTable`、`ExecutionWorkbench`、`QueryResultFrame` 等组件。
- 唯一壳层改动：`WorkbenchShell` 在连接家族为 Kafka 时给 `.db-shell` 追加 `db-kfk-shell`，只负责把画布切成纯白（暗色 `#14181E`），不影响 SQL / Nacos。
- 新增组件：`src/client/kafka/command-console.tsx`、`quick-create.tsx`、`consumption-drawer.tsx`、`lagd-model.ts`；重写 `catalog-list.tsx`；`overview.tsx` / `group-detail.tsx` / `inspection-panels.tsx` / `results.tsx` / `describe-table.tsx` 在私有作用域内接入 v11 结构与样式。

## 屏幕对应

| 设计稿 | 落地位置 | 关键行为 |
| --- | --- | --- |
| 01 / 02 目录页 | `catalog-list.tsx` | 纯白画布、4 张 KPI（有积压可点击筛选）、分类 tab、搜索/chips、行图标与状态药丸、行尾 `···` 菜单（查看、读取最新消息、在命令台查看、复制名称）、底栏连接药丸 |
| 03 Topic 分区 | `overview.tsx` + `describe-table.tsx` | 图标 + 等宽名称 + 环境 pill + `读取消息` + 4 KPI；紧凑 4 列检查视图与水位条；底部摘要只留分区号、位点、积压与读取入口，不再平铺 Leader / Earliest / End / 副本 / ISR 小字 |
| 04 消费概览 | `overview.tsx` + `inspection-panels.tsx` | 4 KPI + 消费组表；单击行进入关系页（组 × Topic），不再行内展开二级表；双击保留同一目的 |
| 05 命令台 | `command-console.tsx`（`KafkaCommandTab` 挂载） | `Kafka 命令台` 标题、连接与环境 pill、历史/保存/执行（⌘↵）、`快速创建 ⌘K`、常用模板、两卡（编辑器 37% / 结果 1fr，结果态 28%）、空态闪电与 3 快捷卡、命令与结果记忆/恢复、批量顺序执行与停止、写操作仅 SIT 经已有 `runText` 二次确认；`KafkaAiTab` / 经验库 / 保存 / 导出能力保持原样 |
| 06 / 06b 快速创建 | `quick-create.tsx` | 1120×720 居中双栏弹层；左侧搜索 + 常用 2×2 + 查看/读取/变更分组（变更仅 SIT，非 SIT 锁定）；右侧 hero、命令药丸、按 kind 的参数表单、恢复默认、limit 输入 + 10/20/50/100 chips、命令预览；变更只填入编辑器，读操作可填入并执行；Esc / 焦点陷阱 / 还焦 / 移动端命令列表切换 |
| 07 / 08 PEEK 结果 | `results.tsx` | 摘要条（成功/读取条数/分区/耗时 + 导出/下一段/复制）、6 格参数卡、消息摘要表、`查看全部 N 条` 主从视图、Value/Headers/Key 页签、JSON 高亮、`查看 JSON/原文` 切换、SIT 生成重发草稿；其余 18 种结果视图保留 |
| 09 历史 | `command-console.tsx` | 读取真实 `execution-list`（按当前连接过滤），列：命令 / 来源 / 时间 / 耗时 / 状态 / 重新填入；来源只在记录带 `source=quick-create` 时标「快速创建」，否则如实显示「手输」；重新填入只写编辑器不执行 |
| 10 消费组 | `group-detail.tsx` + `overview.tsx` | 成员表保留真实字段，在线成员下新增「分区归属」带（按成员着色、P 编号、归属提示）；KPI 来自真实 group summary / detail；关系页与组详情共用同一外壳 |
| 11 关系页 | `group-detail.tsx` + `overview.tsx` | 面包屑返回组、4 KPI、分区消费表；已提交位点/积压数字为点线按钮入口，底栏数字也可点开右侧抽屉；`SET_GROUP_OFFSETS` 草稿收进底部折叠，不常驻占位 |
| 15 / 15b / 15c 消费消息抽屉 | `consumption-drawer.tsx` + `lagd-model.ts` | 只读 PEEK（`dsh-peek-*` 临时消费组），不 commit / reset；积压 `[current,end)` 升序、历史 `[earliest,current)` 倒序，每窗 20 条；BigInt offset、去重排序、非 normal 告警与空态、零积压绿色空态、错误重试、消息详情 Value/Headers/Key + JSON 高亮 + 复制、SIT 生成重发草稿、Abort 与焦点归还 |

## 数据与边界

- 目录页 KPI 与行内积压来自现有 `useKafkaCatalogStats` / explorer 返回，不新增或编造字段。
- 关系页 KPI 直接由真实分区消费结果求和；非 normal / 缺失位点保持 `—` 或提示，不伪装为 0。
- 命令来源不伪造：只有真实写入 `context.source = 'quick-create'` 的执行才标「快速创建」。
- 环境展示只读 `connection.environment`，UI 不提供切换环境控件；写操作门禁仍由 `runText` 的 SIT 检查与 `useWorkbenchConfirm` 二次确认兜底。
- 抽屉、快速创建、命令台都做了暗色 token 覆盖、窄屏断点与 `prefers-reduced-motion` 降级。

## 验证

- 单元测试：`test/kafka-lagd-model.test.mjs`（offset BigInt、窗口方向/分页、去重排序、PEEK 包装解析、非 normal、重发命令截断保护）。
- 视觉核对：用既有只读 fixture 在 1440×900 浅色下逐屏截图，对照 `shots/final/01、03、05、06、07、08、11、15`；证据图位于 `ui-design-runs/一个是样式有点丑一个是交-20261217-164501-b808/verification/v11/`。
- 旧验收脚本：`scripts/kafka-readonly-ui-acceptance.mjs` 移除了已不存在的「操作」折叠点击，导出按钮改为常驻摘要条直接点击；其余行为以新结构逐项核对。