import test from 'node:test'
import assert from 'node:assert/strict'
import { CONNECTION_GROUPS, connectionGroupOf, groupConnectionTypes, matchesConnectionType } from '../src/client/workspace/connection/connection-groups.ts'

const rows = [
  { id: 'mysql', family: 'sql', name: 'MySQL' },
  { id: 'oracle', family: 'sql', name: 'Oracle' },
  { id: 'redis', family: 'redis', name: 'Redis' },
  { id: 'kafka', family: 'kafka', name: 'Kafka' },
  { id: 'nacos', family: 'nacos', name: 'Nacos' },
]
const byId = Object.fromEntries(rows.map(row => [row.id, row]))

test('connection types follow the datasource family grouping', () => {
  assert.equal(connectionGroupOf('sql'), 'structured')
  assert.equal(connectionGroupOf('redis'), 'unstructured')
  assert.equal(connectionGroupOf('kafka'), 'middleware')
  assert.equal(connectionGroupOf('nacos'), 'middleware')
  assert.deepEqual(CONNECTION_GROUPS.map(group => group.title), ['结构化', '非结构化', '中间件'])
})

test('grouping keeps datasource order and omits empty groups', () => {
  const groups = groupConnectionTypes(['mysql', 'oracle', 'redis', 'kafka', 'nacos'], id => byId[id].family)
  assert.deepEqual(groups.map(group => group.title), ['结构化', '非结构化', '中间件'])
  assert.deepEqual(groups[0].dialects, ['mysql', 'oracle'])
  assert.deepEqual(groups[1].dialects, ['redis'])
  assert.deepEqual(groups[2].dialects, ['kafka', 'nacos'])
  assert.deepEqual(groupConnectionTypes(['mysql', 'redis'], id => byId[id].family).map(group => group.id), ['structured', 'unstructured'])
})

test('search matches the display name and dialect id case-insensitively', () => {
  assert.equal(matchesConnectionType('', 'MySQL', 'mysql'), true)
  assert.equal(matchesConnectionType('  mysql  ', 'MySQL', 'mysql'), true)
  assert.equal(matchesConnectionType('RED', 'Redis', 'redis'), true)
  assert.equal(matchesConnectionType('oracle', 'OceanBase Oracle', 'oceanbase-oracle'), true)
  assert.equal(matchesConnectionType('postgres', 'MySQL', 'mysql'), false)
  const filtered = groupConnectionTypes(['mysql', 'oracle', 'redis'], id => byId[id].family,
    id => matchesConnectionType('red', byId[id].name, id))
  assert.deepEqual(filtered.map(group => group.id), ['unstructured'])
  assert.deepEqual(filtered[0].dialects, ['redis'])
})
