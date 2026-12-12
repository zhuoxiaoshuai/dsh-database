# 数据源接入前依赖核验（2026-12-11）

> 性质：只读核验，未修改 `package.json`。数据来自本机 `npm view` 与 `npm pack --dry-run` 实际输出。
> 规则：本文件之外的包在引入前必须补做同样核验；未核验的包不得进入 `dependencies`。

## 一、拟引入（4 个）

| 包 | 版本 | 许可证 | engines | 直接依赖 | 包内文件 | 解包体积 | tarball |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `pg` | 8.23.1 | MIT | `>= 16.0.0` | 6（`pgpass`/`pg-pool`/`pg-types`/`pg-protocol`/`pg-cloudflare`/`pg-connection-string`） | 20 | 102,632 B | 28,809 B |
| `mssql` | 12.8.4 | MIT | `>=18.19.0` | 5（`tarn`/`debug`/`tedious`/`commander`/`@tediousjs/connection-string`） | 34 | 367,222 B | 87,147 B |
| `tedious` | 20.4.4 | MIT | `>=22` | 9（`bl`/`js-md4`/`iconv-lite`/`@types/node`/`@azure/identity`/`@azure/core-auth`/`native-duplexpair`/`@azure/keyvault-keys`） | 325 | 3,016,631 B | 736,249 B |
| `mongodb` | 7.10.0 | Apache-2.0 | `>=20.19.0` | 3（`bson`/`@mongodb-js/saslprep`/`mongodb-connection-string-url`） | 402 | 3,568,991 B | 786,541 B |

补充事实：

- `pg` 的 `peerDependencies` 只有可选的 `pg-native`；不安装它即保持纯 JS。`pg-cloudflare` 是 optional，Node 侧不会加载。
- `tedious` 的 `@azure/identity`、`@azure/keyvault-keys`、`@azure/core-auth` 是**直接依赖而非可选 peer**，用于 Azure AD 认证。这是 `mssql`/`tedious` 路线的固定成本，无法通过配置裁剪；只影响安装体积与审计面，不影响运行时纯 JS 属性。
- `mongodb` 的 Kerberos、zstd、snappy、client-side encryption 全部在 `peerDependenciesMeta` 里标记为 optional，默认不安装，保持纯 JS。

## 二、不引入（3 个）及证据

| 包 | 版本 | 证据 | 结论 |
| --- | --- | --- | --- |
| `snowflake-sdk` | 3.5.0 | Apache-2.0，`engines: >=20`，**32 个直接依赖**（含 `@aws-sdk/*`、`@azure/identity`、`@azure/storage-blob`、`google-auth-library`、`axios`、`winston`） | 不引入；改走 SQL REST v2 薄客户端（全局 `fetch`，零新依赖）。另：官方 2026 年 v4 已改 Rust 原生 addon，与纯 JS 前提冲突 |
| `hbase` | 0.6.1 | MIT，**最后发布时间 2022-01-27**，可选依赖 `krb5`（原生） | 不引入；自写 HBase REST（Stargate）只读客户端 |
| `msnodesqlv8` | — | 原生 ODBC 驱动，需要平台二进制与 Electron 重建 | 不引入；SQL Server 只支持 SQL 认证与 NTLM，表单需明示不支持 Windows 集成认证 |

## 三、落地约束

1. 版本必须精确锁定（不带 `^`），与现有 `mysql2`/`oracledb`/`kafkajs` 的写法一致。
2. 驱动只允许在各自源目录的 `driver.mjs` 内 `import()`，且该文件不得进入 Host 主包；`scripts/runtime-output-map.mjs` 的泄漏正则需同步加入 `pg|mssql|tedious|mongodb`。
3. 每引入一个包，`npm run check` 必须全绿，且 `npm run test:package-closure` 仍需通过（包体积变化会体现在 `manifest.size`）。
4. `snowflake-sdk`、`hbase`、`msnodesqlv8` 在任何波次都不得出现在 `dependencies`、`devDependencies`、`optionalDependencies`、`peerDependencies` 中。

## 四、未核验项

- `pg`、`mssql`、`tedious`、`mongodb` 均未安装、未实连、未跑 `npm audit`；这些在对应 Wave 开工时补做。
- 未核验 Electron 打包后驱动是否可用（当前 SQL 方言共用 `connection-worker.mjs`，驱动在 worker 内动态加载，理论上无需 rebuild；SQL Server 与 PostgreSQL 无原生依赖，风险低）。
