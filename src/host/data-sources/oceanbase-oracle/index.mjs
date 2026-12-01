import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as maintenance from './maintenance.mjs'
import * as policy from './policy.mjs'
import { oceanbaseOracleDialect } from './driver.mjs'
import { oceanbaseOracleRuntime } from './runtime.mjs'
const fatal=e=>e?.code==='OB_BRIDGE_CLOSED'||/^08/.test(e?.sqlState||'')
export const oceanbaseOracleProvider=Object.freeze({
  id:'oceanbase-oracle',family:'sql',runtime:oceanbaseOracleRuntime,
  capabilities:Object.freeze({showIndex:false,showStatement:false,columnComment:true,dataMaintenance:true,structureMaintenance:false}),
  connection,catalog,maintenance,policy,driver:oceanbaseOracleDialect,
  recovery:Object.freeze({discardOnCancel:true,discardOnTimeout:e=>e?.code==='OB_BRIDGE_TIMEOUT',isFatalCatalog:fatal,
    isFatalQuery:(e,flags={})=>flags.aborted||flags.cancelled||flags.truncated||fatal(e),}),
})
