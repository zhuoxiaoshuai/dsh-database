# 新建/编辑连接弹窗规范

> 适用范围：`src/client/workspace/connection/*` 的所有连接表单、`src/client/kafka/connection-fields.tsx`、`src/client/data-sources/oceanbase-*.tsx`。
> 本文件是可执行的验收口径，不是风格建议。被 `npm run test:connection-form` 判失败即视为回归，**改实现，不许改断言**。
> 任何 AI/人改动这个弹窗，先读本文件；新增方言或字段也要满足同样的结构（见 §10 检查清单）。

## 0. 六条硬规范（用户裁决，不得回退）

1. **导入命令置顶**：标题下通栏命令带（`DialogFrame.band`），不放「高级设置」。**外置标签已移除**，改为平铺输入：无输入框边框/底色、聚焦无方框 outline，仅保留底部分割线（聚焦时底线高亮为 2px 强调色）；占位提示固定为 `导入命令，例如 <example>`（替代旧标签，不叫「连接串」「连接命令」）；输入起点距弹窗左缘 17px（1 边框 + 16 内距）。默认两行（36px），随输入向下自增、最多 6 行（108px），超出内部滚动；状态槽固定在第二行常驻 18px，解析成功/警告/失败只换文案与颜色，不撑高命令带或弹窗。设计基准 `design/mockup-2026-12-22/import-command-flat.html`。
2. **必填优先**：表单不再显示「· 必填」，只给可选字段标「· 可选」。普通字段区必填排在可选之前；端点行第三列是固定的定位字段位置，可与地址并排（见 §2），不因标「可选」被踢到下一行。权限下拉用短标签（`SIT · 可编辑` / `UAT · 人工可写` / `PVT · 只读` / `未设置 · 只读`），完整后果放标签旁 `?` 帮助。
3. **顶边固定**：弹窗顶部对齐（桌面上边距 22px，窄屏 18px），展开「高级设置」、命令向下自增、解析状态切换都只向下延伸，弹窗顶边不许动；到可用高度上限后由正文唯一滚动区内部滚动。
4. **12 列 span 是唯一列模型**：所有列宽只用 `span N`，禁止 `calc`、禁止手写像素列宽、禁止依赖 auto-placement 猜位置。弹窗宽度写 `min(600px, 100%)`，`100%` 相对所属工作台定位盒，窄工作台自动收敛，遮罩、焦点与键盘归属都限制在所属工作台内，不覆盖宿主左侧会话。
5. **只有改密码才重输密码**：编辑态下改主机/端口/库/账号等任何非密码字段都沿用已保存密码，密码框非必填、留空复用。
6. **文案只要能读懂的信息**：成功提示固定 `连接成功 · <版本> · <ms> ms`；失败只留首行、≤120 字符，超长优先保留 `user@host` 定位段；长值输入框/下拉框同步 `title` 全值，密码不写 `title`；正文不写说明、不写实现过程，有歧义才加 `?`。

## 1. 结构：头下命令带 + 一张卡 + 一个折叠区 + 一条底栏

```
┌ 标题栏：← 新建连接 · <方言徽标> ? ············· ✕ (44px)
├ 命令带（头下通栏，不随正文滚动）
│   导入命令，例如 … [默认 2 行，随输入向下自增，最多 6 行]  [解析填入]
│   状态槽（常驻 18px，不占高不跳动）
│   ── 仅底部分割线（聚焦时高亮 2px，无输入框/方框）
├ 正文唯一滚动区（上 16 / 左右 24 / 下 14）
│   连接名称 · 可选        权限 ?
│   主机地址                端口   <定位字段 · 必填/可选>
│   …普通字段…
│   ── 发丝线：身份凭据 ──
│   用户名                  密码
│           □ 方言开关…  □ 记住密码 ?
│   …高级设置不在正文流内占位…
├ ▸ 高级设置  敏感列 2 · 数据锁 1   ← 唯一折叠区，默认收起，38px
├ 底栏 (46px)：测试连接  连接成功 · 8.0.36 · 12 ms ····· [取消][连接]
```

- **只允许一张参数卡**（`.db-form-card`）；不再出现「连接信息」二级标题，方言帮助 `?` 移到标题徽章旁（标题级 24×24 命中区，可 Tab 到达）。
- **只允许一个 `<details>`**，标题固定「高级设置」，带 14px 折叠箭头；卡内禁止再嵌 `<details>`。
- 头部徽标只显示方言名，不带实现说明。
- 单组件统一外壳：字段标签行、分组、下拉框、开关、测试结果、底栏分别由 `connection-form-ui.tsx` 的 `ConnectionField` / `ConnectionGroup` / `ConnectionSelect` / `ConnectionCheck` / `ConnectionChecks` / `ConnectionTestResult` / `ConnectionDialogFooter` 提供；`useConnectionValueTitles` 统一同步长值 `title`。
- **下拉框只走 `ConnectionSelect`**（原生 `<select>` + 统一自绘 14px `ChevronDown` 箭头与右内距 30）：连接表单里的权限/敏感列动作/数据锁动作，以及 `src/client/kafka/connection-fields.tsx`、`src/client/data-sources/oceanbase-*.tsx` 的所有下拉都必须使用它，禁止在页面里手写裸 `<select>` 或用 CSS 各自补箭头/右内距。改箭头位置、颜色或内距只改 `ConnectionSelect` 与 `.db-form-select-*` 一处。

## 2. 网格：12 列 span 唯一列模型

`.db-form-grid`、`.db-form-group` 与 `.db-form-row` 都是 `repeat(12, minmax(0,1fr))`，列距 16、段内行距 16；身份凭据段以 1px 发丝线分隔（`padding-top:11px`、行距 8）。

