# 新建/编辑连接弹窗规范

> 适用范围：`src/client/workspace/connection/*` 的所有连接表单、`src/client/kafka/connection-fields.tsx`、`src/client/data-sources/oceanbase-*.tsx`。
> 本文件是可执行的验收口径，不是风格建议。被 `npm run test:connection-form` 判失败即视为回归，**改实现，不许改断言**。
> 任何 AI/人改动这个弹窗，先读本文件；新增方言或字段也要满足同样的结构（见 §10 检查清单）。

## 0. 六条硬规范（用户裁决，不得回退）

1. **导入命令置顶**：卡片第一行，是常用入口，不许再塞进「高级设置」；标签固定叫「导入命令」（不叫「连接串」「连接命令」）。
2. **必填优先**：字段区内所有 `· 必填` 必须排在所有 `· 可选` 之前；端点行第三列是固定的定位字段位置，可与地址并排（见 §2），不因标「可选」被踢到下一行。
3. **顶边固定**：弹窗顶部不动，展开「高级设置」只向下延伸；到视口上限后由正文内部滚动，弹窗不许跳动。
4. **12 列 span 是唯一列模型**：所有列宽只用 `span N`，禁止 `calc`、禁止手写像素列宽、禁止依赖 auto-placement 猜位置。
5. **只有改密码才重输密码**：编辑态下改主机/端口/库/账号等任何非密码字段都沿用已保存密码，密码框非必填、留空复用。
6. **文案只要能读懂的信息**：成功提示固定 `连接成功 · <版本> · <ms> ms`；正文不写说明、不写实现过程，有歧义才加 `?`。

## 1. 结构：一张卡 + 一个折叠区 + 一条底栏

```
┌ 标题栏：← 新建连接 · <方言徽标> ············· ✕ (44px)
├ 连接信息  ⓘ
│   [导入命令 ______] [解析填入]      ← 置顶导入行（有 importText 才出现）
│   连接名称 · 可选        权限
│   主机地址                端口   <关键信息 · 必填>
│   …必填字段…
│   …可选字段…
│   用户名                  密码
│   □ 加密连接  □ 记住密码  ⓘ
├ ▸ 高级设置  敏感列 2 · 数据锁 1   ← 唯一折叠区，默认收起
├ 底栏 (46px)：[测试连接] 连接成功 · 8.0.36 · 12 ms ····· [取消][连接]
```

- **只允许一张参数卡**，标题固定「连接信息」；禁止「基本信息 / 认证 / 环境与权限」多卡拆分。
- **只允许一个 `<details>`**，标题固定「高级设置」；卡内禁止再嵌 `<details>`。
- 头部徽标只显示方言名，不带实现说明。

## 2. 网格：12 列 span 唯一列模型

`.db-form-grid` 与 `.db-form-row` 都是 `repeat(12, minmax(0,1fr))`，列距 12、行距 8。

| 用途 | 跨度 | 类名 / 写法 |
| --- | --- | --- |
| 普通字段（两列成对） | `span 6` | `.db-form-label`（grid 直接子级自动 span 6） |
| 整行字段 / 长控件 | `span 12` | `.db-form-span`，或包成 `.db-form-row`（外层 `grid-column:1/-1`） |
| 端点行：主机 / 端口 / 关键信息 | `6 / 2 / 4` | `.db-form-endpoint` + `.db-port` + `.db-form-key` |
| 认证行（用户名 / 密码） | 容器整行，内部 `6 / 6` | `.db-form-row.db-form-credentials` |
| 开关行 | `span 12` | `.db-form-checks` |
| 敏感列规则 | `3 / 3 / 3 / 3` | `.db-form-grid-rule` |
| 数据锁规则 | `4 / 4 / 4` | `.db-form-grid-rule.is-3` |
| 表释义规则 | `3 / 3 / 6` | `.db-form-grid-rule.is-note` |

硬规则：

- **禁止任何 `calc()` 或像素列宽**参与表单排版（端口宽度也只由 `span 2` 决定）。历史写法 `calc(50% - 6px)` / `80px` 已全部删除，不得恢复。
- **禁止用选择器特异性去抢列**：旧 `.db-form-col-start` 被 `.db-form-grid>.db-form-label`（特异性更高）覆盖，导致用户名落到上一行右列、密码单独一行。认证字段必须放在自己的 `.db-form-row` 容器里，由容器保证同行。
- 端点行、认证行、开关行都必须是**外层整行容器**，不得依赖前一个字段的奇偶来决定落点。
- 窄栏（≤479）：普通字段 `span 12`、认证行内部仍 `6 / 6`、端点行 主机 `12` + 端口 `3` / 关键信息 `9`（`.is-two` 为 `9 / 3`）；≤359 普通字段与认证字段一律 `span 12`。

