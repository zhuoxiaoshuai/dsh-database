# 统一打包与 standalone 维护

公共实现位于兄弟工程 `plugin-installer`，不要在插件中再复制发现插件、递增版本、选择 TGZ 或安装 profile 的逻辑。完整必要步骤表见该工程 `README.md`；源码以当前未提交代码为基线，未调整 Host/Worker 接口。

## 常用命令

从数据库工程运行：

```powershell
../plugin-installer/scripts/pack.ps1 database
../plugin-installer/scripts/pack.ps1 database -FullCheck
../plugin-installer/scripts/pack.ps1 database -Install
../plugin-installer/scripts/pack.ps1 database -NoExe
../plugin-installer/scripts/pack.ps1 database remote-exec
../plugin-installer/scripts/pack.ps1 -List -Json
```

默认只打包。`-Install` 才安装；单插件默认只输出 EXE，多插件额外输出 ZIP。`-ZipMode Auto|Always|Never` 控制 ZIP；`-NoExe` 仅 TGZ。版本每个任务递增一次，检查依赖与有效锁后才递增。直接 `npm pack`／`npm run pack:tgz` 自动准备一次，不递增版本。需要停止正在运行的任务时执行 `../plugin-installer/cancel.cmd`；安装阶段默认拒绝，确需停止安装才用 `--force`，完成后任务标为 `cancelled`，已发布产物不回滚；进程已退出但状态未清理时，同一命令会清理残留锁。

`npm run install:desktop` 委托同一公共流程，明确执行打包与安装；`scripts/build-win-exe.ps1` 委托公共打包入口。数据库独立运行：

```powershell
$manifest = Get-Content ../plugin-installer/.pack/state/latest.json -Raw -Encoding UTF8 | ConvertFrom-Json
$database = $manifest.packages | Where-Object { $_.id -eq 'database' }
& $database.exe.path --standalone
```

本机须有 Node ≥24。访问地址由 Node 输出，不再固定探测端口。首次解压内置生产依赖，后续验证和复用同一版本缓存，不下载依赖或调用 npm/pnpm。

## 依赖与缓存

CodeMirror、高亮、图标等已进入浏览器 bundle 的依赖放在开发依赖；驱动、SQL 解析／格式化以及 Nacos 服务端实际使用的 `@lezer/xml` 等保留生产依赖。构建通过 esbuild 导入元数据验证 standalone 外部包均属于生产依赖，防止错误归类被开发环境掩盖。

`npm run pack:standalone-runtime -- --out <directory>` 根据 `package-lock.json` 在开发树外的临时目录生成运行包，再导入真实 `lib/serve.js` 验证闭包。仅删除 sourcemap 与声明，保留许可证、动态加载资源、驱动及必要文件。

缓存键覆盖锁内容（忽略自身版本）、平台、架构、Node 主版本、裁剪规则。运行包包含全文件 SHA-256 清单和验证器；EXE 就绪检查同时覆盖插件 payload 和模块包。缓存损坏时重新展开内置数据，不搬走其他版本依赖，不读本机 AppData 的开发缓存。

构建时默认优先本地缓存，缺包可按锁文件下载；`DSH_PACK_OFFLINE=1` 要求构建完全离线。`DSH_STANDALONE_CACHE` 用于指定测试缓存目录。

正常安装保留无关依赖、锁文件、已有 store、用户钩子和构建策略。旧内网环境确有 ssh2 可选原生依赖或 Oracle Thin 策略问题时，显式设置 `DSH_INSTALL_COMPAT_REPAIR=1` 才启用限定修复；用户自定义钩子不会被替换。

## 2026-10-12 交付与实测

任务 `1d592649-455e-4a48-b209-1e1a67ebc954`，状态 `packed`，未向真实 Desktop 安装。精确路径、SHA-256、阶段耗时见 `plugin-installer/.pack/state/latest.json` ；历史任务清单位于 `.pack/logs/<task>/manifest.json`。