| 用途 | 跨度 | 类名 / 写法 |
| --- | --- | --- |
| 普通字段（两列成对） | `span 6` | `ConnectionField` 渲染 `.db-form-label`（`.db-form-group` 直接子级自动 span 6） |
| 整行字段 / 长控件 | `span 12` | `.db-form-span`，或包成 `.db-form-row`（外层 `grid-column:1/-1`） |
| 端点行：主机 / 端口 / 定位字段 | `6 / 2 / 4` | `.db-form-endpoint` + `.db-port` + `.db-form-key` |
| 身份凭据段（用户名 / 密码） | `.db-form-credentials` 整行，内部 `6 / 6` | `ConnectionGroup` 加 `.db-form-credentials` |
| 开关组 | 无方言开关时 `7 / span 6`（落密码列下方）；有方言开关时整行 `1 / -1` | `.db-form-checks` / `.db-form-checks.has-flags` |
| 敏感列规则 | `3 / 3 / 3 / 3` | `.db-form-grid-rule` |
| 数据锁规则 | `4 / 4 / 4` | `.db-form-grid-rule.is-3` |
| 表释义规则 | `3 / 3 / 6` | `.db-form-grid-rule.is-note` |

硬规则：

- **禁止任何 `calc()` 或像素列宽**参与表单排版（端口宽度也只由 `span 2` 决定）。历史写法 `calc(50% - 6px)` / `80px` 已全部删除，不得恢复。
- **禁止用选择器特异性去抢列**：旧 `.db-form-col-start` 被 `.db-form-grid>.db-form-label`（特异性更高）覆盖，导致用户名落到上一行右列、密码单独一行。身份字段必须放在自己的 `.db-form-credentials` 容器里，由容器保证同行。
- 端点行、身份凭据段、开关行都必须是**外层整行容器**，不得依赖前一个字段的奇偶来决定落点。
- 窄栏判定用**弹窗自身容器查询**（`@container db-connection-dialog`），不是视口媒体查询：视口 760 但工作台只有 430 时同样生效。
  - 容器 ≤479：普通字段 `span 12`；端点行 主机 `12` + 端口 `3` / 定位字段 `9`；凭据仍 `6 / 6`；开关组 `7 / span 6`（无 flags）。
  - 容器 ≤359：凭据字段与开关组一律 `1 / -1` 单列。

端点行的「关键信息」每库固定一个**定位字段**，必填与否都放在第三列、与地址并排——用户要看的是「连到哪」，不能因为标了「可选」就掉到下一行（2026-12-12 用户裁决）：

| 方言 | 端点第三列 | 必填 | 端点行外 |
| --- | --- | --- | --- |
| MySQL | 数据库 · 可选 | 可选 | 无额外字段 |
| OceanBase MySQL | 租户 | 必填 | 集群名 · 可选、默认数据库 · 可选成对 |
| OceanBase Oracle | 租户 | 必填 | 集群名 · 可选、默认 Schema · 可选成对 |
| PostgreSQL | 数据库 | 必填 | SSL 模式在字段区 |
| Oracle | Service Name / SID（随连接方式） | 必填 | 连接方式、驱动模式、默认 Schema |
| SQL Server | 数据库 | 必填 | 认证方式、Domain、实例名 |
| Redis | DB 编号 | 必填 | 连接方式、Master 名称 |
| Nacos | 命名空间 · 可选 | 可选 | 无额外字段 |
| SQLite | — | — | 文件路径独占整行 |
| Kafka | — | — | Broker 列表独占整行 |

- `.is-two`（主机 10 / 端口 2）变体已删除：不许再有「端点只有两栏」的方言，否则第一行两个字段和端点行对不齐。
- 标签行固定 18px（`ConnectionField` 的 `.db-form-label-line` 固定 18px，`.db-form-label` 使用 `grid-template-rows:18px auto` 与 6px 行距），保证同一行两个字段在带 `?`、带 `· 可选` 时输入框仍从同一水平线开始；可选字段后缀只显示 `· 可选`，必填不再标注。

## 3. 字段顺序：必填优先

方言字段区（端点行之后 + 身份凭据段）内的顺序固定为：**必填字段全部在前，可选字段全部在后**；必填不再标注后缀，只有可选字段带 `· 可选`。

- 通用头部「连接名称 · 可选」「权限」不参与这条排序，永远占第一行。
- 端点第三列的定位字段不受这条约束（见 §2），它固定和地址并排。
- 每条表单的实际顺序（改前对照）：

| 方言 | 顺序 |
| --- | --- |
| MySQL | 主机/端口/数据库·可选 → 用户名/密码 |
| PostgreSQL | 主机/端口/数据库 → SSL 模式 → 用户名/密码 |
| Oracle | 主机/端口/Service → 连接方式 → 驱动模式 → Oracle Client 目录（仅 Thick）→ 默认 Schema·可选 → 用户名/密码 |
| SQL Server | 主机/端口/数据库 → 认证方式 → Domain（仅 NTLM）→ 实例名·可选 → 用户名/密码 |
| Redis | 主机/端口/DB → 连接方式 → Master 名称·可选 → 用户名/密码 |
| Nacos | 主机/端口/命名空间·可选 → 用户名/密码 |

### 3.1 文件型（SQLite）：粘贴 / 选择 / 新建

- 「数据库文件」固定占一整行：路径输入 + `选择` + `新建`，输入 `flex:1`，按钮不压缩（实测 40–90px）。
- `选择` 调宿主系统文件框（Windows `OpenFileDialog`），`新建` 调另存为框（`SaveFileDialog`，默认 `database.db`）；只接受 `.db / .sqlite / .sqlite3`。
- `选择`／`新建` 直接弹系统框，不要求预先配置目录；文件由用户选定即视为授权。
- `DSH_SQLITE_ROOTS` 仅在配置后生效：作为可选收紧，把结果限制在白名单目录内，未配置时不限制位置；白名单外的文件由宿主拒绝（前端只显示一行原因）。
- `新建` 只创建 0 字节空库；目标已存在且非空时报「该文件已存在」，绝不覆盖。
- 系统框不可用（无桌面会话 / 命令缺失 / 超时）时返回 `unsupported`，前端提示「直接粘贴路径」，输入框始终可手工粘贴。
- 提示统一用 `.db-form-warn` 一行、占满整行（验收断言 `.db-form-path > .db-form-warn`）。

