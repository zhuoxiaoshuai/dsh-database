# pg-cursor 依赖核验与 PostgreSQL 流式读取决策（2026-12-21）

> 性质：只读核验，未修改 `package.json` / `package-lock.json`，未安装依赖。
> 数据来源：本机 `npm view pg-cursor@2.22.1 ...` 实际输出（registry：`registry.npmmirror.com`）。

## 一、核验结果

| 项目 | 结果 | 判断 |
| --- | --- | --- |
| 版本 | `2.22.1` | 精确锁定候选版本 |
| 许可证 | MIT | 可用 |
| 直接依赖 | 无 | 无传递依赖扩散 |
| peerDependencies | `pg: ^8` | 当前 `pg@8.23.1` 满足范围 |
| engines | 未声明 | 不额外限制 Node 版本 |
| 安装脚本 / 原生编译 | 仅有 `test: mocha`，无 `install` / `postinstall` / `gypfile` / `binary` | 纯 JS |
| 包体 | 5 个文件，解包 `10,322 B` | 体积可忽略 |
| 最近发布 | `2026-09-30T15:40:09.268Z` | 仍在维护 |
| 打包影响 | 新增一个纯 JS 运行时依赖；`postgresql/driver.mjs` 内动态 `import('pg-cursor')` 即可，不影响 Host 主包边界 | 需同步评估 `test:package-closure` 文件数与体积 |

## 二、决策

- 本轮（架构收敛与运行时归并）**不引入 `pg-cursor`**，`package.json` 与锁文件保持不变。
- 当前 PostgreSQL 人工读取仍由 `pg` 全量缓冲后按 `MANUAL_READ_MAX_BYTES` 截断；已知限制保留在 `docs/datasource/postgresql.md`。
- 若后续批准引入，按独立任务实施：
  1. `postgresql/driver.mjs` 的 `executeManual()` / `runSelect()` 用游标逐行读取，复用共享 `appendManualRow` 字节预算、字段数上限与取消关闭 cursor；
  2. 补大结果提前停止、取消关闭 cursor、单行写入路径不变的单元与受控集成测试；
  3. 更新 `docs/datasource/postgresql.md` 删除“全量内存”限制；
  4. 运行 `npm run test:package-closure`、`npm run build`、`npm test`。

## 三、未验证项

- `pg-cursor` 未安装、未实连 PostgreSQL；L5 真实库验收为 `NOT_RUN`（无实例环境变量）。
- 打包闭包增量未实测（因未引入依赖）。