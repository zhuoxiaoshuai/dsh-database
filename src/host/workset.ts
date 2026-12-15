/**
 * 工作集声明：把已保存连接登记成目标，让工作集在确认方案时能按连接核对。
 *
 * 连接是全局保存的，会话只决定工作台布局，所以目标清单不依赖会话。
 */
import type { Context } from '@deepseek-ai/cordis'
import { effectWorksetDeclaration, type WorksetFieldLike, type WorksetInstanceLike } from 'dsh-plugin-kit/host'
import type { Connection } from '../shared/workbench.ts'

export const DATABASE_PLUGIN = 'dsh-database'

/** 连接 → 工作集目标；环境标签只用于展示与过滤。 */
export function worksetTargets(connections: readonly Connection[]): WorksetInstanceLike[] {
  return connections.map(connection => ({
    id: connection.id,
    label: connection.name,
    environment: connection.environment,
    kind: connection.dialect,
  }))
}

/**
 * 方案里的业务参数。
 *
 * `schema` / `limit` 是 database_execute_sql 与 database_catalog 的真实参数，参与 PARAM_MISMATCH。
 * `publish` / `brief` 只是方案期约定：当前工具没有同名参数（发布口径由 purpose 决定），
 * 所以不绑定 `arg`、也不注入提示词，避免模型把不存在的参数传给工具。
 */
export const DATABASE_WORKSET_FIELDS: readonly WorksetFieldLike[] = [
  { key: 'schema', label: 'Schema', type: 'text', description: '默认 schema；MySQL 当前库 / Oracle 登录用户可省略。', placeholder: 'public', arg: 'schema', order: 1 },
  { key: 'limit', label: '查询行数', type: 'number', description: '查询结果行数上限。', min: 1, max: 10000, default: 200, arg: 'limit', order: 2 },
  { key: 'publish', label: '结果发布', type: 'select', description: '结果发布到工作台还是只回模型。', options: [{ value: 'workbench', label: '工作台' }, { value: 'model', label: '只回模型' }], default: 'workbench', expose: 'none', order: 3 },
  { key: 'brief', label: '结构摘要', type: 'switch', description: '表结构只回摘要还是完整结构。', default: true, expose: 'none', order: 4 },
]

export interface DatabaseWorksetOptions {
  /** 本插件注册的工具名；工作集只对这些调用做核对。 */
  readonly tools: readonly string[]
  /** 已保存连接的现取清单，连接增删后无需重启。 */
  readonly connections: () => readonly Connection[]
}

export function registerDatabaseWorkset(ctx: Context, options: DatabaseWorksetOptions): void {
  effectWorksetDeclaration(ctx, {
    plugin: DATABASE_PLUGIN,
    group: '数据',
    label: '数据库',
    category: '数据',
    order: 30,
    tools: [...options.tools],
    instanceArg: 'connectionId',
    instances: () => worksetTargets(options.connections()),
    fields: DATABASE_WORKSET_FIELDS,
  }, 'database: workset declaration')
}
