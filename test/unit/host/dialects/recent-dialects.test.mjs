import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mergeRecentDialects,
  parseRecentDialects,
  pushRecentDialect,
  RECENT_DIALECTS_LIMIT,
} from '../../../../src/client/workspace/shell/recent-dialects.ts'

const rows = dialects => dialects.map((dialect, index) => ({ id: `c${index}`, dialect }))

test('should 读取为空 when 本地历史缺失或损坏', () => {
  assert.deepEqual(parseRecentDialects(null), [])
  assert.deepEqual(parseRecentDialects('not json'), [])
  assert.deepEqual(parseRecentDialects('{"dialect":"mysql"}'), [])
  assert.deepEqual(parseRecentDialects('[1,"mysql",null,"redis"]'), ['mysql', 'redis'])
})

test('should 截断到上限 when 本地历史超长', () => {
  const raw = JSON.stringify(Array.from({ length: 20 }, (_, index) => `d${index}`))
  assert.equal(parseRecentDialects(raw).length, RECENT_DIALECTS_LIMIT)
})

test('should 原样返回 when 方言已在首位', () => {
  const previous = ['oracle', 'mysql']
  assert.equal(pushRecentDialect(previous, 'oracle'), previous)
})

test('should 把使用过的方言提到最前且去重', () => {
  assert.deepEqual(pushRecentDialect(['oracle', 'mysql', 'redis'], 'redis'), ['redis', 'oracle', 'mysql'])
  assert.deepEqual(pushRecentDialect([], 'postgresql'), ['postgresql'])
})

test('should 按使用历史排序 when 有历史', () => {
  assert.deepEqual(
    mergeRecentDialects(['sqlserver', 'oracle'], rows(['mysql', 'postgresql', 'oracle'])),
    ['sqlserver', 'oracle', 'postgresql', 'mysql'],
  )
})

test('should 用连接列表倒序补位 when 还没有使用历史', () => {
  assert.deepEqual(
    mergeRecentDialects([], rows(['mysql', 'postgresql', 'sqlite', 'sqlserver', 'redis'])),
    ['redis', 'sqlserver', 'sqlite', 'postgresql'],
  )
})

test('should 只展示四个类型', () => {
  assert.equal(mergeRecentDialects(['a', 'b', 'c', 'd', 'e'], []).length, 4)
})

test('should 新建的连接类型立刻进榜', () => {
  const before = mergeRecentDialects([], rows(['mysql', 'oracle']))
  const after = mergeRecentDialects([], rows(['mysql', 'oracle', 'postgresql']))
  assert.deepEqual(before, ['oracle', 'mysql'])
  assert.deepEqual(after, ['postgresql', 'oracle', 'mysql'])
})
