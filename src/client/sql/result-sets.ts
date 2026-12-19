import type { SqlStep } from '../../shared/sql-batch.ts'

export type ArchivedResultSet = { id: string; label: string; steps: SqlStep[]; owner?: string }

export const SQL_RESULT_SET_LIMIT = 10

export function archiveResultSet(
  sets: ArchivedResultSet[],
  steps: SqlStep[],
  label: string,
  id: string,
  limit = SQL_RESULT_SET_LIMIT,
  owner?: string,
): ArchivedResultSet[] {
  if (!steps.length) return sets
  return [...sets, { id, label, steps, ...(owner ? { owner } : {}) }].slice(-limit)
}