## 4. 导入命令：头下通栏两行命令带

- 位置：`DialogFrame.band`（标题栏下、`.db-dialog-body` 之外的通栏命令带），不随正文滚动；`.db-form-card` 内与 `details` 里都不再出现导入框；没有 `importText` 的来源（SQLite）不渲染空命令带。
- 形态：平铺命令带，网格两列（多行输入 / `解析填入`）两行（首行输入与按钮、第二行状态槽跨两列）；无外置标签、无输入框边框/底色/圆角。
  - 占位提示固定 `导入命令，例如 <example>`（`example` 取各方言 `importText.example`，例如 MySQL 为 `导入命令，例如 mysql -h dbhost -u app -p orders`）；用 `aria-label="导入命令"` 保留无障碍名称，不渲染 `.db-form-import-label`。**所有有 `importText` 的来源共用 `ConnectionTextInput` 与同一组 `.db-form-import*` 样式**，禁止按方言复制一份。
  - 几何（600 宽，设计基准 `design/mockup-2026-12-22/import-command-flat.html`）：`.db-form-import` 内距 `10px 24px 6px 16px`、列距 12、行距 4、`align-items:start`；输入区占 476×36、距弹窗左缘 17（1 边框 + 16，比旧标签前移 8）、距顶 55；`解析填入` 28 高、内距左右 10、圆角 8、顶边与输入第一行对齐；状态槽左缘与输入对齐、右缘与解析按钮对齐。
  - 输入使用 `<textarea rows={2}>`：透明底、无边框、无圆角、无 box-shadow；`outline:0` 且 `:focus-visible{outline:none}`，聚焦时**只允许** `.db-dialog-band:focus-within` 把 1px 底线变强调色并叠加 1px inset 阴影（视觉 2px），不得出现任何输入框/正方形焦点框；默认/聚焦切换不改变命令带、弹窗高度或顶边。默认 2 行 36px（行高 18px）；随输入向下自增，**最多 6 行 108px**，超过后在命令框内部纵向滚动；`overflow-wrap:anywhere` 处理超长无空格命令，不产生横向滚动；高度在 `useLayoutEffect` 中绘制前测量，输入自增不产生一帧跳动。mono 字体固定原型栈 `"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`；占位符色走 `--db-connection-placeholder`（不别名到宿主 tertiary）且 `opacity:1`，解析按钮边线走 `--db-connection-submit-line`（不别名到宿主 border-l3），避免真实宿主主题把导入命令冲淡。
  - 命令带底线沿用 `.db-dialog-band` 的 1px `--db-connection-hairline`；`:focus-within` 时 `border-bottom-color:var(--db-accent);box-shadow:inset 0 -1px 0 0 var(--db-accent)`。窄容器（≤479）沿用 `.db-form-import{padding:8px 16px 6px;column-gap:8px}` 与解析按钮 26 高，左内距仍 16。
  - 状态槽常驻 18px 高（`<p className="db-form-import-status" role="status" aria-live="polite">`），无文案也占位；解析成功 / 警告 / 失败只换文案与颜色（`.is-ok` / `.is-warn` / `.is-err`），不改变命令带与弹窗高度、不移动弹窗顶边。失败/警告文案单行省略，完整文案写入 `title`。
  - 状态语义：
    - 成功：`已填入连接信息。`（ok）。`obclient` 的租户与集群已忽略时追加提示 `obclient 的租户与集群已忽略。`（warn）；命令缺少若干必填项（如示例命令中的交互式密码）→ `请补充：…`（warn），字段仍按已解析部分回填。
    - 空输入：`请补充：导入命令`（err）。
    - 解析失败：只留错误首行并压缩空白（`connectionImportError()`，≤160 字符，err）；跨方言 / 跨产品输入固定提示 `输入与当前数据源不匹配，请切换数据源后重试。`，不自动回填。
    - 状态统一由 `connectionImportMessage(result)` / `connectionImportError(error)`（`src/shared/connection-text.ts`）生成，组件不自行拼文案；解析成功后清空命令框并回到两行，字段回填触发长值 `title` 同步。解析后用户手动修改任一表单字段时状态槽清空（高度仍固定 18px）；解析回填本身不清空，通过 `ConnectionForm` 的 `patch()` 递增 `resetSignal` 区分。
