/** On-demand call guides. Keep these out of tool schemas so they are not resident each turn. */
import { AI_EXECUTE_MAX_STATEMENTS, DEFAULT_QUERY_ROW_LIMIT } from '../shared/limits.ts'

export const DATABASE_GUIDE_TOPICS = [
  'workflow',
  'database_status',
  'database_import_connections',
  'database_catalog',
  'database_execute_sql',
  'database_templates',
] as const

export type DatabaseGuideTopic = typeof DATABASE_GUIDE_TOPICS[number]

const GUIDES: Record<DatabaseGuideTopic, { args: string; guide: string }> = {
  workflow: {
    args: 'topic=workflow',
    guide: '用户说当前 SQL、这个 SQL、看一下数据库 SQL 时，调用 database_execute_sql 传 action=read。结构用 database_catalog。查数或改数同一工具传入 sql。经验库用 database_templates 查询（只读）。SIT 的 DML/DDL 直接执行、不弹审批；UAT/PVT 对 AI 只读。',
  },
  database_status: {
    args: 'topic? 省略或工具名或 workflow',
    guide: '省略 topic：返回已登录 SQL 连接。当前 SQL、这个 SQL、看数据库 SQL 用 database_execute_sql action=read。传工具名或 workflow：只返回那一节。无连接时请用户登录，或先 database_import_connections。Redis / Kafka / Nacos 用各自的 *_status。',
  },
  database_import_connections: {
    args: 'connections[]: name,dialect,host,port,database,oracleMode,username,environment,brokers,redisMode,sentinelMaster',
    guide: '只登记不登录、不收密码。最小字段：mysql/oracle/oceanbase-oracle 用 host+port（oracle 另需 oracleMode=service|sid，OceanBase Oracle 可加 tenant）；redis 用 host+port（sentinel 另需 sentinelMaster，cluster 的 database 为 0）；kafka 用 brokers[]。Nacos 不在导入范围。environment 缺省按 sit 处理，返回体会回显最终值。去重：方言+主机+端口+用户名，有库名再比库名。已存在则跳过，单次最多 50 条。用户稍后在工作台补密码登录。',
  },
  database_catalog: {
    args: 'connectionId, generation, kind=schemas|tables|table, schema?, table?, search?, offset?',
    guide: '不要用 database_execute_sql 查 information_schema 或 SHOW TABLES。kind=schemas：库及表/视图数量，分页用 offset。kind=tables：MySQL 可省略 schema 用当前库；search 可空；行数是估算。kind=table：必须有 table。读不到的部分 status=unavailable，不要当成空。',
  },
  database_execute_sql: {
    args: 'connectionId?, generation?, schema?, sql?, action=read?, scope=sql|tabs, publish?=workbench|model, limit?, taskId?, expect?',
    guide: `用户说当前 SQL、这个 SQL、看一下数据库 SQL 时只传 action=read；要看查询页各页签（activeQuery/aiQuery）用 action=read 且 scope=tabs。有 sql：执行，同时带 action=read 也执行，含 EXPLAIN。列库列表结构用 database_catalog，不要 SHOW TABLES。分号分隔最多 ${AI_EXECUTE_MAX_STATEMENTS} 条，顺序执行，首错停止。SIT 回原值（每条最多 ${DEFAULT_QUERY_ROW_LIMIT} 行）；写入直接执行、不审批；UAT/PVT 只读；不可逆危险操作硬拦。publish=model 只回给模型、不覆盖结果网格；publish=workbench 发布到工作台；语句总会真实执行，这不是预演。未传时仅单条 COUNT/EXISTS/SELECT 1 视为验证。禁止 FOR UPDATE。expect：{rowCount?, firstRow?:{列:值}}，回执 verdict=pass/fail/unknown；判不了为 unknown。`,
  },
  database_templates: {
    args: 'action=libraries|search|get|cluster；search 可选 query/dialect/connectionId；get 必填 id',
    guide: '经验库只读，不会执行语句，也不能保存或修改。libraries：列出有经验的连接和待整理数量。search：按 query 和 dialect 查已发布条目，只返回标题、说明、标签、操作类型、表和风险，不含原文。get：按 id 取原文，仍须通过当前连接策略。cluster：按结构分组，便于人判断重复。需要保存或整理经验时，提示用户到该连接的经验页操作。Nacos 没有经验库。',
  },
}

const ALIASES: Record<string, DatabaseGuideTopic> = {
  database_list_connections: 'database_status',
  database_list_schemas: 'database_catalog',
  database_search_tables: 'database_catalog',
  database_describe_table: 'database_catalog',
  database_query_readonly: 'database_execute_sql',
  database_explain_plan: 'database_execute_sql',
  database_search_templates: 'database_templates',
  database_get_template: 'database_templates',
  database_read_collab: 'database_execute_sql',
}

export type DatabaseGuideEntry = { topic: DatabaseGuideTopic; args: string; guide: string; alias?: string }

export function databaseGuideTopics(): string[] {
  return [...DATABASE_GUIDE_TOPICS]
}

export function lookupDatabaseGuide(topic: unknown): DatabaseGuideEntry | undefined {
  if (typeof topic !== 'string' || !topic.trim()) return
  const key = topic.trim()
  const canonical = (DATABASE_GUIDE_TOPICS as readonly string[]).includes(key) ? key as DatabaseGuideTopic : ALIASES[key]
  if (!canonical) return
  const found = GUIDES[canonical]
  return { topic: canonical, args: found.args, guide: found.guide, ...(canonical === key ? {} : { alias: key }) }
}
