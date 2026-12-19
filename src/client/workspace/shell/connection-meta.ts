import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { environmentLabel, normalizeEnvironment } from '../../../shared/workbench.ts'
import type { Connection, Dialect, Environment } from '../../../shared/workbench.ts'

/**
 * 连接行类型短码：与名称、logo 不重复，完整类型名只进 title / 无障碍。
 * 地址与库名仍在名称、连接表单和悬停 title 里，行内重复一遍会把名称抢掉。
 */
const TYPE_CODES: Record<Dialect, string> = {
  mysql: 'MySQL',
  postgresql: 'PG',
  sqlite: 'SQLite',
  sqlserver: 'MSSQL',
  oracle: 'Oracle',
  'oceanbase-mysql': 'OceanBase',
  'oceanbase-oracle': 'OceanBase',
  redis: 'Redis',
  kafka: 'Kafka',
  nacos: 'Nacos',
}
/** 行内类型短码上限：十个字以内，够认类型又不抢名称。 */
export const TYPE_LABEL_MAX = 10

export interface ConnectionTypeTag {
  /** 行内展示的类型短码，中性色（`style.css` 的 `.db-tree-conn-type`）。 */
  code: string
  /** 悬停 / 无障碍用的完整类型名（OceanBase 会区分 MySQL / Oracle 模式）。 */
  label: string
}

export function connectionTypeTag(item: Pick<Connection, 'dialect'>): ConnectionTypeTag {
  const label = clientWorkspaceDescriptor(item.dialect).displayName
  return { code: TYPE_CODES[item.dialect] || label.slice(0, TYPE_LABEL_MAX), label }
}

/** 名称后的环境角标：短码进徽标，完整权限说明进 title（沿用共享的 environmentLabel）。 */
const ENVIRONMENT_CODES: Record<Environment, string> = { sit: 'SIT', uat: 'UAT', pvt: 'PVT', unset: '未设置' }

export interface ConnectionEnvironmentTag {
  kind: Environment
  code: string
  label: string
}

export function connectionEnvironmentTag(item: Pick<Connection, 'environment'>): ConnectionEnvironmentTag {
  const kind = normalizeEnvironment(item.environment)
  return { kind, code: ENVIRONMENT_CODES[kind], label: environmentLabel[kind] }
}