- 文案统一为「导入命令」：不清说「连接串」「连接命令」，右键菜单同名叫「复制导入命令」；占位提示前缀也固定叫「导入命令」。
- 命令框可粘贴超长命令（`maxLength=16384`）；解析器仍只接受单条命令，换行/多语句直接报错，不执行任何脚本、变量、管道或重定向。
- 解析实现留在 `src/shared/connection-text.ts`（`mysqlText` / `oracleText` / `redisText` / `obText` / `obMysqlText` / `postgresText` / `sqlserverText` / `kafkaText` / `nacosText`），每个有导入命令来源的方言都要接。Kafka / Nacos 没有通用命令行，用自签单条 URI（`kafka://…` / `nacos://…`），格式见 [datasource/connection-text.md](datasource/connection-text.md)；SQLite 无命令形态，不提供入口。
- JDBC / URI 查询参数只放行白名单：PostgreSQL 映射 `sslmode`（`disable/require/verify-ca/verify-full`）、忽略 `connectTimeout`/`ApplicationName`；MySQL 接受明确关闭 TLS 的写法（`useSSL=false`、`requireSSL=false`、`ssl-mode`/`sslmode=DISABLED`、`tls=false`）并忽略 `serverTimezone`/`characterEncoding` 等客户端键，要求启用 TLS 的取值（如 `tls=true`、`ssl-mode=REQUIRED`）直接拒绝并提示 `插件暂不支持 MySQL TLS（…）。`（宿主 MySQL/OB 驱动无 TLS 字段，不静默降级）；OceanBase 两种模式共用 `obclient` 与 `mysql` 命令形态（`用户名@租户[#集群]`，obclient 的租户与集群忽略并提示）以及 `jdbc:oceanbase://…?user=…&password=…`。白名单外的参数报错并点名，不静默丢弃；取值与清单同步在 `docs/datasource/connection-text.md`。
- 从其它数据源导入：新建连接类型选择器左栏底部「从其它数据源导入」打开来源选择弹窗（单个 `DialogFrame size="form"`，同一弹窗内切换）：
  - 第 1 步 · 来源选择：标题与 `aria-label` 为「从其它数据源导入」，正文一行引导「选择要导入的来源」+ 三行整行按钮（Navicat「读取本机 Navicat 的连接与查询」/ DBeaver「读取本机 DBeaver 的连接」/ 配置文件「读取本机配置文件或 Nacos 配置」，`aria-label` 分别为「从 Navicat 导入」「从 DBeaver 导入」「从配置文件导入」）；打开时焦点落第一行，底栏只有「取消」，Esc / 遮罩 / ✕ / 取消关闭整个弹窗；不列第三方 logo、不写「即将支持」、不放解释正文。
  - 第 2 步 · Navicat / DBeaver 明细：标题「从 Navicat 导入」（`aria-label`「从 Navicat 导入数据库连接与查询」）或「从 DBeaver 导入」（`aria-label`「从 DBeaver 导入数据库连接」）；`DialogFrame` 的 `lead` 槽放返回按钮（`aria-label`「返回选择导入来源」，与「新建连接 → 返回选择连接类型」同款 `IconButton` + `ChevronLeft 14`），busy 时禁用，结果页不显示；返回保留本次弹窗会话的扫描结果，再进同来源不重扫。明细沿用同一套面板（搜索、状态筛选芯片、全选可导入 / 清空、分组列表、跳过说明、底部 `新连接环境` SIT/UAT/PVT + `应用所选（n）`），结果页展示 `✓ 已应用 n 项` 与新建 / 更新统计、逐项结果、`完成于 HH:mm:ss`。
  - 第 2 步 · 配置文件：标题与 `aria-label` 为「从配置文件导入」，`lead` 返回按钮文案同上；页签「本地文件 / Nacos 配置」。「本地文件」多选 `.yml` / `.yaml` / `.properties` / `.json`（≤100 个文件、单文件 ≤1 MiB、总量 ≤10 MiB，非法/超限/空文件逐项列出问题），解析当前文档内 `${key}` / `${key:default}`（≤5 层）；「Nacos 配置」默认用首个已连接 Nacos 与当前 Namespace，读取最多 200 条配置列表，分组树支持 Group / Data ID 搜索、分组折叠与三态勾选、手动输入 Group「扫描整组」，勾选 Data ID 后「识别所选配置（n）」只读所选配置（≤200 个 Data ID、单文档 ≤1 MiB、60 秒上限）。两种来源均由共享解析器识别 MySQL / Oracle / Redis 单机 / Kafka / Nacos 连接，调用 `import-preview` 后逐条预览状态「可导入 / 已存在 / 待补全 / 冲突 / 不支持」，默认不勾选、不可导入项禁选；底栏 `新连接环境` 默认未设置（unset/sit/uat/pvt），单次最多勾选并导入 50 条，批量登记不携带密码/凭据；结果页展示 `✓ 新增 n 条连接…`、逐项列表与「完成」。Nacos MySQL / Oracle 候选额外提供「填入新建连接」：带 group / dataIds 调 `nacos-datasource-discovery` 只读该 Data ID，按字段匹配后预填新建连接表单（可带入密码）。旧宿主缺少 `importPreview` / `importConnections` / `sourceRequest` 时提示「当前版本不支持从配置文件导入。」。
  - Navicat：查询区与只读 SQL 预览沿用现网（搜索占位「搜索连接、主机、用户或 SQL」），只读扫描 Windows 注册表明文，不读密码、不碰加密格式；旧宿主无 `navicatScan` 时提示「当前版本不支持从 Navicat 导入。」。
  - DBeaver：没有查询区（搜索占位「搜索连接、主机或用户」，`aria-label`「搜索 DBeaver 项」「筛选 DBeaver 项」），只读 `%APPDATA%\DBeaverData\workspace6\<项目>\.dbeaver\data-sources.json` 的连接字段（provider / name / folder / configuration.host / port / user / database / url），不读 `credentials-config.json` 等凭据文件；仅 Windows，不支持 Oracle / SQLite 等类型与无效条目汇总为「已跳过 n 项连接：名称（原因）」；旧宿主无 `dbeaverScan` 时提示「当前版本不支持从 DBeaver 导入。」，扫描失败显示单行「读取 DBeaver 配置失败：<原因>」（≤120 字符，不堆栈）；空态「没有找到可导入的 DBeaver 连接。」。
- 占位示例保持短句并带固定前缀：占位提示为 `导入命令，例如 <example>`，MySQL 的 `example` 保持 `mysql -h dbhost -u app -p orders`（不把帮助文案塞进 placeholder）。

### 4.1 测试连接结果：三段一行，不吃驱动原文

