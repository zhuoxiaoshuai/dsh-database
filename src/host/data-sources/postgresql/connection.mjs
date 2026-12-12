import { postgresSslMode } from '../../../shared/data-sources/postgresql.ts'

export { postgresSslMode }

/**
 * libpq 语义映射：require 只加密不校验证书；verify-ca 用 CA 校验证书链；
 * verify-full 额外校验主机名，必须把 servername 传给 TLS。
 */
export function pgSslConfig(input, caPem = '') {
  const mode = postgresSslMode(input?.sslmode)
  if (mode === 'disable') return false
  if (mode === 'require') return { rejectUnauthorized: false }
  if (!caPem) throw new Error('该 SSL 模式需要 CA 证书，请粘贴证书或使用已保存的 CA 后重试。')
  return mode === 'verify-full'
    ? { ca: caPem, rejectUnauthorized: true, servername: input.host }
    : { ca: caPem, rejectUnauthorized: true }
}

export function validateTarget(database) {
  if (typeof database !== 'string' || !database.trim()) throw new Error('PostgreSQL 连接必须指定数据库。')
  if (database.length > 128 || database.includes('\0')) throw new Error('数据库名无效。')
}

/** 驱动连接参数；ssl 与 types 由 driver 注入，这里只收敛通用项。 */
export function pgConnectionConfig(input, options = {}) {
  const config = {
    host: input.host,
    port: Number(input.port) || 5432,
    user: input.username,
    password: input.password,
    database: input.database,
    application_name: 'dsh-database',
    connectionTimeoutMillis: options.connectTimeout,
  }
  // 服务端语句预算必须小于驱动侧 query_timeout，否则只能看到驱动的通用超时文案。
  if (options.statementTimeout) config.statement_timeout = options.statementTimeout
  if (options.queryTimeout) config.query_timeout = options.queryTimeout
  if (options.ssl !== undefined) config.ssl = options.ssl
  if (options.types) config.types = options.types
  for (const key of Object.keys(config)) if (config[key] === undefined) delete config[key]
  return config
}