| 插件 | 版本 | EXE | 直接 TGZ 命令（含准备） | 最终 EXE 生成及解包验收 |
| --- | --- | --- | --- | --- |
| api-workbench | 0.2.11 | 0.25 MB | 4.80s | 4.61s |
| code-search | 0.2.10 | 0.23 MB | 9.26s | 2.84s |
| database | 0.1.0-alpha.12.47 | 13.65 MB | 8.03s | 3.45s |
| office-tools | 0.3.13 | 49.73 MB | 30.76s | 33.70s |
| remote-exec | 0.2.9 | 0.87 MB | 6.92s | 3.02s |
| tool-search | 0.1.12 | 0.27 MB | 6.25s | 3.71s |
| visualization | 0.1.7 | 1.70 MB | 5.65s | 3.47s |

数据库基线为保留下来的 `alpha.12.46` EXE：30,576,573 字节（30.58 MB）；最终 `alpha.12.47` 为 13,652,444 字节（13.65 MB），减少 55.3%，达到 ≤15 MB 目标。MB 按 1,000,000 字节计算。没有通过删去五种数据源或独立运行功能达标。

本次锁定生产树裁剪前 172,599,666 字节，裁剪后 60,930,440 字节，运行 TGZ 11,435,452 字节。批量 ZIP 65,931,430 字节，只含本次七个 EXE 与 `install-all.cmd`。在最终权威锁安装后重新验证了七个直接命令；六个 TGZ 散列保持不变，图表来源记录变化后重新生成对应 EXE 与 ZIP。旧版打包及启动耗时未同条件记录，前后速度比较为 `NOT_RUN`。

最终 EXE 在开发目录外、无旧缓存、清空 NODE_PATH 的隔离环境实测：冷启动 32.02s，热启动 0.87s，删除 mysql2 清单后的修复启动 25.42s。时间包括解压、验证和服务启动，受本机磁盘与安全软件影响。

## 验收结果与边界

| 验收 | 结果 |
| --- | --- |
| 七插件公共 CLI、准备、TGZ、EXE 解包 | PASS |
| 七插件直接 TGZ 命令及版本不重复递增 | PASS |
| 最终包／锁版本、入口、散列、数据库内嵌运行包、ZIP 精确内容 | PASS |
| 公共打包回归：一次准备、FullCheck 调度、互斥、中文与空格路径、失败留旧、锁不一致、归档、ZIP、安装失败 | 8/8 PASS |
| GUI 使用后台清单、默认不安装、只展示清单产物、不能终止 CLI 任务 | 2/2 受控逻辑回归 PASS |
| 隔离 profile 首次安装与升级，保留无关依赖、store、用户钩子与构建策略 | 1/1 PASS |
| 数据库 npm run check（类型、离线单测、构建） | 914/914 PASS |
| 数据库包闭包、生产依赖树外导入真实 standalone 入口 | PASS |
| 最终 EXE 冷／热／修复启动、资源、五源入口、未授权 API 拒绝、不调用包管理器 | 受控离线 PASS |
| SQL 工作区、格式化与撤销、补全、Nacos 配置编辑／格式／Diff／发布交互 | 受控浏览器 PASS |
| HTA 真实交互、真实 Desktop 安装／升级／批量 EXE 安装 | NOT_RUN |
| 真实 MySQL／Oracle／Redis／Kafka／Nacos 操作 | NOT_RUN |
| 操作系统完全断网、真实库条件下的 standalone 编辑／执行／补全／Diff | NOT_RUN |
| 其余六插件 FullCheck 全离线回归 | NOT_RUN；默认必需准备和各自门禁已执行 |

受控离线测试阻止浏览器外部请求，将 npm registry 指向不可达本机地址并断言无包管理器调用；没有把整台机器断网。浏览器 UI 专项使用受控桥接／Worker，区别于最终 EXE 的实际资源与启动验收。完整离线开关已实现和回归调度验证，但未将所有项目的完整测试套件逐一执行。

