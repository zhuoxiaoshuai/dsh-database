import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import type { Connection, Dialect } from '../../../shared/workbench.ts'

/**
 * 连接行第二行的类型标签：类型名的短写法（≤10 字）+ 品牌色，不再带 IP / 端口 / 库名。
 * 地址与库名仍在名称、连接表单和悬停 title 里，行内重复一遍会把名称抢掉。
 */
const TYPE_LABELS: Record<Dialect, string> = {
  mysql: 'MySQL',
  postgresql: 'PostgreSQL',
  sqlite: 'SQLite',
  sqlserver: 'SQL Server',
  oracle: 'Oracle',
  'oceanbase-mysql': 'OceanBase',
  'oceanbase-oracle': 'OceanBase',
  redis: 'Redis',
  kafka: 'Kafka',
  nacos: 'Nacos',
}
/** 行内类型名上限（用户 2026-12-12 裁决）：十个字以内，够认类型又不抢名称。 */
export const TYPE_LABEL_MAX = 10

export interface ConnectionTypeTag {
  /** 行内展示的类型短名，统一浅绿（`style.css` 的 `.db-tree-conn-type`）。 */
  code: string
  /** 悬停 / 无障碍用的完整类型名（OceanBase 会区分 MySQL / Oracle 模式）。 */
  label: string
}

export function connectionTypeTag(item: Pick<Connection, 'dialect'>): ConnectionTypeTag {
  const label = clientWorkspaceDescriptor(item.dialect).displayName
  return { code: TYPE_LABELS[item.dialect] || label.slice(0, TYPE_LABEL_MAX), label }
}