端点行的「关键信息」每库固定一个**定位字段**，必填与否都放在第三列、与地址并排——用户要看的是「连到哪」，不能因为标了「可选」就掉到下一行（2026-12-12 用户裁决）：

| 方言 | 端点第三列 | 必填 | 端点行外 |
| --- | --- | --- | --- |
| MySQL | 数据库 | 可选 | 无额外字段 |
| OceanBase MySQL | 租户 | 必填 | 集群名、默认数据库（均可选）成对 |
| OceanBase Oracle | 租户 | 必填 | 集群名、默认 Schema（均可选）成对 |
| PostgreSQL | 数据库 | 必填 | SSL 模式在字段区 |
| Oracle | Service Name / SID（随连接方式） | 必填 | 连接方式、驱动模式、默认 Schema |
| SQL Server | 数据库 | 必填 | 认证方式、Domain、实例名 |
| Redis | DB 编号 | 必填 | 连接方式、Master 名称 |
| Nacos | 命名空间 | 可选 | 无额外字段 |
| SQLite | — | — | 文件路径独占整行 |
| Kafka | — | — | Broker 列表独占整行 |

- `.is-two`（主机 10 / 端口 2）变体已删除：不许再有「端点只有两栏」的方言，否则第一行两个字段和端点行对不齐。
- 标签行固定 18px（`.db-form-label{grid-template-rows:18px auto}`），保证同一行两个字段的标签高度不同（带 `?`、带 `· 可选`）时输入框仍从同一水平线开始。

## 3. 字段顺序：必填优先

方言字段区（端点行之后 + 认证行）内的顺序固定为：**必填字段全部在前，可选字段全部在后**。

- 通用头部「连接名称 · 可选」「权限」不参与这条排序，永远占第一行。
- 端点第三列的定位字段不受这条约束（见 §2），它固定和地址并排。
- 每条表单的实际顺序（改前对照）：

| 方言 | 顺序 |
| --- | --- |
| MySQL | 主机/端口/数据库·可选 → 用户名/密码 |
| PostgreSQL | 主机/端口/数据库·必填 → SSL 模式 → 用户名/密码 |
| Oracle | 主机/端口/Service·必填 → 连接方式·必填 → 驱动模式 → Oracle Client 目录·必填（仅 Thick）→ 默认 Schema·可选 → 用户名/密码 |
| SQL Server | 主机/端口/数据库·必填 → 认证方式·必填 → Domain·必填（仅 NTLM）→ 实例名·可选 → 用户名/密码 |
| Redis | 主机/端口/DB·必填 → 连接方式 → Master 名称·可选 → 用户名/密码 |
| Nacos | 主机/端口/命名空间·可选 → 用户名/密码 |

### 3.1 文件型（SQLite）：粘贴 / 选择 / 新建

- 「数据库文件 · 必填」固定占一整行：路径输入 + `选择` + `新建`，输入 `flex:1`，按钮不压缩（实测 40–90px）。
- `选择` 调宿主系统文件框（Windows `OpenFileDialog`），`新建` 调另存为框（`SaveFileDialog`，默认 `database.db`）；只接受 `.db / .sqlite / .sqlite3`。
- `选择`／`新建` 直接弹系统框，不要求预先配置目录；文件由用户选定即视为授权。
- `DSH_SQLITE_ROOTS` 仅在配置后生效：作为可选收紧，把结果限制在白名单目录内，未配置时不限制位置；白名单外的文件由宿主拒绝（前端只显示一行原因）。
- `新建` 只创建 0 字节空库；目标已存在且非空时报「该文件已存在」，绝不覆盖。
- 系统框不可用（无桌面会话 / 命令缺失 / 超时）时返回 `unsupported`，前端提示「直接粘贴路径」，输入框始终可手工粘贴。
- 提示统一用 `.db-form-warn` 一行、占满整行（验收断言 `.db-form-path > .db-form-warn`）。

## 4. 导入命令：置顶一行

- 位置：`.db-form-card` 内第一块，在 `.db-form-grid` 之前；`details` 里不再出现导入框。
- 形态：**一行**，`导入命令` 内联标签 + 单行输入 + `解析填入` 按钮；结果用一行小字（`请补充：…` / `已填入连接信息。`）。
- 文案统一为「导入命令」：不清说「连接串」「连接命令」，右键菜单同名叫「复制导入命令」。
- 不许用 textarea、不许带说明段落、不许占两行高度（标签不得占整行）。
- 解析实现留在 `src/shared/connection-text.ts`（`mysqlText` / `oracleText` / `redisText` / `obText` / `obMysqlText` / `postgresText` / `sqlserverText` / `kafkaText` / `nacosText`），每个有导入命令来源的方言都要接。Kafka / Nacos 没有通用命令行，用自签单条 URI（`kafka://…` / `nacos://…`），格式见 [datasource/connection-text.md](datasource/connection-text.md)；SQLite 无命令形态，不提供入口。

