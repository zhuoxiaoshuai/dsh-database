import { authorizeStatement } from '../query-policy.mjs'
import { canAiWrite } from '../../shared/connection-permission.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../shared/limits.ts'
import { sqlCompletion, classifySqlInterruption } from '../sql-operation.ts'
import type { Result } from '../../shared/workbench.ts'
import { defaultExecutionSchema, executionTargetSchema } from '../../shared/workbench.ts'
import type { StandardTextExecution } from './module-types.ts'

/** SQL-only entry adaptation and Worker proof; other source operations cannot carry them. */
export type SqlTextEntryOptions = { sourceKind: 'sql'; entry?: 'default' | 'query' | 'manual-query' | 'shared-query' | 'explain' | 'knowledge'; input?: Record<string, unknown>; confirmWrite?: (intent: { action: string; target: string; detail?: string }) => Promise<void> }
export type SqlWorkerAuthorization = { kind: string; sql: string; tables: string[]; targets?: { schema: string; name: string }[] }

const READ_ONLY_HEAD = /^\s*(?:\(\s*)?(select|show|describe|desc|explain|help|values|table)\b/i
// select 家族里真正会写盘/加锁的形态：INTO OUTFILE/DUMPFILE、FOR UPDATE/SHARE。
const READ_ONLY_ESCAPES = /\binto\s+(?:out|dump)file\b|\bfor\s+(?:update|share)\b/i

/** 去掉前导注释，只看语句真正的开头；解析失败时按原文返回。 */
function leadingSqlText(sql: string): string {
  let rest = sql.trim()
  while (rest) {
    if (rest.startsWith('--') || rest.startsWith('#')) {
      const eol = rest.search(/\r?\n/)
      if (eol < 0) return ''
      rest = rest.slice(eol).trim()
      continue
    }
    if (rest.startsWith('/*') && !rest.startsWith('/*!') && !rest.startsWith('/*M!')) {
      const end = rest.indexOf('*/')
      if (end < 0) return rest
      rest = rest.slice(end + 2).trim()
      continue
    }
    break
  }
  return rest
}

/** 只有明确的只读形态才判可重试；WITH 等可能承载写语句的形态一律按写入处理。 */
function manualSqlWrites(sql: string): boolean {
  const head = leadingSqlText(sql)
  if (!READ_ONLY_HEAD.test(head)) return true
  return READ_ONLY_ESCAPES.test(head)
}

/** Shared SQL coordination; parsing and execution stay in the dialect Providers and Worker. */
export function createSqlTextExecution(dialect: 'mysql' | 'oracle' | 'oceanbase-oracle'): StandardTextExecution {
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
      if (actor === 'user') {
        if (typeof prepared.text !== 'string' || !prepared.text.trim()) throw new Error('请输入 SQL。')
        // 人工执行按原文下发（README：Human SQL 直接交给驱动，不解析、不设超时）。
        // 目标只认「请求显式给出的库」或「连接按方言推导的默认目标」；服务名永不作为目标下发。
        const declared = typeof prepared.input.schema === 'string' ? prepared.input.schema.trim() : ''
        const schema = executionTargetSchema(binding, declared)
        // 写入判定只按可确定的只读形态收敛：明确只读的语句失败就是"失败"，其余一律按最保守的写入处理，
        // 避免把可能已提交的写入报成可重试。
        return { ...prepared, stage:'authorized', queue:'manual', action:'manual-query',
          input:{...prepared.input, ...(schema ? { schema } : {}), sql:prepared.text, lane:'manual'},
          classifyInterruption:(error,lifecycle)=>classifySqlInterruption(error,{...lifecycle,write:manualSqlWrites(prepared.text)}) }
      }
      const statement = await authorizeStatement(dialect, prepared.text, typeof prepared.input.schema === 'string' ? prepared.input.schema : '')
      if (statement.kind === 'show' && entry === 'shared-query') throw new Error('AI Query 暂不执行 SHOW，请使用对象详情或 SQL 查询页。')
      if (statement.kind === 'write' && actor === 'ai' && !canAiWrite(binding.environment)) throw new Error('只读权限连接不能提交写入。')
      // 开关开启时才有人工闸门：在「确定是写 + 环境可写」之后、下发之前问一次。
      if (statement.kind === 'write' && actor === 'ai' && options?.confirmWrite) {
        const schema = typeof prepared.input.schema === 'string' && prepared.input.schema ? prepared.input.schema : ''
        await options.confirmWrite({
          action: `执行写语句${statement.tables.length > 0 ? `（涉及 ${statement.tables.join('、')}）` : ''}`,
          target: [String(binding.environment ?? 'sit').toUpperCase(), schema ? `schema ${schema}` : ''].filter(Boolean).join(' · '),
          detail: statement.sql.replace(/\s+/g, ' ').slice(0, 160),
        })
      }
      return {...prepared,stage:'authorized',queue:'ai',text:statement.sql,input:{...prepared.input,sql:statement.sql,lane:'query'},
        authorized:{kind:statement.kind,sql:statement.sql,tables:[...statement.tables],...(statement.targets?{targets:statement.targets.map((target: {schema:string;name:string})=>({...target}))}:{})},
        authorization:{kind:statement.kind,tables:[...statement.tables]},
        classifyInterruption:(error,lifecycle)=>classifySqlInterruption(error,{...lifecycle,write:statement.kind==='write'})}
    },
  }
}