- 成功固定 `连接成功 · <版本> · <ms> ms`。版本一律经 `shortVersion()`（`src/shared/connection-test-text.ts`）归一，**禁止**把驱动 `version` 直接拼进界面。
- 归一规则：优先带标记的版本（`v4.2.1.4`、`Release 19.0.0.0.0`），否则取首个 `x.y[.z[.w]]`；没有版本号保留短名（Kafka）；整段 ≤ 24 字符。
- 现状对照（驱动原文 → 展示）：MySQL `8.0.36-0ubuntu0.22.04.1` → `8.0.36`；OB MySQL `5.7.25-OceanBase_CE-v4.2.1.4` → `4.2.1.4`；TiDB `5.7.25-TiDB-v7.5.0` → `7.5.0`；PostgreSQL `PostgreSQL 16.2 on x86_64…` → `16.2`；Oracle `Oracle Database 19c … Release 19.0.0.0.0` → `19.0.0.0.0`；SQL Server 四行 `@@VERSION` → `16.0.4085.2`；SQLite `3.45.1`；Redis `Redis 7.2.4` → `7.2.4`；Kafka `Kafka`；Nacos `2.4.3 API` → `2.4.3`。
- 失败只留首行：`connectionFailureText()` 去换行、压缩连续空白；超过 120 字符时，若 `'user'@'host'` / `user@host` 定位段会被截断，则把它压到前部并压缩前文（`前缀…user@host`，前缀最多 16 字符，整行 ≤ 120 且可完整落在底栏单行结果区，不被 CSS 省略号吃掉），否则普通首段截断加 `…`；完整堆栈不进弹窗，也不进连接树。
- 连接树的「连接失败：…」「等待恢复：…」同样走 `singleLineText()`，不得回退成多行原文。
- 验收：`test/integration/host/connection-text.test.mjs` 覆盖上述 11 种真实原文；`test/unit/host/connect-error.test.mjs` 覆盖长失败保留 `user@host` 与普通截断；UI 验收断言成功文案严格等于 `连接成功 · 16.0.4085.2 · 12 ms` 且总长 ≤ 40 字符，失败长文案保留 `'app_ro'@'10.20.3.18'`。

## 5. 弹窗高度与宿主边界：顶边固定，正文滚动

- 定位盒：`.db-modal-stage` 与 `.db-modal-backdrop` 共用所属工作台工作区矩形（`left/top/width/height` 内联），遮罩只覆盖插件工作台，不遮挡宿主左侧会话；无工作台归属的独立渲染才退回整页。
- 连接弹窗：舞台顶部对齐，桌面 `padding: 22px 12px 12px`（窄视口 ≤479 `18px 12px 8px`）；`.db-connection-dialog` 宽 `min(600px, 100%)`、`max-height: 100%`，相对舞台内容区计算，420 宽工作台收敛到约 396px，不越界。
- 标题栏 44、命令带、底栏 46 不参与滚动；`.db-dialog-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}` 是唯一纵向滚动区。
- 标题栏内距 `0 8px`（窄容器 `0 6px`）：返回/关闭命中盒 28×28、图标 14px（`ChevronLeft` / `X`）；新建态返回键距弹窗左缘 9（1 边框 + 8 内距）、标题距左缘 41（8 + 28 + 4 间隔 + 1 边框）；编辑态无返回键，标题距左缘 25（1 边框 + 24 内距）。标题旁方言帮助 `?` 用 `CircleHelp` 14px，与徽标同排。
- 正文滚动槽固定预留 6px（`scrollbar-gutter:stable`，防止滚动条出现/消失时内容横向跳动）；正文子块右内距同步减 6：卡片 `16px 18px 14px 24px`（窄 `14px 10px 12px 16px`）、高级翻折行 `0 18px 0 24px`（窄 `0 10px 0 16px`）、高级展开区 `14px 18px 12px 24px`（窄 `14px 10px 16px 16px`）、选择页 `14px 10px 16px 16px`（窄 `12px 8px 12px 14px`）。因此正文内容右缘仍距弹窗右缘 24/16，与命令带「解析填入」、底栏主按钮严丝合缝；**不许出现正文比底栏/命令带右缩 6px**。
- **以下动作前后 `dialog.getBoundingClientRect().top` 必须不变**（验收断言 ≤2px）：展开/收起「高级设置」、命令从两行自增到六行、解析状态在空/成功/警告/失败间切换。用户明确抱怨过「弹窗老是跳动」。
- 命令框超过 6 行后自己内部滚动；正文到可用高度上限后才滚动，弹窗本身不跳高也不上移。
- 首屏（760×780）不出现正文滚动条；只有展开高级设置或工作台高度不足时才允许正文滚动。
- 工作台隐藏（宿主切走页签/折叠面板）时弹框不悬空；连接工作台在 `visible=false` 时清空弹框与确认态，恢复后旧弹框不复活。焦点、Esc、Tab 只在所属工作台与当前顶层浮层内生效：焦点落在宿主区域按 Esc 不关闭插件弹窗，宿主控件保持可点击可输入。

## 6. 密码：只有改密码才重输

- 编辑态：`reuseSavedPassword = !input.password && !!editing?.hasPassword`；密码框 `required={auth.password && !reuseSavedPassword}`，占位符「留空使用已保存密码」。
- 提交时 `useSavedPassword: reuseSavedPassword`，请求里 `password` 为空串。
- 宿主（`src/host/connection-service.ts`）：用户没填密码且有已保存密文 → 直接 `resolvePassword` 复用；**不得**因主机/库/账号/CA 变更而抛「登录身份已修改，请重新输入密码。」（该拦截已删除，`test/integration/host/connection-text.test.mjs` 有用例守着）。
- 只有用户重填密码时才写入新密文；编辑其他参数仍复用已保存密码（`src/host/connection-service.ts:817`）。CA 复用判断走 `src/host/connection-service.ts` 的条件 `!caPem && !resetSavedCa && sameLogin(...)`（`sameLogin` 位于 `src/host/connection-service-support.ts`），与密码复用解耦。
- 「记住密码」与密码 `?` 包在同一个 `.db-form-checks-pair` 内；无方言开关时开关组落密码列下方（`grid-column:7 / span 6`），有方言开关时整行排列（`flags → 记住密码 ?`）。`?` 文案只写用户可观察的后果：「密码仅保存在本机，只对当前用户可用。修改其它连接参数仍沿用已保存密码，只有重填密码才会更新。」
- 密码输入永不同步 `title`，避免长值提示泄露口令。

