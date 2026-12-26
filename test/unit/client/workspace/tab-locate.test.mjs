import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveTabLocateTarget } from '../../../../src/client/workspace/shell/tab-locate.ts'
import { OBJECT_LIST_TAB_ID } from '../../../../src/client/workspace/source/object-list.ts'

const connection = (id, dialect, extra = {}) => ({ id, name: id, dialect, live: true, workbench: { schema: '' }, ...extra })
const sql = connection('mysql-a', 'mysql')
const redis = connection('redis-a', 'redis')
const kafka = connection('kafka-a', 'kafka')
const nacos = connection('nacos-a', 'nacos')
const connections = [sql, redis, kafka, nacos]

function locate(tab, overrides = {}) {
  return resolveTabLocateTarget({
    tab,
    connections,
    browsing: sql,
    browsingSchema: 'app',
    catalogRoots: {},
    schemaFor: () => '',
    ...overrides,
  })
}

test('SQL query tab resolves connection and database from schemaFor', () => {
  const target = locate(
    { id: 'q1', kind: 'sql', target: { connectionId: 'mysql-a', schema: 'analytics' } },
    { schemaFor: () => 'analytics' },
  )
  assert.deepEqual(target, {
    connectionId: 'mysql-a',
    connectionName: 'mysql-a',
    schema: 'analytics',
    label: 'mysql-a / analytics',
  })
})

test('SQL query tab falls back to saved target schema when schemaFor is empty', () => {
  const target = locate({ id: 'q2', kind: 'sql', target: { connectionId: 'mysql-a', schema: 'reporting' } })
  assert.equal(target?.schema, 'reporting')
  assert.equal(target?.label, 'mysql-a / reporting')
})

test('SQL query tab with missing target connection is not locatable', () => {
  assert.equal(locate({ id: 'q3', kind: 'sql', target: { connectionId: 'deleted', schema: 'app' } }), undefined)
  assert.equal(locate({ id: 'q4', kind: 'sql' }), undefined)
})

test('SQL object and AI tabs resolve their database', () => {
  const object = locate(
    { id: 'obj', kind: 'object', ownerConnectionId: 'mysql-a', schema: 'app', name: 'orders', objectKind: 'table' },
    { schemaFor: () => 'app' },
  )
  assert.equal(object?.schema, 'app')
  const ai = locate(
    { id: 'ai', kind: 'ai', ownerConnectionId: 'mysql-a', target: { connectionId: 'mysql-a', schema: 'warehouse' } },
    { schemaFor: () => 'warehouse' },
  )
  assert.equal(ai?.schema, 'warehouse')
})

test('global objects tab follows browsing connection and its current database', () => {
  const target = locate({ id: OBJECT_LIST_TAB_ID, kind: 'objects' }, { browsingSchema: 'shop' })
  assert.deepEqual(target, {
    connectionId: 'mysql-a',
    connectionName: 'mysql-a',
    schema: 'shop',
    label: 'mysql-a / shop',
  })
})

test('Redis query, object and AI tabs locate the connection only', () => {
  for (const tab of [
    { id: 'rq', kind: 'query', ownerConnectionId: 'redis-a', schema: '3' },
    { id: 'ro', kind: 'object', ownerConnectionId: 'redis-a', schema: 'keys', name: 'sample' },
    { id: 'ra', kind: 'ai', ownerConnectionId: 'redis-a' },
  ]) {
    const target = locate(tab)
    assert.deepEqual(target, { connectionId: 'redis-a', connectionName: 'redis-a', label: 'redis-a' })
  }
})

test('Kafka object and query tabs keep their category root', () => {
  const object = locate({ id: 'ko', kind: 'object', ownerConnectionId: 'kafka-a', schema: 'groups', name: 'g1', objectKind: 'group' })
  assert.equal(object?.root, 'groups')
  assert.equal(object?.schema, undefined)
  assert.equal(object?.label, 'kafka-a / 消费组')
  const query = locate({ id: 'kq', kind: 'query', ownerConnectionId: 'kafka-a', target: { connectionId: 'kafka-a', schema: 'topics' } })
  assert.equal(query?.root, 'topics')
  assert.equal(query?.label, 'kafka-a / Topic')
})

test('global objects tab on Kafka uses the browsing catalog root', () => {
  const target = locate({ id: OBJECT_LIST_TAB_ID, kind: 'objects' }, { browsing: kafka, browsingSchema: '', catalogRoots: { 'kafka-a': 'groups' } })
  assert.equal(target?.root, 'groups')
  assert.equal(target?.schema, undefined)
})

test('Nacos config tab locates its connection and deleted owners are not locatable', () => {
  const config = locate({ id: 'n1', kind: 'config', ownerConnectionId: 'nacos-a', dataId: 'app.yaml' })
  assert.deepEqual(config, { connectionId: 'nacos-a', connectionName: 'nacos-a', label: 'nacos-a' })
  assert.equal(locate({ id: 'n2', kind: 'service', ownerConnectionId: 'gone' }), undefined)
})