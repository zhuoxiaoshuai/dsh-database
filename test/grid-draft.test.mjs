import test from 'node:test'
import assert from 'node:assert/strict'
import { gridDraftOperations, applySavedEdits, rowKey, commitCellChange, editingSeedValue } from '../src/client/editable-grid-state.ts'

test('should 回填未保存的改值 when 再次双击同一个已改单元格', () => {
  // Arrange：第一行 value 已改为 edited（尚未保存）
  const result = { columns: ['id', 'value'], rows: [['1', 'old']], truncated: false, elapsedMs: 0 }
  const changed = { '["1"]': { value: 'edited' } }
  // Act / Assert：再次进入编辑必须看到改值而不是数据库原值
  assert.equal(editingSeedValue({ result, keys: ['id'], changed, drafts: [], pos: { row: 0, col: 1 } }), 'edited')
})

test('should 回填数据库原值 when 该单元格没有未保存改值', () => {
  const result = { columns: ['id', 'value'], rows: [['1', 'old']], truncated: false, elapsedMs: 0 }
  assert.equal(editingSeedValue({ result, keys: ['id'], changed: { '["1"]': { id: '1' } }, drafts: [], pos: { row: 0, col: 1 } }), 'old')
})

test('should 回填草稿值 when 编辑新增行', () => {
  const result = { columns: ['id', 'value'], rows: [], truncated: false, elapsedMs: 0 }
  const drafts = [{ values: { id: '9', value: 'draft' } }]
  assert.equal(editingSeedValue({ result, keys: ['id'], changed: {}, drafts, pos: { row: -1, col: 1 } }), 'draft')
})

test('should 回填空串 when 单元格为 null 或行已不存在', () => {
  const result = { columns: ['id', 'value'], rows: [['1', null]], truncated: false, elapsedMs: 0 }
  assert.equal(editingSeedValue({ result, keys: ['id'], changed: {}, drafts: [], pos: { row: 0, col: 1 } }), '')
  assert.equal(editingSeedValue({ result, keys: ['id'], changed: {}, drafts: [], pos: { row: 5, col: 1 } }), '')
  assert.equal(editingSeedValue({ result, keys: ['id'], changed: {}, drafts: [], pos: { row: -3, col: 1 } }), '')
})

test('composite keys preserve separators and updates target the edited row', () => {
  const result={columns:['a','b','value'],rows:[['a\0b','c','first'],['a','b\0c','second']],truncated:false,elapsedMs:0}
  const keys=['a','b']
  assert.notEqual(rowKey(result,keys,result.rows[0],0),rowKey(result,keys,result.rows[1],1))
  const changed=commitCellChange(result,keys,{}, {row:1,col:2},'edited')
  const output=gridDraftOperations({result,drafts:[],changed,rowKey:(row,index)=>rowKey(result,keys,row,index)})
  assert.equal(output.operations[0].original.value,'second')
  assert.notEqual(rowKey(result,keys,[null,'x'],0),rowKey(result,keys,['','x'],0))
})

test('SQL draft mapping retains source names and ignores rows absent from the owned result', () => {
  const draft = { id: 'new', values: { display: 'new' } }
  const output = gridDraftOperations({
    result: { columns: ['id', 'display'], rows: [['1', 'old']], truncated: false, elapsedMs: 0 },
    drafts: [draft], changed: { '1': { display: 'changed' }, stale: { display: 'unowned' } },
    rowKey: row => row[0], sourceValues: values => ({ name: values.display }),
    sourceObject: row => ({ id: row[0], name: row[1] }),
  })
  assert.equal(output.error, undefined)
  assert.deepEqual(output.operations, [
    { kind: 'insert', draftId: 'new', values: { name: 'new' } },
    { kind: 'update', rowKey: '1', values: { name: 'changed' }, original: { id: '1', name: 'old' } },
  ])
  assert.deepEqual(draft.values, { display: 'new' })
})

test('empty inserts after source mapping are rejected before write preparation', () => {
  const output = gridDraftOperations({ result: { columns: [], rows: [], truncated: false, elapsedMs: 0 },
    drafts: [{ id: 'new', values: { expression: 'not writable' } }], changed: {}, rowKey: () => '', sourceValues: () => ({}) })
  assert.match(output.error, /没有可提交字段/)
})

test('should 把已保存的单元格值原地并入结果 when 主键可定位', () => {
  // Arrange：两行数据，只改第一行的 value
  const result = { columns: ['id', 'value'], rows: [['1', 'old'], ['2', 'keep']], truncated: false, elapsedMs: 0 }
  const changed = { '["1"]': { value: 'saved' } }
  // Act
  const next = applySavedEdits({ result, keys: ['id'], changed, drafts: [], deletedKeys: [] })
  // Assert：值就地更新，其余行与列保持不变，输入结果不被修改
  assert.deepEqual(next.rows, [['1', 'saved'], ['2', 'keep']])
  assert.deepEqual(result.rows, [['1', 'old'], ['2', 'keep']])
  assert.equal(next.columns, result.columns)
})

test('should 移除已删除行并追加新增行 when 两者一起保存', () => {
  // Arrange
  const result = { columns: ['id', 'value'], rows: [['1', 'a'], ['2', 'b']], truncated: false, elapsedMs: 0 }
  const deletedKeys = [rowKey(result, ['id'], result.rows[0], 0)]
  const drafts = [{ id: 'new', values: { value: 'c' } }]
  // Act
  const next = applySavedEdits({ result, keys: ['id'], changed: {}, drafts, deletedKeys })
  // Assert：删除行不再出现，新增行按列顺序补 null
  assert.deepEqual(next.rows, [['2', 'b'], [null, 'c']])
})

test('should 无主键时按行号定位改动 when 结果集没有可靠键', () => {
  // Arrange：无主键时 rowKey 退化为 `#index`
  const result = { columns: ['value'], rows: [['first'], ['second']], truncated: false, elapsedMs: 0 }
  // Act
  const next = applySavedEdits({ result, keys: [], changed: { '#1': { value: 'saved' } }, drafts: [], deletedKeys: [] })
  // Assert
  assert.deepEqual(next.rows, [['first'], ['saved']])
})
