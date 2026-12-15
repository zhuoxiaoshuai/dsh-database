import { authorizeStatement } from '../query-policy.mjs'
import { canAiWrite, isConnectionReadOnly } from '../../shared/connection-permission.ts'
import { sqlTextWrites } from '../../shared/sql-text.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../shared/limits.ts'
import { writeDenied } from '../write-approval.ts'
import { tableLockVerdict } from '../../shared/sql-locks.ts'
import { sqlCompletion, classifySqlInterruption } from '../sql-operation.ts'
import { enumerateStatements, skipRegion } from '../../shared/sql-lex.ts'
import { classify, riskOf } from './template-common.ts'
import type { Result } from '../../shared/workbench.ts'
import type { WriteIntent } from '../write-approval.ts'
import { defaultExecutionSchema, executionTargetSchema } from '../../shared/workbench.ts'
import type { StandardTextExecution } from './module-types.ts'
import type { SqlDataSourceId } from '../../shared/data-sources/types.ts'

/** SQL-only entry adaptation and Worker proof; other source operations cannot carry them. */
export type SqlTextEntryOptions = { sourceKind: 'sql'; entry?: 'default' | 'query' | 'manual-query' | 'shared-query' | 'explain' | 'knowledge'; input?: Record<string, unknown>; confirmWrite?: (intent: WriteIntent) => Promise<void> }
export type SqlWorkerAuthorization = { kind: string; sql: string; tables: string[]; targets?: { schema: string; name: string }[] }

type SqlDialect = SqlDataSourceId

/** 去掉注释与字符串后判断是否出现顶层 WHERE，避免把字面量里的 where 当成条件。 */
function hasWhereClause(sql: string, dialect: SqlDialect): boolean {
  let visible = ''
  for (let index = 0; index < sql.length;) {
    const region = skipRegion(sql, index, dialect)
    if (region.kind !== null) {
      visible += ' '.repeat(Math.max(1, region.index - index))
      index = Math.max(region.index, index + 1)
      continue
    }
    visible += sql[index]
    index += 1
  }
  return /\bwhere\b/i.test(visible)
}

/**
 * 审批文案里的危险原因。语句分类沿用 template-common 的 classify/riskOf，
 * 这里只把分类结果翻译成人话，不另造一套风险判定。
 */
export function describeSqlWriteRisk(sql: string, dialect: SqlDialect): string[] {
  const reasons: string[] = []
  for (const statement of enumerateStatements(sql, dialect)) {
    const text = statement.sql.trim()
    if (!text) continue
    const operation = classify(text)
    if (operation === 'drop') reasons.push('DROP 会删除数据库对象，操作不可回滚')
    else if (operation === 'truncate') reasons.push('TRUNCATE 会清空整表数据，通常不可回滚')
    else if (operation === 'alter') reasons.push('ALTER 会变更表结构，可能锁表或丢失数据')
    else if (operation === 'update' || operation === 'delete') {
      reasons.push(`${operation.toUpperCase()} 会修改数据`)
      if (!hasWhereClause(text, dialect)) reasons.push(`${operation.toUpperCase()} 缺少 WHERE 条件，可能影响整表`)
    } else if (operation === 'insert' || operation === 'replace' || operation === 'merge') {
      reasons.push(`${operation.toUpperCase()} 会写入数据`)
    } else if (riskOf(operation) === 'ddl') reasons.push(`${operation.toUpperCase()} 会变更数据库对象`)
    else if (riskOf(operation) === 'unknown') reasons.push('语句未能完全解析，按写入处理')
  }
  return [...new Set(reasons)]
}

