import test from 'node:test'
import assert from 'node:assert/strict'
import {
  OBJECT_FILTER_LIMIT,
  conditionUsage,
  defaultCondition,
  describeFilters,
  filterSignature,
  filterableColumns,
  operatorsForType,
  toBrowseFilters,
} from '../../../../src/shared/object-filters.ts'

const cond = (id, column, operator, value = '') => ({ id, column, operator, value })

test('operators follow column type: text gets contains, numbers get comparisons, binary only null', () => {
  assert.deepEqual(operatorsForType('varchar(64)'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'contains', 'null'])
  assert.deepEqual(operatorsForType('INT'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('decimal(10,2)'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('datetime'), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
  assert.deepEqual(operatorsForType('blob'), ['null'])
  // 未知类型保守给比较类，不给 contains。
  assert.deepEqual(operatorsForType(''), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
})

test('host capability whitelist wins over type inference and keeps canonical order', () => {
  // Oracle 侧文本列可能只给 null/eq/ne/contains 这类子集。
  assert.deepEqual(operatorsForType('varchar(64)', ['null', 'contains', 'eq', 'ne']), ['eq', 'ne', 'contains', 'null'])
  // 非法项被丢弃；白名单为空时回退类型推断。
  assert.deepEqual(operatorsForType('int', ['eq', 'like']), ['eq'])
  assert.deepEqual(operatorsForType('int', []), ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'null'])
})

test('new condition starts on a selectable column with a real operator', () => {
  assert.deepEqual(defaultCondition('c1', 'note', 'varchar(64)'), { id: 'c1', column: 'note', operator: 'eq', value: '' })
  // 白名单里没有 eq 时用第一个可用项，不落到不可选值。
  assert.deepEqual(defaultCondition('c2', 'blob_col', 'blob'), { id: 'c2', column: 'blob_col', operator: 'null', value: '' })
})

test('usage skips empty values, keeps null filters, and caps at the host limit', () => {
  const usage = conditionUsage([cond('1', 'a', 'eq', '1'), cond('2', 'b', 'eq', ''), cond('3', 'c', 'null')])
  assert.deepEqual(usage.usable.map(item => item.column), ['a', 'c'])
  assert.equal(usage.incomplete, 1)
  assert.equal(usage.overflow, 0)

  const many = Array.from({ length: OBJECT_FILTER_LIMIT + 2 }, (_, index) => cond(String(index), 'c' + index, 'eq', String(index)))
  const capped = conditionUsage(many)
  assert.equal(capped.usable.length, OBJECT_FILTER_LIMIT)
  assert.equal(capped.overflow, 2)
})

test('filters sent to the host drop local ids and never carry a value for null', () => {
  assert.deepEqual(
    toBrowseFilters([cond('local-1', 'status', 'eq', '1'), cond('local-2', 'note', 'null', 'ignored')]),
    [{ column: 'status', operator: 'eq', value: '1' }, { column: 'note', operator: 'null', value: '' }],
  )
})

test('signature ignores ids so re-rendering does not look like a new filter', () => {
  const before = [cond('a', 'status', 'eq', '1')]
  const after = [cond('b', 'status', 'eq', '1')]
  assert.equal(filterSignature(before), filterSignature(after))
  assert.notEqual(filterSignature(before), filterSignature([cond('a', 'status', 'eq', '2')]))
  assert.equal(filterSignature([]), '[]')
})

test('summary text is readable and empty for no filters', () => {
  assert.equal(describeFilters([]), '')
  assert.equal(describeFilters([cond('1', 'status', 'eq', '1')]), 'status = 1')
  assert.equal(describeFilters([cond('1', 'name', 'contains', 'test'), cond('2', 'note', 'null')]), 'name 包含 test · note 为空')
})

test('column list is de-duplicated, ordered and skips unnamed entries', () => {
  assert.deepEqual(
    filterableColumns([{ name: 'id', type: 'int' }, { name: ' name ', type: 'varchar(8)' }, { name: 'id', type: 'bigint' }, { name: 42 }, {}]),
    [{ name: 'id', type: 'int' }, { name: 'name', type: 'varchar(8)' }],
  )
  assert.deepEqual(filterableColumns(undefined), [])
})