日志与 JSON 结果在 `artifacts/pack-refactor/`；最终独立运行证据在 `artifacts/standalone-package-acceptance/8708dc54-4f36-449c-b8ec-a745a1d54010/`。此前放在开发树内的验收结果不用于证明运行依赖闭包；移到树外后发现并修复了 Nacos XML 依赖遗漏。

复核命令：

```powershell
node --test ../plugin-installer/scripts/pack.test.mjs
node --test ../plugin-installer/scripts/ui.test.mjs
node --test ../plugin-installer/scripts/install.test.mjs
npm run check
npm run test:sql-workspace
npm run test:completion-ui
npm run test:nacos-ui
node scripts/package-closure.mjs
node scripts/standalone-package-acceptance.mjs
```

## 目录与保留规则更新

打包器的 `out` 仅保留最新交付物，各插件上一成功版在 `.pack/previous`。数据库运行依赖不再按打包任务复制到 out；项目的 `artifacts/standalone-runtime` 按有效指纹保留最近两份，临时嵌入副本随任务清理。`scripts/organize.ps1 -DryRun` 可预览旧目录整理，实际整理保留未知文件到 `.pack/review`。此前版本与任务数据是历史验收证据，其旧输出路径不保证仍存在。

本次目录整理与回归结果见 [打包目录验收](packaging-directory-acceptance.md)。


## 开发依赖与共享运行时

仓库开发统一使用 `npm ci` 和 `package-lock.json`，不维护根目录 pnpm 锁文件。DSH profile 内的 pnpm 配置属于宿主，由宿主验收脚本管理。

插件和独立工作台继续由同一个包分发。Host 与 serve 入口共享 `lib/runtime-*.js`，这些文件必须与入口一起交付，不能只复制入口文件。共享文件位于 lib 根目录，以保持 Worker 的相对地址。独立入口的依赖闭包不包含 DSH 工具 SDK；工具定义工厂由插件注册入口传入。

## 装包验收三件套（2026-11-15）

报「装好了」必须附 `npm run verify:install` 的三行输出。版本号只认**安装目录内** `package.json` 的实测值，不认构建日志或终端里的字符串。

```powershell
npm run verify:install                                  # 默认安装目录 + 工作区 lib/client.js mtime 作为构建起点
npm run verify:install -- --since 2026-11-15T03:00:00    # 显式指定本次构建开始时间（ISO 或文件路径）
npm run verify:install -- --dir <安装目录>               # 校对别的安装目录
```

三项同时成立才 exit 0，任一项不成立 exit 1 并打印 `不满足: <项名>`：

1. 安装目录 `package.json` 的 `version` 等于工作区 `package.json`；
2. 安装目录 `lib/client.js` 的 sha256 等于工作区 `lib/client.js`；
3. 安装目录 `package.json` 与 `lib/client.js` 的 mtime 都**严格晚于**构建开始时间（默认取工作区 `lib/client.js` 的 mtime 作为下界，两者相等也算未重新落盘）。

实现见 `scripts/verify-install.mjs`。2026-11-15 02:18 那版实测输出：

```
[1/3] version installed=0.1.0-alpha.12.198  workspace=0.1.0-alpha.12.198  PASS
[2/3] sha256  installed=f15339a7…f63cf9  workspace=f15339a7…f63cf9  PASS
[3/3] mtime   installed=2026-11-15 02:18:47 / 2026-11-15 02:18:47  buildStart=2026-11-15 02:18:40 (工作区 lib/client.js mtime)  PASS
RESULT: PASS (3/3)
```

### install:desktop 实际做了什么

`npm run install:desktop` 只有一行转发（`scripts/install-desktop.mjs:6`）：

```
node <repo>/../plugin-installer/scripts/pack-core.mjs database --no-exe --install
```

后续全部由公共 `plugin-installer` 完成，插件侧没有任何文件复制逻辑：

