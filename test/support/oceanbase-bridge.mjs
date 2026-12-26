import { test as rawTest } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve, delimiter } from 'node:path'
import { JdbcSession } from '../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { JdbcBridge, javaExecutable, jdbcBindings } from '../../src/host/data-sources/oceanbase-oracle/bridge.mjs'

const jar = resolve('lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')
// 桥接产物只在装了 JDK + Maven（或已跑过 build:ob-jdbc）的机器上存在；缺了就跳过而不是让整条套件红。
const skipReason = existsSync(jar) ? false : '缺少 OceanBase JDBC 桥接产物：先运行 npm run build:ob-jdbc（需要 JDK + Maven）'
const classpath = [resolve('jdbc/target/test-classes'), jar, resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')].join(delimiter)

async function fixture(t) {
  const bridge = new JdbcBridge({ jar, classpath, main: 'local.dsh.FixtureMain' })
  t.after(() => bridge.close())
  const hello = await bridge.ready()
  assert.equal(hello.driver, '2.4.11')
  const db = await bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'APP@test', password: 'secret' })
  return { bridge, session: db.session, request: (op, params = {}) => bridge.request(op, { ...params, session: db.session }) }
}

function bridgedTest(name, options, fn) {
  return typeof options === 'function'
    ? rawTest(name, { skip: skipReason }, options)
    : rawTest(name, { ...options, skip: skipReason }, fn)
}

export {
  jar,
  classpath,
  skipReason,
  fixture,
  bridgedTest,
  JdbcBridge,
  JdbcSession,
  javaExecutable,
  jdbcBindings,
}
