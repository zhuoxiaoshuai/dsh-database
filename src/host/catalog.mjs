import { getDataSource } from './data-sources/sql-registry.mjs'
export { normalizeIndexes, normalizeConstraints, visibleCatalogSql } from './data-sources/catalog-common.mjs'

export function catalogStatement(dialect, input) {
  return getDataSource(dialect).catalog.statement(input)
}

export async function catalog(connection, dialect, input, signal) {
  return getDataSource(dialect).catalog.read(connection, input, signal)
}

/** 共享层：按方言委派表统计；方言未实现时明确报错，不静默返回 0。 */
export async function tableStats(connection, dialect, input, signal) {
  const reader = getDataSource(dialect).catalog.tableStats
  if (typeof reader !== 'function') throw new Error('当前数据源暂不支持表统计。')
  return reader(connection, input, signal)
}
