export async function step(stage,operation,fn) {
  try{return await fn()}catch(error){
    const native=typeof error?.message==='string'?error.message.trim():''
    error.stage=stage;error.operation=operation
    error.message=native || '数据库操作失败。'
    throw error
  }
}
export async function initialize(db,c) {
  await step('probe','SELECT_ONE',()=>db.execute('SELECT 1 FROM DUAL'))
  const user=await step('probe','SESSION_USER',()=>db.execute("SELECT SYS_CONTEXT('USERENV','SESSION_USER') FROM DUAL"))
  if(c.database)await step('schema','SET_CURRENT_SCHEMA',()=>db.execute('ALTER SESSION SET CURRENT_SCHEMA = "'+c.database.replaceAll('"','""')+'"'))
  const schema=await step('schema','CURRENT_SCHEMA',()=>db.execute("SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL"))
  db.effectiveSchema=String(schema.rows[0]?.[0]||'');db.sessionUser=String(user.rows[0]?.[0]||'')
  if(!db.effectiveSchema || c.database && db.effectiveSchema!==c.database)throw new Error('无法确认当前 Schema。')
  for(const [key,value] of [['NLS_NUMERIC_CHARACTERS','.,'],['TIME_ZONE','+00:00'],['NLS_DATE_FORMAT','YYYY-MM-DD HH24:MI:SS'],['NLS_TIMESTAMP_FORMAT','YYYY-MM-DD HH24:MI:SS.FF9'],['NLS_TIMESTAMP_TZ_FORMAT','YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM']])
    await step('session',key,()=>db.execute(`ALTER SESSION SET ${key} = '${value}'`))
  const mode=await step('mode','COMPATIBILITY_MODE',()=>db.execute("SHOW VARIABLES LIKE 'ob_compatibility_mode'"))
  if(!mode.rows.some(row=>row.some(v=>String(v).toUpperCase()==='ORACLE')))throw new Error('目标不是 OceanBase Oracle 模式租户。')
}