## 7. 文案：正文只放控件

- 标签后缀只保留 `· 可选`（写在 `ConnectionField` 的标签行内，不用星号）；必填字段不再标 `· 必填`。
- **参数卡正文禁止说明段落**：不许 `<p>` / `<small>` 讲「连接测试会…」「密码会用…加密保存」这类实现过程；高级设置里的空态说明（`.db-form-empty`）是例外，且与「添加…」按钮同行居中。
- 有歧义才加 `?`（`ConnectionField` 的 `help` / `ResourceHelp`）；标题级方言帮助由 `DialogFrame.titleExtra` 放在徽章旁。帮助按钮命中区 ≥24×24、可 Tab 到达，点击打开帮助浮层，Esc 只关帮助不关主弹窗。
- 权限下拉使用 `environmentOptionLabel` 短标签：`未设置 · 只读` / `SIT · 可编辑` / `UAT · 人工可写` / `PVT · 只读`；完整后果只在「权限说明」`?` 中，避免长选项撑宽控件。
- 长值防截断靠 `title`：`useConnectionValueTitles(fieldsRef, input)` 在每次表单值变化（输入、导入、回填、切换方言）后，把文本/数字输入框与下拉框当前值同步到 `title`（下拉取选中项文本）；密码、复选框、单选、文件、隐藏域与 textarea 排除。
- 测试成功文案固定：`连接成功 · <版本> · <ms> ms`（例如 `连接成功 · 8.0.36 · 12 ms`）。不再带显示名、「尚未保存」等附加信息。
- 失败态用 `.db-connection-error` 同位置同排版，只换颜色；结果结构为 6px 状态点 + 单行省略文本，完整文案在 `title`。
- 需要保留的告警（未加密 SASL 等）用 `.db-form-warn` 一行，`role="status"`。

## 8. 开关：只保留「记住密码」

- **不提供「只读连接」开关**。写入范围由环境分级承担：SIT 人工+AI 可写、UAT AI 只读人工可写、PVT / 未设置只读（`src/shared/connection-permission.mjs`）。
- 方言开关（加密连接、信任服务器证书、TLS、SASL）由 `source.flags()` 排在同一条 `.db-form-checks` 左侧，顺序：方言开关 → 记住密码 → `?`；存在方言开关时 `.db-form-checks.has-flags` 占整行，不存在时开关组默认落密码列（右侧 6 列）。
- 每个开关使用 `ConnectionCheck`：`<label class="db-form-check">` 包裹 checkbox 与文字，命中区高 24px，保留原生 checkbox 语义。连接弹窗内复选框对齐原型 v5：**16×16、圆角 5px、1px `--db-connection-control-line` 描边、选中/半选 accent 实心 + `--db-on-accent`、9×5 / 1.7px 对勾**（窄选择器带 `.db-connection-dialog` 并压过全局 `14px!important`）；连接弹窗之外仍沿用全站 `.db-workbench input[type=checkbox]` 的 14×14 / 4px / 1.5px 规范。
- `passwordStorage === false` 时「记住密码」禁用并给 `?`，不隐藏。

## 9. 反馈与高级设置

- 底栏结构：左侧「测试连接」（安静文字键，透明背景/边框，`padding:0 4px;margin-left:-4px;min-width:0`，不设固定最小宽，宽度随文案约 56–60px；文字左缘与正文内容左缘 24 对齐）+ 测试结果（`flex:1`、单行省略、垂直居中同排）+ 右侧「取消」「保存并重连/连接」；取消键同为安静文字键，主按钮是唯一实心强调色按钮。所有按钮 32 高（取消/主按钮/解析填入内距 14，主按钮带 Database 14px 图标与 gap 6），底栏左右内距 24、主区 gap 10（测试键与结果）、右侧动作组 gap 6、固定 46 高。
- 测试结果在底栏、`测试连接` 的右侧同一行，`title` 保留全文；禁止写在表单末尾、禁止 toast 承担常驻结果。结果结构 `.db-connection-result` > 6px `.db-connection-dot` + `.db-connection-result-text`，成功色 `--db-ok`、失败色 `--db-error`。
- 高级设置顺序固定：连接选项（`advanced()`）→ 敏感列 → 数据锁（仅 SQL）→ 表释义（仅 SQL）。导入框已上移，不在其中。
- 折叠行 `.db-form-details-summary` 固定 38 高，左侧 14px `ChevronRight`（展开旋转 90°），右侧只在有条目时显示徽标 `敏感列 N · 数据锁 N · 表释义 N`（无条目段省略，计数只在 >0 时出现）；展开区顶边用发丝线分隔。
- 规则行统一 `.db-form-rule`（一行）+ `.db-form-grid-rule`；移除图标（24×24，圆角 6px）绝对定位在行右上，容器右侧留 30px，不占列宽、不许折行。
- 空态与添加按钮同行：`未配置…` 说明（flex:1）与「添加敏感列/添加数据锁/添加表释义」文字按钮在 `.db-form-detail-actions` 中垂直居中；有规则时添加按钮与计数靠右。

## 10. 数值