### 4.1 测试连接结果：三段一行，不吃驱动原文

- 成功固定 `连接成功 · <版本> · <ms> ms`。版本一律经 `shortVersion()`（`src/shared/connection-test-text.ts`）归一，**禁止**把驱动 `version` 直接拼进界面。
- 归一规则：优先带标记的版本（`v4.2.1.4`、`Release 19.0.0.0.0`），否则取首个 `x.y[.z[.w]]`；没有版本号保留短名（Kafka）；整段 ≤ 24 字符。
- 现状对照（驱动原文 → 展示）：MySQL `8.0.36-0ubuntu0.22.04.1` → `8.0.36`；OB MySQL `5.7.25-OceanBase_CE-v4.2.1.4` → `4.2.1.4`；TiDB `5.7.25-TiDB-v7.5.0` → `7.5.0`；PostgreSQL `PostgreSQL 16.2 on x86_64…` → `16.2`；Oracle `Oracle Database 19c … Release 19.0.0.0.0` → `19.0.0.0.0`；SQL Server 四行 `@@VERSION` → `16.0.4085.2`；SQLite `3.45.1`；Redis `Redis 7.2.4` → `7.2.4`；Kafka `Kafka`；Nacos `2.4.3 API` → `2.4.3`。
- 失败只留首行：`connectionFailureText()` 去换行、压缩连续空白、超过 120 字符截断加 `…`；完整堆栈不进弹窗，也不进连接树。
- 连接树的「连接失败：…」「等待恢复：…」同样走 `singleLineText()`，不得回退成多行原文。
- 验收：`test/connection-test-text.test.mjs` 覆盖上述 11 种真实原文；UI 验收在 SQL Server 上断言文案严格等于 `连接成功 · 16.0.4085.2 · 12 ms` 且总长 ≤ 40 字符。

## 5. 弹窗高度：顶边固定，正文滚动

- 遮罩：`.db-overlay:has(> .db-connection-dialog){align-items:flex-start}`；弹窗 `max-height: calc(100dvh - 24px)`（≤479 为 `-16px`）。
- 标题栏与底栏不参与滚动；`.db-dialog-body{flex:1;min-height:0;overflow:auto}` 承担滚动。
- **展开「高级设置」前后 `dialog.getBoundingClientRect().top` 必须不变**（验收断言 ≤2px）。用户明确抱怨过「弹窗老是跳动」。
- 首屏（760×780）不出现滚动条；只有展开高级设置后才允许正文滚动。

## 6. 密码：只有改密码才重输

- 编辑态：`reuseSavedPassword = !input.password && !!editing?.hasPassword`；密码框 `required={auth.password && !reuseSavedPassword}`，占位符「留空使用已保存密码」。
- 提交时 `useSavedPassword: reuseSavedPassword`，请求里 `password` 为空串。
- 宿主（`src/host/connection-service.ts`）：用户没填密码且有已保存密文 → 直接 `resolvePassword` 复用；**不得**因主机/库/账号/CA 变更而抛「登录身份已修改，请重新输入密码。」（该拦截已删除，`test/connection-text.test.mjs` 有用例守着）。
- 只有用户重填密码时才写入新密文；编辑其他参数仍复用已保存密码（`src/host/connection-service.ts:817`）。CA 复用判断走 `src/host/connection-service.ts` 的条件 `!caPem && !resetSavedCa && sameLogin(...)`（`sameLogin` 位于 `src/host/connection-service-support.ts`），与密码复用解耦。
- 「记住密码」与密码 `?` 包在同一个 `.db-form-checks-pair` 内；`?` 文案只写用户可观察的后果：「密码仅保存在本机，只对当前用户可用。修改其它连接参数仍沿用已保存密码，只有重填密码才会更新。」

## 7. 文案：正文只放控件

- 标签后缀统一 `· 必填` / `· 可选`（写在 label 文本里，不用星号）。
- **卡片正文禁止说明段落**：不许 `<p>` / `<small>` 讲「连接测试会…」「密码会用…加密保存」这类实现过程；验收脚本会统计卡内 `p`、`small` 数量为 0。
- 有歧义才加 `?`（`FieldLabelText` / `ResourceHelp`），一到两句，只讲用户可观察的后果。
- 测试成功文案固定：`连接成功 · <版本> · <ms> ms`（例如 `连接成功 · 8.0.36 · 12 ms`）。不再带显示名、「尚未保存」等附加信息。
- 失败态用 `.db-connection-error` 同位置同排版，只换颜色。
- 需要保留的告警（未加密 SASL 等）用 `.db-form-warn` 一行，`role="status"`。

