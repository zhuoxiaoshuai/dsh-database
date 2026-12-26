# Oracle 19c 类型适配与验收

## 当前交付

Oracle provider 使用统一类型策略完成元数据识别、结果编码、筛选、绑定、维护权限和 DDL 校验。结果仍保留 `columns/rows`，增加 `valueProtocol: 1`、`columnMeta` 和 `cellStates`。普通字符内容不再按时间猜测转换；NUMBER 与对象内 NUMBER 使用字符串传输，构造对象时在数据库中转换，避免经过 JavaScript Number。

这份说明区分代码实现、受控验证与真实数据库验证。真实 Oracle 19c、Instant Client/OCI 连接及安装后 DSH 的验收结果均为 **NOT_RUN**，不能用当前单元测试、浏览器夹具或原有 23 系列容器代替。

## 类型能力

| 类型 | 读取与展示 | 写入和结构维护 |
| --- | --- | --- |
| CHAR/VARCHAR2/NCHAR/NVARCHAR2 与 SQL 别名 | 按元数据识别；保留空白和原始文本 | 长度、BYTE/CHAR、national bind；DDL 默认 STANDARD，只有已确认 EXTENDED 才放宽 |
| NUMBER/FLOAT/DECIMAL/NUMERIC/INTEGER 等 | 精确字符串，不转换成 JS Number | NUMBER 精度/负 scale/指数校验；明确拒绝会导致舍入的输入；使用固定 NLS 数字会话 |
| BINARY_FLOAT/BINARY_DOUBLE | 负零、NaN、Infinity 独立保留 | 驱动专用类型绑定 |
| DATE/TIMESTAMP/TSTZ/TSLTZ | FF0–FF9；会话 UTC；BC/区域时区输入 | 显式转换函数；区域时区和 TZD；重叠时间启用错误检查 |
| INTERVAL 两个家族 | 保留符号、前导精度、纳秒 | `TO_YMINTERVAL`/`TO_DSINTERVAL`；前导和小数精度校验 |
| RAW/LONG RAW | 原始 Hex/Base64；不猜测可打印文本 | 二进制标签绑定；RAW 支持相等筛选；LONG RAW 不开放通用比较/排序 |
| LONG | 保留已读取原文，长值提供受控引用 | 文本维护仍有 16 KiB 请求上限；驱动原生读取不具备无限流式能力 |
| CLOB/NCLOB/BLOB | NULL、空 LOB、完整预览与部分预览分开；分块读取/下载 | 文件上传替换、显式空 LOB、审批绑定摘要、事务内旧值检查 |
| BFILE | 目录引用与外部内容分开；查询不主动读取文件内容 | 仅修改目录别名和文件名；不写入服务器文件内容；外部文件不承诺数据库快照一致性 |
| ROWID/UROWID | 原始字符串 | 按普通真实列的能力处理，不以伪列替代维护主键 |
| XMLTYPE | 原文查看；表浏览使用显式 `XMLSERIALIZE ... AS CLOB` | XMLTYPE 构造绑定；大 XML 使用上传。任意用户 SQL 保持原文，需要时显式投影 |
| 19c JSON 内容 | 按实际字符/LOB 类型保存；格式化不覆盖原值 | 不将 19c 字段声明为新版原生 JSON；由数据库原有 JSON 约束验证 |
| OBJECT/VARRAY/嵌套表/SDO_GEOMETRY | 类型描述与递归结构；集合索引；嵌套 LOB 受控引用 | 已声明属性校验；精确数值在数据库中构造；可保留原对象 LOB，或在结构化值中指定上传标签 |
| 已存在的对象/集合类型 | 字典确认类型所属 Schema | 可引用已确认类型；嵌套表生成专用存储声明；不包含 TYPE/TYPE BODY 管理器 |
| 嵌套游标 | 每个子结果最多 20 行，显式关闭游标 | 只读，不增加通用存储过程调用入口 |
| REF/ANY*/URI/其他空间与遗留组件类型 | 在注册表中明确受限；给出显式投影提示 | 不开放未经验证的通用编辑 |

