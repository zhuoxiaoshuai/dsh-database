/** Metadata limits shared by knowledge storage and tidy proposals. */
export const KNOWLEDGE_TEXT_MAX_LENGTH = 240
const TAG_MAX_LENGTH = 32
const TAG_COUNT_LIMIT = 12

export function normalizeKnowledgeTags(value: unknown, fallback: readonly string[] = []): string[] {
  const source = Array.isArray(value) ? value : fallback
  return [...new Set(source.filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.trim().slice(0, TAG_MAX_LENGTH)))].slice(0, TAG_COUNT_LIMIT)
}
