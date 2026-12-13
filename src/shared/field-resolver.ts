type FieldResolution<Field> =
  | { status: 'matched'; field: Field }
  | { status: 'ambiguous' }
  | { status: 'missing' }

/** Resolve raw names first. Only a unique normalized candidate is eligible as a fallback. */
export function createFieldResolver<Field>(
  fields: readonly Field[],
  nameOf: (field: Field) => string,
  normalize: (name: string) => string,
) {
  const exact = new Map<string, { status: 'matched'; field: Field }>()
  const normalized = new Map<string, FieldResolution<Field>>()
  for (const field of fields) {
    const name = nameOf(field)
    const key = normalize(name)
    const match = { status: 'matched' as const, field }
    exact.set(name, match)
    normalized.set(key, normalized.has(key) ? { status: 'ambiguous' } : match)
  }
  return {
    getExact: (name: string): Field | undefined => exact.get(name)?.field,
    resolve: (name: string): FieldResolution<Field> =>
      exact.get(name) ?? normalized.get(normalize(name)) ?? { status: 'missing' },
  }
}