| 项 | 值 |
| --- | --- |
| 弹窗宽度 | `min(600px, 100%)`（相对所属工作台舞台内容区）；窄工作台 420 → 约 396px |
| 弹窗最大高度 | `100%`（舞台内边距 22/12/12，窄视口 ≤479 为 18/12/8），顶部对齐 |
| 弹窗圆角 / 边框 / 阴影 | `calc(var(--db-radius-overlay) + 2px)`（默认 12）/ `var(--db-border-width)` / 阴影走 token + `--db-backdrop`，随测试调色板变化 |
| 标题栏 / 命令带状态槽 / 底栏高 | 44px / 18px / 46px；标题栏内距 `0 8px`（窄 `0 6px`）；返回/关闭命中盒 28×28、图标 14px；新建态返回键距左缘 9 / 标题距左缘 41；编辑态标题距左缘 25（含 1px 边框） |
| 弹窗体 | padding 0；标题、命令带、底栏固定，`.db-dialog-body` 唯一滚动区且 `scrollbar-gutter:stable` 固定 6px 槽；正文卡上 16 / 左 24 / 右 18 / 下 14（窄容器上 14 / 左 16 / 右 10 / 下 12；右内距 = 24/16 − 6 滚动槽），内容右缘仍与命令带、底栏对齐 24/16 |
| 命令输入 | 平铺无标签/无边框/无底色/无焦点方框；网格两列 476 / 70、两行 36 / 18，内距 `10 24 6 16`、间距 12/4；默认 2 行 36px，行高 18px；1–6 行（max 108px），超过 6 行内部滚动；`overflow-wrap:anywhere`；mono 字体 `"JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`；占位 `导入命令，例如 …`；解析按钮 28×70 / 边线 `--db-connection-submit-line`（亮 `#C9D4DF`，暗 `#4A5460`）；默认弹窗 475，5 行 529，6 行 547 |
| 命令带底线 | 默认 1px `--db-connection-hairline`；聚焦（`:focus-within`）仅底线变 `--db-accent` + 1px inset 同色阴影（视觉 2px），不加输入框 outline/方框 |
| 控件高 / 圆角 / 内距 | 32px / `calc(var(--db-radius-control) + 2px)`（默认 8）/ 左右 12px；下拉由 `ConnectionSelect` 隐藏原生外观、自绘 14px `ChevronDown`（right 11 / top 9），`padding-right:30px` |
| 控件边框 / 占位符 | 边框 `var(--db-border-width) solid var(--db-connection-control-line)`（亮 `#8493A5`，暗 `#6E7B8A`）；连接弹窗 placeholder 走 `--db-connection-placeholder`（亮 `#66727F`，暗 `#8A96A3`）且 `opacity:1`，必须压过文末全局控件规则并免被宿主 `--dsw-alias-label-tertiary` 冲淡 |
| 标签行 / 标签与控件间距 | 18px / 6px；字号 12px |
| 网格 | 12 列；列距 16、段内行距 16（窄容器 12 / 14）；身份凭据段发丝线上边距 11、行距 8 |
| 身份凭据分界 / 高级设置发丝线 | `--db-connection-hairline`（亮 `#E7EDF3`，暗 `#2C333C`） |
| 端口列 | `span 2`（约 78px），验收断言 ≤120px |
| 开关 / 复选框 | 行高 24px；连接弹窗内 box 16×16、圆角 5px、1px 描边、9×5 / 1.7px 对勾（全站其它位置仍 14×14 / 4px / 1.5px） |
| 高级设置行 / 空态行 | 翻折行 38px，箭头与标题 gap 6px、图标 14px；规则行右侧留 30px 给 24px 移除键（圆角 6px） |
| 帮助图标 | `CircleHelp`（`?`）14px、stroke 1.8，命中区 24×24 |
| 测试结果 | 状态点 6px；单行省略，12px/18px |
| 底栏内距 / 按钮 | 左右 24px、主区 gap 10px（测试键与结果）、动作组 gap 6px；按钮 32 高；测试键 `padding:0 4px;margin-left:-4px;min-width:0`（约 56–60px，无固定最小宽）；取消/主按钮内距 14px |
| 窄栏断点（容器查询） | 容器 ≤479：普通字段单列、端点 12 + 3/9、凭据 6/6；容器 ≤359：凭据与开关单列 |
| 视口窄屏（媒体查询） | 视口 ≤479：连接舞台 `padding:18px 12px 8px`，页脚左右 16 |

## 11. 验收

```powershell
npm run typecheck
npm run style:build        # 改 style.css 后必须重建 style-css.ts
npm run test:connection-form
node --experimental-strip-types --test test/integration/host/connection-text.test.mjs test/unit/host/connect-error.test.mjs
npm run test:public-ui
npm run test:fast
npm run build
```

`scripts/connection-form-ui-acceptance.mjs` 对全部已注册方言逐一断言：