1. `pack-core.mjs`：递增 package.json 版本 → `npm run pack:prepare`（即 `npm run build`）→ `npm pack` → 校验 tgz → 发布到 `plugin-installer/out/` → 写 `.pack/logs/<task>/manifest.json` → 调 `install-packages.ps1 -Manifest`。
2. `install-packages.ps1:141-149` 解析目标 profile：优先 `%DSH_HOME%\profiles\desktop`，否则 `%USERPROFILE%\.dsh\profiles\desktop`（要求该目录已有 `package.json`，否则视为未安装宿主）。`:96-105` 把 tgz 与安装支持文件复制到 `%TEMP%\dsh-local-install-<8位随机>`，在该临时目录执行 `cmd /c install.cmd`，结束后删除临时目录。
3. `install.cmd:422-425` 把 tgz 再复制进 `%USERPROFILE%\.dsh\plugin-inbox\dsh-database-<版本>-<tgz哈希前12位>\dsh-database-<版本>.tgz`，随后 `:271-282` 用宿主自带 pnpm 执行 `pnpm add <该 tgz>`；`:635-655` 读安装目录 `package.json` 校验版本。
4. 因此安装结果只有两处落盘：`profiles\desktop\node_modules\dsh-database`（pnpm 解包，实际被加载的代码）和 `plugin-inbox` 里的 tgz 副本（供 pnpm 以内容唯一路径建链）。没有别的拷贝动作，也没有写注册表/系统目录。

`--no-exe` 使流程跳过 EXE/ZIP 打包，所以一次 install 既不会生成安装器，也不会生成 `win-unpacked`。本机实测：`G:\ai\DSH\dist\win-unpacked`、`G:\ai\DSH\plugin-installer\dist\win-unpacked`、`G:\ai\DSH\dsh-database\dist\win-unpacked`、`D:\install\deepseek herness\win-unpacked` 四处均不存在；两个仓库的 `.ps1/.mjs/.json/.md` 里也没有 `win-unpacked` 字样。`G:\ai\DSH\dist` 现存的是 9 月的旧安装器产物（`DSH-Plugins-Setup*.exe`、`dsh-remote-exec`、`dsh-better-sidebar`），与本次数据库安装无关。

本次 02:18 运行的实际片段（`.pack/logs/2cfcf37c-…/build.log`）：

```
[database:prepare] > dsh-database@0.1.0-alpha.12.198 build
[gen-database-css] embedded 205467 bytes from 267 slices
[INSTALL-TARGET] DeepSeek Harness (desktop)
[INSTALL-PROFILE] C:\Users\Administrator\.dsh\profiles\desktop
[VERIFY-OK] installed version 0.1.0-alpha.12.198 as dsh-database
[INSTALL-OK] dsh-database 0.1.0-alpha.12.198 installed
```

### 为什么包里没有 style.css

`package.json` 的 `files` 没有直接列出客户端 `.css`；样式由 `src/client/style-css.ts`（由 `scripts/gen-database-css.cjs` 生成）以字符串形式编进 `lib/client.js`，由客户端注入 `<style>`。判断某条 CSS 修复是否在包里，正确做法是检索 `lib/client.js` 里的内嵌 CSS，而不是去包里找客户端 `style.css`——找不到是正常的，不代表包坏了。

但 `files` 包含 `lib/preview` 目录，构建生成的 `lib/preview/preview.css` 会随目录进入发布包，并由 `src/serve.ts` 和 standalone 路由实际提供。它是独立发布资源，排障时应检查该路径，不能与内嵌的客户端样式混为一谈。

注意产物里的字面量经过 esbuild 的 ASCII 转义（中文与 `\uXXXX` 序列），直接量字节数会偏大：198 版字面量 227486 字节，而构建日志同一份 CSS 的生成值为 205467 字节 / 267 slices。核对修复项时按选择器原文检索即可（ASCII 选择器不受转义影响）；需要比对字节数与哈希时，先把 `\uXXXX` 反转义成真实字符再计算。
