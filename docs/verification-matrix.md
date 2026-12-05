# 真实环境验证矩阵

> 规则：每格写「最近验证日期 + 结论 + 证据」。没跑就是 `NOT_RUN`，不留空，也不拿受控测试冒充真实环境。
> 本轮（2026-12-05）只完成了单元测试与架构门禁的子集，真实库与桌面端一律 `NOT_RUN`。

| 数据源 | 单元/契约测试 | 受控集成（fixture/模拟器） | 真实库 | 发布包（npm pack） | 安装版 Desktop | AI 链路 |
| --- | --- | --- | --- | --- | --- | --- |
| MySQL | 子集通过（2026-12-05，`test/sql-execution`、`query-policy`） | NOT_RUN（本轮未跑 `test:mysql`） | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Oracle | 子集通过（2026-12-05，策略/执行相关） | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| OceanBase Oracle | 未纳入本轮子集 | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Redis | 未纳入本轮子集 | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Kafka | 未纳入本轮子集 | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Nacos | 未纳入本轮子集 | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |

## 发布前门槛（建议写进 README 开发段）

1. 至少 1 个 SQL 真实源 + 1 个非 SQL 真实源冒烟，并把日期写回本表。
2. `npm pack` 产物装进隔离 profile，起页面并打开一个连接（证据：截图或命令输出路径）。
3. 桌面端重装 tgz 冒烟（`verify:install`）。

## 已知未覆盖（沿用 docs 内既有 `NOT_RUN` 记录）

- OB 3.2 实连（`docs/datasource/oceanbase-oracle.md`）。
- Nacos 真实 2.4.3 实例的写操作与监听者。
- Kafka SIT 发布/修复的真实 broker 行为。
- AI 模型链路的端到端（工具调用 → 回执 → 结果归属）。
