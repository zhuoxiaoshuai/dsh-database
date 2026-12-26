import type { Dialect } from './workbench.ts'

/** 单个 SQL 脚本文件上限：客户端读取前校验，预检前阻断。 */
export const SQL_SCRIPT_MAX_BYTES = 8 * 1024 * 1024

export type SqlScriptUnitKind = 'read' | 'write' | 'ddl' | 'other'

/** 预检识别出的一个执行单元（与宿主逐条执行时的 steps 对齐）。 */
export interface SqlScriptUnit {
  index: number
  /** 1 起始的源文件行号。 */
  line: number
  sql: string
  kind: SqlScriptUnitKind
}

export interface SqlScriptIssue {
  code: 'unclosed' | 'sqlplus' | 'substitution' | 'meta' | 'copy-stdin' | 'readonly'
  /** 1 起始行号；只读锁等整脚本级问题为 0。 */
  line: number
  /** 出问题的原文片段（用于标题行内联展示）。 */
  text: string
  message: string
}

export interface SqlScriptPlan {
  dialect: Dialect
  /** 规范化后的执行文本（仅 MySQL 族 DELIMITER 改写时与原文不同；行号保持一致）。 */
  sql: string
  units: SqlScriptUnit[]
  counts: { units: number; read: number; write: number; ddl: number }
  issues: SqlScriptIssue[]
  warnings: string[]
  /** 预检结论（底栏 lead）。 */
  lead: string
  /** 是否整段回退给驱动程序执行。 */
  fallback: boolean
  /** Oracle 族提交方式：unit = 每个执行单元提交，whole = 整段提交。 */
  transaction: 'unit' | 'whole'
}

export interface SqlScriptPlanInput {
  sql: string
  schema?: string
}

export type SqlScriptPlanReply = SqlScriptPlan