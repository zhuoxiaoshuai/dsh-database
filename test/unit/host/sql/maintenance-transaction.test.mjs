import test from 'node:test'
import assert from 'node:assert/strict'
import { Maintenance, assertExpectedAffectedRows } from '../../../../src/host/maintenance.mjs'
import { privileges as mysqlPrivileges } from '../../../../src/host/data-sources/mysql/maintenance.mjs'
import { privileges as oraclePrivileges } from '../../../../src/host/data-sources/oracle/maintenance.mjs'

function sqlText(sql) {
  return typeof sql === 'string' ? sql : String(sql?.sql || '')
}

function mysqlMaintenanceConnection({
  grants = ["GRANT SELECT, INSERT, UPDATE, DELETE ON `app`.* TO `sit`@`%`"],
  roleGrants = {},
  activeRoles = [],
  roleError = false,
  engine = 'InnoDB',
  grantError = false,
  tableType = 'BASE TABLE',
  viewUpdatable = 'YES',
  affectedRows = 1,
} = {}) {
  const metadata = () => [[{ ENGINE: tableType === 'VIEW' ? null : engine, TABLE_TYPE: tableType }]]
  const run = async (sql) => {
    const text = sqlText(sql)
    if (text === 'SHOW GRANTS FOR CURRENT_USER') {
      if (grantError) throw new Error('Access denied for SHOW GRANTS')
      return [grants.map(grant => ({ Grants: grant }))]
    }
    const role = text.match(/^SHOW GRANTS FOR (.+)$/i)?.[1]
    if (role) {
      if (roleError) throw new Error('Access denied for role grants')
      return [(roleGrants[role] || []).map(grant => ({ Grants: grant }))]
    }
    if (/CURRENT_ROLE\s*\(/i.test(text)) return [[{ role: 'NONE' }, ...activeRoles.map(role => ({ role }))]]
    if (text.includes('information_schema.TABLES')) return metadata()
    if (text.includes('information_schema.VIEWS')) return [[{ IS_UPDATABLE: viewUpdatable }]]
    if (text.includes('SHOW FULL COLUMNS')) return [[
      { Field: 'id', Type: 'bigint', Key: 'PRI', Extra: 'auto_increment', Null: 'NO' },
      { Field: 'name', Type: 'varchar(100)', Key: '', Extra: '', Null: 'YES' },
    ]]
    if (text.includes('SHOW INDEX')) return [[{
      Key_name: 'PRIMARY', Column_name: 'id', Non_unique: 0, Seq_in_index: 1, Index_type: 'BTREE',
    }]]
    return [[]]
  }
  // execute 额外承担事务写入：结构探测返回 TABLE 元数据，写入返回配置的影响行数。
  const calls = { commit: 0, rollback: 0 }
  const execute = async (sql) => {
    const text = sqlText(sql)
    if (text.includes('information_schema.TABLES')) return metadata()
    if (text.includes('information_schema.VIEWS')) return [[{ IS_UPDATABLE: viewUpdatable }]]
    return [{ affectedRows }]
  }
  return {
    query: run, execute, calls,
    beginTransaction: async () => {},
    commit: async () => { calls.commit++ },
    rollback: async () => { calls.rollback++ },
  }
}

test('affected row count must match before a transaction may commit', () => {
  assert.doesNotThrow(() => assertExpectedAffectedRows(1, 1))
  assert.throws(() => assertExpectedAffectedRows(0, 1), /实际影响 0 行/)
  assert.throws(() => assertExpectedAffectedRows(2, 1), /实际影响 2 行/)
})

test('affected-row mismatch rejects before commit and rolls back the session', async () => {
  const db = mysqlMaintenanceConnection({ affectedRows: 0 })
  const maintenance = new Maintenance(db, { environment: 'sit', dialect: 'mysql' }, async () => db, async () => {})
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'mismatch',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }),
    /实际影响 0 行/,
  )
  assert.equal(db.calls.commit, 0, 'mismatch must not commit')
  assert.ok(db.calls.rollback >= 1, 'rollback runs after mismatch')
})

test('schema-level CRUD grants can enable table maintenance without global TRIGGER', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canDelete, true)
})

