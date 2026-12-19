export function mysqlConnectionConfig(input, options = {}) {
  return {
    host: input.host,
    port: input.port,
    user: input.username,
    password: input.password,
    enableKeepAlive: true,
    keepAliveInitialDelay: 30_000,
    ...options,
    multipleStatements: options.multipleStatements === true,
    jsonStrings: true,
  }
}

export function validateTarget() {}
