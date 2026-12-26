export const oracleQuote = value => '"' + String(value).replaceAll('"', '""') + '"'
export const oracleLimitClause = (limit, offset = 0) => `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`
export const oracleWritableObjectStatement = (schema, name) => ({ sql: "SELECT object_type FROM all_objects WHERE owner=:1 AND object_name=:2 AND object_type IN ('TABLE','VIEW','MATERIALIZED VIEW','SYNONYM') FETCH FIRST 1 ROWS ONLY", params: [schema, name] })
export const ORACLE_MAX_IDENTIFIER_BYTES = 128
/** Oracle 多行插入统一写成 INSERT ALL，每行一组 INTO … VALUES；调用方负责绑定参数顺序与 100 行上限。 */
export const oracleBatchInsert = (target, keys, rows, quote) =>
  `INSERT ALL\n${rows.map(row => `  INTO ${target} (${keys.map(quote).join(', ')}) VALUES (${row.join(', ')})`).join('\n')}\nSELECT 1 FROM DUAL`

/** 只共享可见 WITH 的遍历；授权和经验解析各自决定标识符规范化。 */
export function visibleOracleCtes(node, normalize) {
  const names = new Set()
  const collect = current => {
    if (current.constructor.name === 'Subquery_factoring_clauseContext') {
      const name = current.children?.find(child => child.constructor.name === 'Query_nameContext')
      if (name) names.add(normalize(name.getText()))
      return
    }
    for (const child of current.children || []) collect(child)
  }
  for (let ancestor = node.parentCtx; ancestor; ancestor = ancestor.parentCtx) {
    for (const child of ancestor.children || []) if (child.constructor.name === 'With_clauseContext') collect(child)
  }
  return names
}
