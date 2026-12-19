import {oracleType} from './oracle-types.mjs'
import { bindExtendedOracleTemporal } from './oracle-temporal.mjs'

/** SQL clipboard export only. Database writes always use driver binds. */
export function oracleLiteral(value:string|null,type:string):string {
  if(value===null)return 'NULL'
  const policy=oracleType({type}),quote=(text:string)=>"'"+text.replaceAll("'","''")+"'"
  if(policy.kind==='number'){if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))throw new Error('数值不是完整原值，不能生成 SQL。');return value}
  if(policy.kind==='float'){
    const family=policy.base
    if(value==='NaN')return family+'_NAN'
    if(/^[+-]?(?:Inf|Infinity)$/i.test(value))return (value[0]==='-'?'-':'')+family+'_INFINITY'
    return `TO_${family}(${quote(value)})`
  }
  if(policy.kind==='temporal'){const bound=bindExtendedOracleTemporal({type},value,':1');return bound.expression.replace(':1',quote(bound.value))}
  if(policy.kind==='interval')return `${/YEAR/.test(type)?'TO_YMINTERVAL':'TO_DSINTERVAL'}(${quote(value)})`
  if(policy.binary&&policy.base!=='BFILE'){
    if(!/^0x(?:[a-f0-9]{2})*$/i.test(value)||value.length>4002)throw new Error('二进制内容无效或超过 SQL 字面值导出上限，请下载原值。')
    const bytes=`HEXTORAW(${quote(value.slice(2))})`
    return policy.base==='BLOB'?`TO_BLOB(${bytes})`:bytes
  }
  if(policy.base==='BFILE'){const file=JSON.parse(value);if(typeof file.dirName!=='string'||typeof file.fileName!=='string')throw new Error('BFILE 引用无效。');return `BFILENAME(${quote(file.dirName)},${quote(file.fileName)})`}
  if(policy.base==='CLOB')return `TO_CLOB(${quote(value)})`
  if(policy.base==='NCLOB')return `TO_NCLOB(N${quote(value)})`
  if(policy.kind==='xml')return `XMLTYPE(TO_CLOB(${quote(value)}))`
  if(policy.kind==='object'||policy.kind==='unsupported')throw new Error('复杂类型需要经过类型校验的绑定，不能从展示值生成 INSERT。')
  return (/^N(?:CHAR|VARCHAR2)/.test(policy.base)?'N':'')+quote(value)
}
