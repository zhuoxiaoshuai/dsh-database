import { snippetCompletion, type Completion } from '@codemirror/autocomplete'

export type SqlSnippetTemplate = {
  prefix: string
  template: string
}

/** SQL 片段模板；${} 为按 Tab 切换的占位字段。 */
export const SQL_SNIPPET_TEMPLATES: readonly SqlSnippetTemplate[] = [
  { prefix: 'sel', template: 'SELECT ${} FROM ${} WHERE ${}' },
  { prefix: 'ins', template: 'INSERT INTO ${} (${})\nVALUES (${})' },
  { prefix: 'upd', template: 'UPDATE ${} SET ${} WHERE ${}' },
  { prefix: 'del', template: 'DELETE FROM ${} WHERE ${}' },
  { prefix: 'join', template: 'JOIN ${} ON ${}' },
  { prefix: 'lj', template: 'LEFT JOIN ${} ON ${}' },
  { prefix: 'cte', template: 'WITH ${} AS (\n  ${}\n)\nSELECT ${} FROM ${}' },
  { prefix: 'case', template: 'CASE WHEN ${} THEN ${} ELSE ${} END' },
]

/** 按输入前缀返回 SQL 片段候选；大小写不敏感，空输入不展示。 */
export function sqlSnippetCompletions(query: string): Completion[] {
  const prefix = query.trim().toLowerCase()
  if (!prefix) return []
  return SQL_SNIPPET_TEMPLATES
    .filter(item => item.prefix.startsWith(prefix))
    .map(item => snippetCompletion(item.template, {
      label: item.prefix,
      type: 'snippet',
      detail: 'SQL 模板',
      boost: -1,
    }))
}