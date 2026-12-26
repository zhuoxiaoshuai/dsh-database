import type { CatalogResult } from '../shared/workbench.ts'

export type IndexSummary = { name: string; type: string; unique: string; columns: string; columnNames: string[] }

export function indexRowsFromCatalog(detail: CatalogResult | undefined): IndexSummary[] {
  return (detail?.indexes?.values || []).map(item => {
    const columnNames = Array.isArray(item.columns) ? item.columns.map(String) : []
    return {
      name: item.name,
      type: item.type,
      unique: item.unique ? 'YES' : 'NO',
      columns: columnNames.join(', '),
      columnNames,
    }
  })
}
