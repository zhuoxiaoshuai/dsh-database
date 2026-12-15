/**
 * 工作集声明：把已保存连接登记成目标，让工作集在确认方案时能按连接核对。
 *
 * 连接是全局保存的，会话只决定工作台布局，所以目标清单不依赖会话。
 */
import type { Context } from '@deepseek-ai/cordis'
import { effectWorksetDeclaration, type WorksetInstanceLike } from 'dsh-plugin-kit/workset'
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
    order: 10,
    tools: [...options.tools],
    instanceArg: 'connectionId',
    instances: () => worksetTargets(options.connections()),
  }, 'database: workset declaration')
}