/** Shared SQL coordination; parsing and execution stay in the dialect Providers and Worker. */
export function createSqlTextExecution(dialect: SqlDataSourceId): StandardTextExecution {
  return {
    mode: 'standard-text',
    normalizeContext(raw, binding) {
      if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw)
        || Object.keys(raw).some(key => key !== 'schema')
        || ('schema' in raw && typeof raw.schema !== 'string'))) throw new Error('SQL 执行目标无效。')
      // 这里只做归一：显式给出（含空串）原样保留，完全未给才推导默认值。
      // 真正的目标决策在 authorize 里统一走 executionTargetSchema。
      return { schema: (raw as { schema?: string } | undefined)?.schema ?? defaultExecutionSchema(binding) }
    },
    prepareText(text, context, rawOptions) {
      const options = rawOptions as SqlTextEntryOptions | undefined
      if (options && options.sourceKind !== 'sql') throw new Error('SQL 文本执行入口无效。')
      const entry = options?.entry ?? 'default'
      if (!['default', 'query', 'manual-query', 'shared-query', 'explain', 'knowledge'].includes(entry)) throw new Error('SQL 文本执行入口无效。')
      const manual = entry === 'default' || entry === 'manual-query' || entry === 'knowledge'
      const input = options?.input ? { ...options.input } : { sql: text, schema: context.schema, limit: DEFAULT_QUERY_PAGE_SIZE }
      return { stage: 'prepared', sourceKind: 'sql', entry, action: manual ? 'manual-query' : 'query', text: text as string, input,
        record: entry === 'knowledge' || entry === 'shared-query' || entry === 'explain' ? 'operation' : 'none',
        operation: entry === 'explain' ? 'database_explain_plan' : 'database_execute_sql', title: '执行当前 SQL',
        summarize: result => sqlCompletion(result as unknown as Result, result.affectedRows !== undefined ? 'write' : 'select').conclusion,
        classifyInterruption: classifySqlInterruption, completedResultIsDefinitive: true }
    },
    async authorize(prepared, actor, binding, rawOptions) {
      const options = rawOptions as SqlTextEntryOptions | undefined
      if (options && options.sourceKind !== 'sql') throw new Error('SQL 执行授权无效。')
      const entry = options?.entry ?? 'default'
      if (prepared.sourceKind !== 'sql' || binding.dialect !== dialect || !['user', 'ai'].includes(actor) || prepared.entry !== entry
        || prepared.action !== (entry === 'default' || entry === 'manual-query' || entry === 'knowledge' ? 'manual-query' : 'query')) throw new Error('SQL 执行授权无效。')
      if (['default', 'query', 'manual-query', 'knowledge'].includes(entry) && actor !== 'user') throw new Error('此 SQL 入口仅允许人工调用。')
      // 只读锁优先于环境分级：人工与 AI 的写入都在下发前拒绝，读语句保持可用。
      const readOnly = isConnectionReadOnly(binding.settings)
      if (actor === 'user') {
        if (typeof prepared.text !== 'string' || !prepared.text.trim()) throw new Error('请输入 SQL。')
        if (readOnly && sqlTextWrites(prepared.text, dialect)) throw writeDenied('该连接已开启只读锁，不能提交写入。')
        // 人工执行按原文下发（README：Human SQL 直接交给驱动，不解析、不设超时）。
        // 目标只认「请求显式给出的库」或「连接按方言推导的默认目标」；服务名永不作为目标下发。
        const declared = typeof prepared.input.schema === 'string' ? prepared.input.schema.trim() : ''
        const schema = executionTargetSchema(binding, declared)
        // 写入判定只按可确定的只读形态收敛：明确只读的语句失败就是"失败"，其余一律按最保守的写入处理，
        // 避免把可能已提交的写入报成可重试。
        return { ...prepared, stage:'authorized', queue:'manual', action:'manual-query',
          input:{...prepared.input, ...(schema ? { schema } : {}), sql:prepared.text, lane:'manual'},
          classifyInterruption:(error,lifecycle)=>classifySqlInterruption(error,{...lifecycle,write:sqlTextWrites(prepared.text, dialect)}) }
      }
      const statement = await authorizeStatement(dialect, prepared.text, typeof prepared.input.schema === 'string' ? prepared.input.schema : '')
      if (statement.kind === 'show' && entry === 'shared-query') throw new Error('AI Query 暂不执行 SHOW，请使用对象详情或 SQL 查询页。')
      if (statement.kind === 'write' && actor === 'ai' && !canAiWrite(binding.environment, readOnly)) {
        throw writeDenied(readOnly ? '该连接已开启只读锁，不能提交写入。' : '只读权限连接不能提交写入。')
      }
      // 表级数据锁：AI 执行前按最终目标 schema 判定，命中即拒绝；人工路径不判定。
      // 多语句已在 authorizeStatement 合并为整批授权，tables/kind 即全批并集，任一表命中就整批不下发。
      const tableLocks = binding.settings && 'tableLocks' in binding.settings ? binding.settings.tableLocks : undefined
      if (actor === 'ai' && tableLocks && tableLocks.length > 0) {
        // 配置了数据锁却定位不到目标表：不能当成「没有命中」放行，否则一条无法解析的写语句
        // 就能绕过整组表锁。读语句给不出表名同样拒绝，避免方言解析缺口变成旁路。
        if (statement.tables.length === 0) throw writeDenied('数据锁已启用，但无法确定该语句涉及的表，已拒绝执行。')
        const targetSchema = executionTargetSchema(binding, typeof prepared.input.schema === 'string' ? prepared.input.schema : '')
        const verdict = tableLockVerdict(tableLocks, statement.tables, statement.kind, targetSchema || undefined)
        if (verdict.denied) {
          const table = verdict.table ?? ''
          throw writeDenied(verdict.lock?.action === 'deny'
            ? `数据锁已禁止 AI 访问表 ${table}。`
            : `数据锁已将表 ${table} 设为 AI 只读，写入被拒绝。`)
        }
      }
      // 开关开启时才有人工闸门：在「确定是写 + 环境可写」之后、下发之前问一次。
      if (statement.kind === 'write' && actor === 'ai' && options?.confirmWrite) {
        const schema = typeof prepared.input.schema === 'string' && prepared.input.schema ? prepared.input.schema : ''
        await options.confirmWrite({
          action: `执行写语句${statement.tables.length > 0 ? `（涉及 ${statement.tables.join('、')}）` : ''}`,
          target: [String(binding.environment ?? 'sit').toUpperCase(), schema ? `schema ${schema}` : ''].filter(Boolean).join(' · '),
          sql: statement.sql,
          // AI SQL 不传绑定参数，明确空数组让审批文案写「无」。
          params: [],
          risk: describeSqlWriteRisk(statement.sql, dialect),
          connection: binding.name,
          environment: binding.environment,
          schema,
        })
      }
      return {...prepared,stage:'authorized',queue:'ai',text:statement.sql,input:{...prepared.input,sql:statement.sql,lane:'query'},
        authorized:{kind:statement.kind,sql:statement.sql,tables:[...statement.tables],...(statement.targets?{targets:statement.targets.map((target: {schema:string;name:string})=>({...target}))}:{})},
        authorization:{kind:statement.kind,tables:[...statement.tables]},
        classifyInterruption:(error,lifecycle)=>classifySqlInterruption(error,{...lifecycle,write:statement.kind==='write'})}
    },
  }
}
