# Nacos 服务实例上下线

## 背景

服务发现页（服务详情）当前只能看：`NamingService` 只有 `read`，宿主写分支只接受配置的
`create/update/delete`，worker 也只把 `nacos-write` 路由给配置服务。实例行的「启用」列是只读的文字，
运维想临时摘流量必须回 Nacos 控制台。

目标：在服务详情的实例表上直接下线 / 上线实例，语义与 Nacos 控制台一致（改 `enabled`，不删实例），
并且保留现有的审计、环境与并发语义。

## 接口

Nacos 1.x 命名接口，2.x 仍保留，参数与 `ephemeral` 的注册态一致才不会报错：

```
PUT /v1/ns/instance
  namespaceId, groupName, serviceName=group@@name, clusterName,
  ip, port, ephemeral, enabled, weight?
```

成功回执是纯文本 `ok`（不是 JSON），因此请求带 `text: true`，回执不等于 `ok` 按 `conflict` 处理，
提示刷新核对而不是当作成功。

## 分层改动

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 命名服务 | `host/data-sources/nacos/naming-service.mjs` | 新增 `write(input, signal)`：校验目标与 `enabled`，拼上面这条 PUT，回执校验 |
| Worker | `host/nacos-worker.mjs` | 新增 `nacos-instance-write` 路由到 `naming.write` |
| 宿主 | `host/nacos-service.ts` | 写分支接受 `nacos-instance-write`：参数规范化 + `runOperation` 记录 + AI 仅 SIT |
| 客户端 | `client/nacos/workspace.tsx` | 服务详情实例表加「操作」列（下线 / 上线），确认后调用并刷新 |

## 语义与约束

- **不删实例**：只切 `enabled`。删除实例仍是 Nacos 控制台的事，避免误删掉注册数据。
- **临时实例**：`ephemeral=true` 由客户端心跳维护，下线后如果客户端继续心跳，状态可能被覆盖；
  确认框里明确写出这一点，不做静默处理。
- **持久实例**：`ephemeral=false` 写入注册中心，状态保留。
- **审计**：沿用 `runOperation`，operation 记 `nacos_instance_offline` / `nacos_instance_online`，
  title 形如 `下线 DEFAULT_GROUP/order-service 10.0.0.8:8080`，进执行历史与 AI 记录同一套。
- **环境**：人工在任意环境可操作；AI 仅 SIT（与配置写入一致）。
- **失败语义**：派发后回执缺失记 `unknown`，提示刷新实例列表核对，不自动重试；派发前的校验失败
  记 `effect: none`，UI 直接显示错误。
- **不需要 preview token**：与配置写入不同，实例操作没有内容 diff，确认动作本身就在 UI 完成；
  重复提交的后果是同值覆盖（幂等），不引入两阶段签名。

## 验收

- 单测：`test/nacos-instance-toggle.test.mjs` 覆盖 PUT 形态、回执失败、参数校验。
- 手工：服务详情实例行点击「下线」→ 确认 → 列表刷新后「启用」变「已停用」，按钮变「上线」；
  再点「上线」恢复。执行历史出现对应记录。