- 只有一张卡、卡内无 `<small>`、只有一个 `details` 且默认收起；
- 不出现「只读连接」；记住密码在 `.db-form-checks-pair` 内，命中区 ≥24 高；无 flags 时左缘落密码列、在密码框下方 ≥6px；
- 导入命令在标题下 `.db-dialog-band`（y 小于连接名称），`details` 与卡片内不重复；无 `.db-form-import-label`、`aria-label="导入命令"` 可定位；textarea `rows=2`、默认高 36；每个有导入带的方言占位严格为 `导入命令，例如 <importText.example>`；命令输入透明/无边框/无圆角/无 outline，默认分割线 `#E7EDF3`，聚焦时仅底线 `#2563EB` + 1px inset 阴影且无 outline；输入起点 x=17、y=55、476×36，解析按钮与输入顶对齐，状态槽左对齐输入、右对齐解析按钮；状态槽 `role=status` 常驻 18px；命令带不裁剪焦点环；
- 字段区不出现「· 必填」，可选字段都排在普通字段区必填之后（身份凭据段与端点定位字段单独成段）；
- 端点行：主机与端口同 y、主机左缘=连接名称左缘、端口宽 ≤120；四条列线（主机右缘=名称右缘、端口左缘=权限左缘、关键信息右缘=权限右缘）对所有方言成立；除 Redis 集群模式外端点第三列不许缺失；
- 首行「连接名称 / 权限」两个标签顶边与控件顶边各差 ≤2px；用户名与密码控件顶边 ≤2px；
- 用户名与密码同 y（`.db-form-credentials`）；
- 首屏 `scrollHeight <= clientHeight`；
- 展开高级设置前后弹窗 `top` 不变、高度不超视口；翻折行 38 高、带箭头；空态与添加按钮同行居中；
- 测试结果在底栏、按钮右侧、垂直居中；状态点 6px，测试键透明背景，底栏 46 高且左右内距 24；文案匹配 `^连接成功 · .+ · \d+ ms$`；
- 添加敏感列后收起标题含「敏感列 1」，展开后规则行一行且移除图标同排；
- 430 宽无横向溢出、首屏仍不滚动、关键信息与端口同排占满整行；
- 容器查询：视口保持 760、只把工作台压到 430 时，弹窗宽 ≤406、不越出工作台，遮罩与舞台严格等于所属工作台；760 容器端点 6/2/4，430 容器主机整行 + 端口 3 / 定位 9（≤359 凭据与开关单列）；
- 宿主隔离：面板外 `#host-probe` 可点击，`#host-chat-input` 可聚焦输入，宿主区域按 Esc 不关插件弹窗，工作台隐藏后弹窗卸载；
- MySQL 原型对齐（600 宽）：标题栏内距 8、返回/关闭图标 14px、返回键 x=9、新建标题 x=41、编辑态标题 x=24（相对弹窗左缘，含 1px 边框时各 +1）；表单内容右缘与命令带「解析填入」、底栏主按钮对齐；输入框 267×32 / 圆角 8 / 边线 `#8493A5` / 占位符 opacity 1（深色边线 `#6E7B8A`）；每个下拉都包在 `.db-form-select-wrap`、`appearance:none`、`padding-right:30px` 且自绘箭头 `pointer-events:none`；复选框 16×16 / 圆角 5 / 1px 边线 / 9×5 对勾；帮助图标为 `CircleHelp`（`?`）；测试键 `padding:0 4px;margin-left:-4px;min-width:0`、宽 ≤60 且文字左缘对齐内容左缘 24；底栏主区 gap 10；高级翻折行 gap 6、规则移除键圆角 6；430 容器卡片右内距 10 且内容右缘仍与主按钮对齐、测试键保持紧凑；宿主 `--dsw-alias-*` 生效时导入命令占位符仍 `#66727F`、解析按钮边线仍 `#C9D4DF`、mono 字体栈与原型一致。
- 深色态控件边线走 `--db-connection-control-line`（`#6E7B8A`），占位符仍 `opacity:1`，不被文末全局 `.db-workbench input/select` 规则覆盖。
- 命令带（设计图基准 `design/mockup-2026-12-22/import-command-flat.html`）：默认弹窗 475 高、命令带 75 高；MySQL 占位为 `导入命令，例如 mysql -h dbhost -u app -p orders`；输入 2 行示例命令保持 36 高/475 高；输入 5 行示例命令自增至 90 高、弹窗 529 高且顶边不动；超长命令自增到 108px 封顶后内部滚动；解析成功/失败状态槽高 18 且顶边不变；解析清空后占位示例恢复；手动改字段后状态槽清空仍保持 18px；失败文案 ≤120 且 `'app_ro'@'10.20.3.18'` 在底栏完整可见（`scrollWidth <= clientWidth`）；长输入框与下拉框写 `title`，密码无 `title`；
- 编辑态：密码非必填、占位符「留空使用已保存密码」，改主机后提交 `useSavedPassword=true` 且 `password=''`。

`scripts/public-components-ui-acceptance.mjs` 额外断言：420/768/1200 × 明暗下保存经验/结构维护/资源过滤/连接表单等共用弹框严格落在所属工作台矩形内（420 宽按 396 收敛，768/1200 保持 ≥600），舞台/遮罩与所属工作台矩形一致，打开弹框不修改 `body` 的 class/style；窄工作台外宿主按钮可点击、输入框可聚焦输入、Esc 不关弹窗、工作台隐藏时弹框卸载；测试调色板即时改变圆角/边框/面板色。

截图落在 `artifacts/ui/connection-form/after/` 与 `artifacts/ui/public-components/after/`，属验收临时产物，交付前清理。

## 12. 新增/修改数据源的检查清单

1. 端点行实现 `endpoint()`：第三列必须放该方言的**定位字段**（库/Service/DB/租户/命名空间），即使非必填也不许省掉；没有定位字段的文件型/多地址型（SQLite、Kafka）才不实现该钩子。
2. 字段一律用 `ConnectionField`（标签 + 可选后缀 + 帮助 + 计数），不要手写 label DOM；普通字段自动 `span 6`，长控件加 `.db-form-span`；顺序按 §3（必填全在前、可选全在后）。
3. 身份字段由 `ConnectionForm` 统一放进 `ConnectionGroup className="db-form-credentials"`，方言文件不要自己写列类或分界样式；开关用 `ConnectionCheck`，开关组由 `ConnectionChecks` 外壳渲染；下拉一律用 `ConnectionSelect`（含高级设置里的动作/方式下拉），禁止裸 `<select>`。
4. 低频项（驱动、TLS、CA、Context path）进 `advanced()`；方言开关进 `flags()`。
5. 有导入命令来源就补 `importText` 与短示例（不超过两行），并在 `test/integration/host/connection-text.test.mjs` 加解析用例；平铺两行自增命令带（无标签、占位 `导入命令，例如 …`、仅底线聚焦）由 `ConnectionTextInput` 与 `.db-form-import*` 统一样式实现，方言不要单独写输入框或单独覆盖样式。
6. 不写说明段落、不加只读开关、不新增 `calc`/像素列宽、不改弹窗对齐方式、不手写 `title`（统一走 `useConnectionValueTitles`）、不改通用 `DialogFrame` 行为去迁就单一表单。
7. 跑 §11 全部命令；截图人工过一遍暗色、430 宽、展开态、两行/六行命令与解析状态。
