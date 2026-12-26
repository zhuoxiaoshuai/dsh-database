import { MaintenanceError } from '../maintenance-error.mjs'
export { privileges } from '../oracle/maintenance.mjs'
import { read } from './catalog.mjs'
import { oceanbaseOracleDialect, writeError } from './driver.mjs'
export async function inspect(db,schema,table) {
  const r=await db.execute("SELECT object_type FROM all_objects WHERE owner=:1 AND object_name=:2 AND object_type IN ('TABLE','VIEW','MATERIALIZED VIEW','SYNONYM')",[schema,table])
  if(r.rows.length!==1||r.rows[0][0]!=='TABLE')throw new MaintenanceError('仅支持已确认的普通表。')
  const metadata=await read(db,{kind:'table',schema,table})
  if(metadata.columns.some(c=>c.extra==='unverified'))throw new MaintenanceError('无法确认生成列和隐藏列信息，暂不开放记录维护。')
  return metadata
}
export async function verifyIdentity(db,c){if((await oceanbaseOracleDialect.probe(db,c)).identity!==c.identity)throw new MaintenanceError('数据库租户或账号已变化，审批失效。')}
export async function prepareDml(db){await db.autoCommit(false)}
export async function executeDml(db,plan){
  try{return Number((await db.execute(plan.sql,plan.params)).rowsAffected)}
  catch(error){
    if(!plan.batchFallback)throw writeError(error)
    // INSERT ALL 不被当前 OB 版本/租户接受时在同一事务内逐行 INSERT；任一失败由上层统一回滚本批。
    try{
      const { singleRowSql, rowWidth }=plan.batchFallback
      let affected=0
      for(let offset=0;offset<plan.params.length;offset+=rowWidth){
        const result=await db.execute(singleRowSql,plan.params.slice(offset,offset+rowWidth))
        affected+=Number(result.rowsAffected||0)
      }
      return affected
    }catch(fallbackError){throw writeError(fallbackError)}
  }
}
export const commit=async db=>{try{return await db.commit()}catch(e){throw writeError(e)}}
export const rollback=db=>db.rollback()
export const open=c=>oceanbaseOracleDialect.openMaintenance(c)
export const close=db=>oceanbaseOracleDialect.destroy(db)
