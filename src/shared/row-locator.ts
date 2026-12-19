export { resolveRowLocatorKeys, resolveUniqueKeys } from './row-locator.mjs'

export type RowLocatorKey = {
  kind: 'primary' | 'unique'
  name?: string
  columns: string[]
}