额外边界：对象时间属性需要显式 SQL 投影才能证明数据库精度；稀疏集合可按原索引查看，通用构造写入只接受连续索引；Thin 模式含 LOB 对象的驱动限制仍适用。Thick 模式不能解除 REF 等驱动本身的限制。

## 大字段协议与生命周期

- `oracle-value` 是认证后的连接操作，Host 强制写入当前会话身份并检查连接 generation，浏览器不能指定本机文件路径。
- 支持 `read`、`digest`、`release`、`upload-begin`、`upload-chunk`、`upload-finish`、`upload-remove`。二进制块使用 Base64，文本块使用 UTF-8；`next` 是服务端返回的后续偏移。
- 默认每格预览 4 KiB、单块最多 256 KiB、单文件 256 MiB、Host 暂存配额 1 GiB。每个 Oracle worker 最多保留 2 个大值会话，Host 对进行中的查询保留配额，全局上限 8 个。
- 保留原查询池租约；读取引用不会指向已经释放回池的连接。引用空闲 5 分钟失效；结果关闭、刷新、重连和 worker 关闭均释放资源。Host 保守保留一段释放宽限期，避免把仍在关闭的资源提前重新分配。
- 上传完成返回不可变内容 SHA-256。审批绑定新摘要、旧摘要、目标列和结构版本；实际执行再次验证暂存文件，锁定目标行并检查旧值。上传本身不会提交数据库事务。
- 提交结果不确定时保留 `unknown`，界面消费审批并禁止在原结果上再次提交。
- 历史与 JSON 导出剥离根引用和嵌套引用；CSV 增加类型/完整性说明列。包含不完整字段时不允许把预览生成可执行 INSERT/SQL 字面值。

## Thick 模式

连接表单可选 Thin 或 Thick。Thick 使用独立子进程加载本机 Oracle Client，复用请求 ID、取消和回执检查；不会在常驻 Host 中加载 OCI，也不会在加载失败后静默改成 Thin。

Windows 需要 64 位运行时和另行安装的 Instant Client Basic。表单填写绝对客户端目录。模式和目录参与连接身份，修改配置会重建执行环境，使旧连接 generation 和审批失效。发布包包含独立进程入口及相对依赖；不附带 Oracle Client 二进制。

## 验证入口

```powershell
npm run typecheck
node --experimental-strip-types --test --test-concurrency=1 test/oracle-types.test.mjs
npm run test:oracle-types-ui
npm run build
npm run test:package-closure
```

专项受控用例覆盖：原值、精度、参数范围、类型操作限制、LOB 连接租约、分块边界和摘要、上传归属与配额、对象内 LOB、服务器对象构造、BFILE 引用、Thick IPC、历史引用剥离以及连接模式验证。浏览器夹具验证分块查看、上传预览、摘要绑定、确认提交和 unknown 防重放。

真实 19c 类型验证使用独立入口，要求显式提供测试环境和建表授权：

```powershell
# 在专用测试账号设置 ORACLE19_CONNECT_STRING、ORACLE19_USER、ORACLE19_PASSWORD。
$env:ORACLE19_ALLOW_FIXTURES = '1'
$env:ORACLE19_DRIVER_MODE = 'thin' # Thick 时改为 thick 并设置 ORACLE19_CLIENT_PATH
npm run test:oracle19-types
```

入口会核验服务器确为 19c，记录驱动版本、服务器版本和字符集，只创建随机 `DSH_OT_` 前缀的专属表，并在结束时清理。未提供环境时生成 **NOT_RUN** 报告；不是 19c 时拒绝以其他版本替代。报告写入 `artifacts/oracle19-types-<mode>.json`，逐类型保留未执行项。该入口列出的具体检查通过，也不代表完整类型矩阵、真实 DSH UI 和所有故障场景已通过。

受控报告位于 `artifacts/oracle-types-ui/report.json`，全量串行回归日志位于 `artifacts/oracle-types-final-serial.log`。最终交付摘要位于 `artifacts/oracle-types-delivery.json`。
