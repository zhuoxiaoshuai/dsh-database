import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { oracleDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { oracleRuntime } from './runtime.mjs'

const isFatalQuery = (error, flags = {}) => {
  if (flags.aborted || flags.truncated || flags.cancelled || error?.cancelled) return true
  return /ECONNRESET|EPIPE|ECONNREFUSED|NJS-(?:003|500|501)|DPI-(?:1010|1080|1067)|ORA-03113|ORA-03114|ORA-12541|ORA-12170|实例或账号/i.test(`${error?.code || ''} ${error?.message || error || ''}`)
}
const isFatalCatalog = error => {
  if (error?.cancelled) return false
  const text = `${error?.code || ''} ${error?.message || error || ''}`
  if (/ORA-00942|ORA-01031|无权|不存在|语法|已取消/i.test(text)) return false
  return /NJS-003|NJS-500|NJS-501|DPI-(?:1010|1080)|ORA-03113|ORA-03114|ORA-12541|ORA-12170|ECONNRESET|EPIPE|ECONNREFUSED/i.test(text)
}

export const oracleProvider = Object.freeze({
  id: 'oracle', family: 'sql',
  runtime: oracleRuntime,
  capabilities: Object.freeze({ ...sqlProviderCapabilities('oracle'), showStatement: false }),
  connection,
  driver: oracleDialect,
  catalog,
  policy,
  maintenance,
  recovery: Object.freeze({
    discardOnCancel: false,
    discardOnTimeout: () => false,
    isFatalCatalog,
    isFatalQuery,
  }),
})