test('role-only grants still allow maintenance and let execute decide', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({
    grants: [
      "GRANT USAGE ON *.* TO `sit`@`%`",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`, `reader`@`%`'],
    roleGrants: {
      '`writer`@`%`': [
        "GRANT USAGE ON *.* TO `writer`@`%`",
        "GRANT INSERT, UPDATE, DELETE ON `app`.* TO `writer`@`%`",
      ],
      '`reader`@`%`': ["GRANT SELECT ON `app`.* TO `reader`@`%`"],
    },
  }), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canDelete, true)
})

test('MySQL privileges combine direct, PUBLIC and inherited active-role grants', async () => {
  const db = mysqlMaintenanceConnection({
    grants: [
      "GRANT USAGE ON *.* TO `sit`@`%`",
      "GRANT INSERT ON `app`.* TO `sit`@`%`",
      "GRANT DELETE ON `app`.`user` TO PUBLIC",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`'],
    roleGrants: {
      '`writer`@`%`': [
        "GRANT UPDATE ON `app`.* TO `writer`@`%`",
        "GRANT `audit`@`%` TO `writer`@`%`",
      ],
      '`audit`@`%`': ["GRANT SELECT ON `app`.* TO `audit`@`%`"],
    },
  })
  assert.deepEqual(await mysqlPrivileges(db, 'app', 'user'), { insert: true, update: true, delete: true })
})

test('MySQL ignores inactive roles and treats a complete empty grant set as no permission', async () => {
  const inactive = mysqlMaintenanceConnection({
    grants: ["GRANT USAGE ON *.* TO `sit`@`%`", "GRANT `writer`@`%` TO `sit`@`%`"],
    activeRoles: [],
    roleGrants: { '`writer`@`%`': ["GRANT UPDATE ON `app`.* TO `writer`@`%`"] },
  })
  assert.deepEqual(await mysqlPrivileges(inactive, 'app', 'user'), { insert: false, update: false, delete: false })

  const none = mysqlMaintenanceConnection({ grants: ["GRANT USAGE ON *.* TO `sit`@`%`"] })
  assert.deepEqual(await mysqlPrivileges(none, 'app', 'user'), { insert: false, update: false, delete: false })
})

