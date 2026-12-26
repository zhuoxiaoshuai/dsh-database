import { sqlDriverCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { canonicalizeOracleTemporal, classifyOracleTemporal, oracleTemporalExpression } from '../../../shared/oracle-temporal.mjs'
import { ORACLE_MAX_IDENTIFIER_BYTES, oracleBatchInsert, oracleLimitClause, oracleQuote, oracleWritableObjectStatement } from '../oracle/sql-shared.mjs'
export function columnCapabilities(column={}) {
  const ordinary=/^(?:NUMBER|NUMERIC|DECIMAL|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|INTEGER|CHAR|NCHAR|VARCHAR2?|NVARCHAR2|DATE|TIMESTAMP)(?:\b|\()/i.test(String(column.type||''))
  return {writable:ordinary && !/generated|virtual|hidden|unverified/i.test(column.extra || ''),comparable:ordinary,sortable:ordinary,filters:ordinary?['eq','ne','gt','lt','gte','lte','contains','null']:['null'],reason:ordinary?'':'此字段类型暂不支持编辑。'}
}
function bindValue(column,value,placeholder) {
  if(value!==null && typeof value!=='string')throw new Error('OceanBase 字段值须为字符串或 NULL。')
  if(!columnCapabilities(column).writable)throw new Error('OceanBase 首版不支持此字段类型写入。')
  if(value===null)return {value,expression:placeholder}
  const temporal=classifyOracleTemporal(column)
  return temporal?{value:canonicalizeOracleTemporal(column,value),expression:oracleTemporalExpression(temporal,placeholder)}:{value,expression:placeholder}
}
export const sql=Object.freeze({
  id:'oceanbase-oracle', ...sqlDriverCapabilities('oceanbase-oracle'), quote:oracleQuote,bindPlaceholder:()=>'?',supportsLobWrite:false,columnCapabilities,
  limitClause: oracleLimitClause,
  batchInsert: oracleBatchInsert,
  // OB Oracle 的 INSERT ALL 受租户/版本影响，失败时同一事务内改用单行 INSERT 逐行提交批内数据。
  batchInsertFallback: true,
  equality:(left,placeholder)=>`${left}=${placeholder}`,
  writableObjectStatement: oracleWritableObjectStatement,
  maxIdentifierBytes: ORACLE_MAX_IDENTIFIER_BYTES, bindValue,
  filterBind(column,value,placeholder,operator){
    if(!columnCapabilities(column).filters.includes(operator))throw new Error('此字段类型不支持筛选。')
    return operator==='contains'?{value,expression:placeholder}:bindValue(column,value,placeholder)
  },
})
