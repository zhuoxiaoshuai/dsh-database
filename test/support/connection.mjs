export function connectionInput(overrides = {}) {
  return {
    name: 'fixture',
    dialect: 'mysql',
    host: 'db.test',
    port: 3306,
    database: 'app',
    oracleMode: 'service',
    username: 'reader',
    password: 'secret',
    environment: 'sit',
    ...overrides,
  }
}