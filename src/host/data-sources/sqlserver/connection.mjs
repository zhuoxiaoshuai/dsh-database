import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'

export function validateTarget(database) {
  const name = String(database || '').trim()
  if (!name) throw new Error('SQL Server 连接必须指定数据库。')
  if (name.length > 128 || /[\0-\x1f]/.test(name)) throw new Error('数据库名称无效。')
}

/**
 * mssql 连接配置。认证只支持 SQL 认证（default）与 NTLM；
 * 不支持 Windows 集成认证，后者需要原生 msnodesqlv8。
 */
export function sqlserverConfig(input, options = {}) {
  const ntlm = input.authentication === 'ntlm'
  const authentication = ntlm
    ? { type: 'ntlm', options: { domain: input.domain, userName: input.username, password: input.password } }
    : { type: 'default' }
  return {
    server: input.host,
    port: Number(input.port),
    database: input.database,
    ...(ntlm ? {} : { user: input.username, password: input.password }),
    authentication,
    options: {
      encrypt: input.encrypt !== false,
      trustServerCertificate: input.trustServerCertificate !== false,
      enableArithAbort: true,
      ...(input.instanceName ? { instanceName: input.instanceName } : {}),
    },
    pool: { max: 1, min: 0, idleTimeoutMillis: 30_000 },
    connectionTimeout: options.connectTimeout ?? DRIVER_TIMEOUTS.connect,
    requestTimeout: options.requestTimeout ?? DRIVER_TIMEOUTS.query,
  }
}