test('MySQL returns unknown for privileges hidden behind unreadable active roles', async () => {
  const db = mysqlMaintenanceConnection({
    grants: [
      "GRANT INSERT ON `app`.* TO `sit`@`%`",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`'],
    roleError: true,
  })
  const result = await mysqlPrivileges(db, 'app', 'user')
  assert.equal(result.insert, true)
  assert.equal(result.update, 'unknown')
  assert.equal(result.delete, 'unknown')
  assert.match(result.reason, /无法确认/)
})

test('explicit SELECT-only grants stay read-only', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({
    grants: ["GRANT SELECT ON `app`.* TO `sit`@`%`"],
  }), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, false)
  assert.equal(capability.canUpdate, false)
})

test('SHOW GRANTS failure propagates instead of granting all maintenance permissions', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({ grantError: true }), { environment: 'sit', dialect: 'mysql' })
  await assert.rejects(maintenance.request({kind:'capability',source:'table',schema:'app',table:'user'}),/Access denied/)
})

test('maintenance state is shared by every caller on the connection', async () => {
  const maintenance = new Maintenance(() => ({}), { environment: 'sit', dialect: 'mysql' })
  // 开启不再绑定对话：后续任何请求都直接看到已开启，先走到审批票据校验。
  assert.equal((await maintenance.request({ kind: 'enable', enabled: true })).enabled, true)
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: 'missing', confirmed: true }),
    /审批已失效/,
  )
  // 关闭同样全局生效。
  assert.equal((await maintenance.request({ kind: 'enable', enabled: false })).enabled, false)
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: 'old', confirmed: true }),
    /先人工开启/,
  )
})

test('a ticket previewed by one caller can be executed by another on the same connection', async () => {
  const db = mysqlMaintenanceConnection()
  const maintenance = new Maintenance(db, { environment: 'sit', dialect: 'mysql' }, async () => db, async () => {})
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'shared-connection',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  assert.ok(ticket.id)
  // 票据不绑定会话：同连接内的另一个调用方凭票据 id 即可执行。
  const executed = await maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true })
  assert.equal(executed.status, 'success')
  // 票是一次性的，消费后任何调用方都不能重放。
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /审批已失效/)
})

test('closing maintenance makes another caller pending ticket unusable on the same connection', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: 'sit', dialect: 'mysql' })
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'shared-connection',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  await maintenance.request({ kind: 'enable', enabled: false })
  // 关闭后先撞上“未开启”拦截。
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /先人工开启/)
  // 重新开启也不会让旧票复活：关闭时票据已被清空，票据本体失效。
  await maintenance.request({ kind: 'enable', enabled: true })
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /审批已失效/)
})

test('readOnly lock refuses the maintenance entry before any metadata or write is sent', async () => {
  let catalogReads = 0
  const maintenance = new Maintenance(() => { catalogReads += 1; return {} }, { environment: 'sit', dialect: 'mysql', readOnly: true })
  await assert.rejects(
    maintenance.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
  assert.equal(catalogReads, 0)
})

test('connection without an environment gets an explicit prompt instead of silent read-only', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: '', dialect: 'mysql' })
  await assert.rejects(
    maintenance.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    /没有设置环境.*SIT/,
  )
})

test('UAT allows structured writes while PVT rejects them with a readable reason', async () => {
  // 旧契约（仅 SIT 可做结构维护）已随 2026-12-03 权限矩阵裁决失效：UAT 人工可写，结构维护随之放开。
  // 保留能区分新旧行为的断言：PVT 人工只读，仍必须拒绝并给出可读原因。
  const uat = new Maintenance(mysqlMaintenanceConnection(), { environment: 'uat', dialect: 'mysql' })
  const capability = await uat.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' })
  assert.equal(capability.canEnable, true)
  const pvt = new Maintenance(mysqlMaintenanceConnection(), { environment: 'pvt', dialect: 'mysql' })
  await assert.rejects(
    pvt.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    /只允许 SIT 或 UAT/,
  )
})

test('updatable views can enter maintenance, non-updatable views are rejected with a reason', async () => {
  const updatable = new Maintenance(mysqlMaintenanceConnection({ tableType: 'VIEW' }), { environment: 'sit', dialect: 'mysql' })
  const capability = await updatable.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user_view' })
  assert.equal(capability.canEnable, true)

  const blocked = new Maintenance(mysqlMaintenanceConnection({ tableType: 'VIEW', viewUpdatable: 'NO' }), { environment: 'sit', dialect: 'mysql' })
  await assert.rejects(
    blocked.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user_view' }),
    /视图不可更新/,
  )
})

function oraclePrivilegeConnection({ direct = [], roles = [], inherited = {}, rolePrivileges = {}, roleError = false } = {}) {
  return {
    async execute(text, binds = []) {
      if (/FROM all_tab_privs/i.test(text)) return { rows: direct.map(item => typeof item === 'string' ? { PRIVILEGE: item } : item) }
      if (/FROM session_roles/i.test(text)) return { rows: roles.map(role => ({ ROLE: role })) }
      if (/FROM role_role_privs/i.test(text)) {
        if (roleError) throw Object.assign(new Error('ORA-00942'), { code: 'ORA-00942' })
        return { rows: (inherited[String(binds[0]).toUpperCase()] || []).map(role => ({ GRANTED_ROLE: role })) }
      }
      if (/FROM role_tab_privs/i.test(text)) {
        if (roleError) throw Object.assign(new Error('ORA-00942'), { code: 'ORA-00942' })
        return { rows: (rolePrivileges[String(binds[2]).toUpperCase()] || []).map(privilege => ({ PRIVILEGE: privilege })) }
      }
      throw new Error(`unexpected Oracle privilege query: ${text}`)
    },
  }
}

test('Oracle owner keeps full object rights without dictionary probes', async () => {
  const db = { async execute() { throw new Error('owner must not query privileges') } }
  assert.deepEqual(await oraclePrivileges(db, 'APP', 'USER', { user: 'app' }), { insert: true, update: true, delete: true })
})

test('Oracle privileges combine direct, inherited active-role grants', async () => {
  const db = oraclePrivilegeConnection({
    direct: [{ GRANTEE: 'SIT', PRIVILEGE: 'INSERT' }],
    roles: ['WRITER'],
    inherited: { WRITER: ['AUDIT'] },
    rolePrivileges: { WRITER: ['UPDATE'], AUDIT: ['DELETE'] },
  })
  assert.deepEqual(await oraclePrivileges(db, 'APP', 'USER', { user: 'sit' }), { insert: true, update: true, delete: true })
})

test('Oracle PUBLIC grants apply and a complete empty grant set denies writes', async () => {
  const publicGrant = oraclePrivilegeConnection({ direct: [{ GRANTEE: 'PUBLIC', PRIVILEGE: 'DELETE' }] })
  assert.deepEqual(await oraclePrivileges(publicGrant, 'APP', 'USER', { user: 'sit' }), { insert: false, update: false, delete: true })

  const none = oraclePrivilegeConnection()
  assert.deepEqual(await oraclePrivileges(none, 'APP', 'USER', { user: 'sit' }), { insert: false, update: false, delete: false })
})

test('Oracle returns unknown when active-role privileges cannot be resolved', async () => {
  const db = oraclePrivilegeConnection({
    direct: [{ GRANTEE: 'SIT', PRIVILEGE: 'INSERT' }],
    roles: ['WRITER'],
    roleError: true,
  })
  const result = await oraclePrivileges(db, 'APP', 'USER', { user: 'sit' })
  assert.equal(result.insert, true)
  assert.equal(result.update, 'unknown')
  assert.equal(result.delete, 'unknown')
  assert.match(result.reason, /无法确认/)
})
