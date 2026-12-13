import type { DataSourceId } from '../../shared/data-sources/types.ts'
import { clientWorkspaceDescriptor, supportedAllDataSources, supportedSqlDataSources } from '../../shared/data-sources/registry.ts'
import { sqlAi } from './sql-ai.ts'
import { registerRedisAiTools } from '../redis-ai-tools.ts'
import { registerKafkaAiTools } from './kafka/ai-tools.ts'
import { registerNacosAiTools } from './nacos/ai-tools.ts'
import type { SourceAiPort } from '../ai-service-ports.ts'
import type { ExecutionStore } from '../execution-store.ts'
import type { RedactionRule } from '../ai-redaction.ts'
import type { AiToolContext } from '../ai-tool-registration.ts'

export interface SourceAiModule {
  sourceId: DataSourceId
  key: string
  register(ctx: AiToolContext, service: SourceAiPort, executions: ExecutionStore,
    validOwner: (id: string) => boolean, redactionRules: () => RedactionRule[]): void
}

const entries: readonly SourceAiModule[] = [
  ...supportedSqlDataSources.map(sourceId => ({ sourceId, ...sqlAi })),
  { sourceId: 'redis', key: 'redis', register: registerRedisAiTools },
  { sourceId: 'kafka', key: 'kafka', register: registerKafkaAiTools },
  { sourceId: 'nacos', key: 'nacos', register: registerNacosAiTools },
]

export function createSourceAiRegistry(modules: readonly SourceAiModule[]) {
  const byId = new Map<DataSourceId, SourceAiModule>()
  if (modules.length !== supportedAllDataSources.length) throw new Error('Host AI 数据源模块声明不完整。')
  for (const module of modules) {
    if (!module || !supportedAllDataSources.includes(module.sourceId) || byId.has(module.sourceId)
      || !module.key || typeof module.register !== 'function') throw new Error(`Host AI 数据源模块不完整或重复：${String(module?.sourceId)}`)
    if ((clientWorkspaceDescriptor(module.sourceId).family === 'sql') !== (module.key === sqlAi.key)) {
      throw new Error(`Host AI 数据源工具组与方言不匹配：${module.sourceId}`)
    }
    byId.set(module.sourceId, module)
  }
  for (const id of supportedAllDataSources) if (!byId.has(id)) throw new Error(`缺少 Host AI 数据源模块：${id}`)
  return Object.freeze({ ids: () => [...byId.keys()], get(id: DataSourceId) {
    const module = byId.get(id)
    if (!module) throw new Error(`不支持此数据源：${id}`)
    return module
  } })
}

export const sourceAiModules = createSourceAiRegistry(entries)
