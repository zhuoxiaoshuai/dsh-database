/** Display-only projections for tool titles and query suggestions. */
export function clipName(value: unknown, max = 40): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) + '…' : text
}

export function queryDraft(sql?: string): Record<string, unknown> | undefined {
  return sql?.trim() ? { kind: 'query', sql } : undefined
}