## 8. 开关：只保留「记住密码」

- **不提供「只读连接」开关**。写入范围由环境分级承担：SIT 人工+AI 可写、UAT AI 只读人工可写、PVT / 未设置只读（`src/shared/connection-permission.mjs`）。
- 方言开关（加密连接、信任服务器证书、TLS、SASL）由 `source.flags()` 排在同一条 `.db-form-checks` 左侧，顺序：方言开关 → 记住密码 → `?`。
- `passwordStorage === false` 时「记住密码」禁用并给 `?`，不隐藏。

## 9. 反馈与高级设置

- 测试结果在底栏、`测试连接` 的右侧同一行，`flex:1` + 单行省略，完整文案进 `title`；禁止写在表单末尾、禁止 toast 承担常驻结果。
- 高级设置顺序固定：连接选项（`advanced()`）→ 敏感列 → 数据锁（仅 SQL）→ 表释义（仅 SQL）。导入框已上移，不在其中。
- 规则行统一 `.db-form-rule`（一行）+ `.db-form-grid-rule`；移除图标绝对定位在行右上，不占列宽、不许折行。
- 折叠标题右侧徽标只在有条目时出现：`敏感列 N · 数据锁 N · 表释义 N`（无条目段省略）。

## 10. 数值

| 项 | 值 |
| --- | --- |
| 弹窗宽度 | `min(680px, 100%)` |
| 弹窗最大高度 | `calc(100dvh - 24px)`（≤479 为 `-16px`），顶部对齐 |
| 标题栏 / 底栏高 | 44px / 46px |
| 控件高 | `--db-control-height`（26px；≤1024 容器 24px） |
| 卡内边距 / 卡内间距 | 12px / 8px |
| 卡间距 | 10px |
| 网格 | 12 列，列距 12、行距 8 |
| 端口列 | `span 2`（约 96px），验收断言 ≤120px |
| 窄栏断点 | ≤479 单列（认证仍成对）、≤359 全单列 |

## 11. 验收

```powershell
npm run typecheck
npm run style:build        # 改 style.css 后必须重建 style-css.ts
npm run test:connection-form
node --experimental-strip-types --test test/connection-text.test.mjs
```

`scripts/connection-form-ui-acceptance.mjs` 对全部已注册方言逐一断言：

- 只有一张卡、卡内无 `<p>`/`<small>`、只有一个 `details` 且默认收起；
- 不出现「只读连接」；记住密码在 `.db-form-checks-pair`；
- 导入框在卡片最上方（y 小于连接名称），`details` 内没有导入框；
- 方言字段区内必填索引全部小于可选索引；
- 端点行：主机与端口同 y、主机左缘=连接名称左缘、端口宽 ≤120；四条列线（主机右缘=名称右缘、端口左缘=权限左缘、关键信息右缘=权限右缘）对所有方言成立；除 Redis 集群模式外端点第三列不许缺失；
- 首行「连接名称 / 权限」两个标签顶边与控件顶边各差 ≤2px；用户名与密码控件顶边 ≤2px；
- 用户名与密码同 y（`.db-form-credentials`）；
- 首屏 `scrollHeight <= clientHeight`；
- 展开高级设置前后弹窗 `top` 不变、高度不超视口；
- 测试结果在底栏、按钮右侧、垂直居中；文案匹配 `^连接成功 · .+ · \d+ ms$`；
- 添加敏感列后收起标题含「敏感列 1」，展开后规则行一行且移除图标同排；
- 430 宽无横向溢出、关键信息与端口同排占满整行；
- 编辑态：密码非必填、占位符「留空使用已保存密码」，改主机后提交 `useSavedPassword=true` 且 `password=''`。

截图落在 `artifacts/ui/connection-form/after/`（含暗色、窄栏、编辑态、高级设置）。

## 12. 新增/修改数据源的检查清单

1. 端点行实现 `endpoint()`：第三列必须放该方言的**定位字段**（库/Service/DB/租户/命名空间），即使非必填也不许省掉；没有定位字段的文件型/多地址型（SQLite、Kafka）才不实现该钩子。
2. 字段顺序按 §3：必填全在前、可选全在后；长控件用 `.db-form-span`。
3. 认证字段不要自己写列类，`ConnectionForm` 已统一包 `.db-form-row.db-form-credentials`。
4. 低频项（驱动、TLS、CA、Context path）进 `advanced()`；方言开关进 `flags()`。
5. 有导入命令来源就补 `importText`，并在 `test/connection-text.test.mjs` 加解析用例。
6. 不写说明段落、不加只读开关、不新增 `calc` 列宽、不改弹窗对齐方式。
7. 跑 §11 四条命令；截图人工过一遍暗色、430 宽、展开态。
