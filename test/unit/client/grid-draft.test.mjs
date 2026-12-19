import test from 'node:test'
import assert from 'node:assert/strict'
import { gridDraftOperations, applySavedEdits, rowKey, commitCellChange, editingSeedValue, createGridDraftHistory, recordGridDraft, replaceGridDraftCurrent, undoGridDraft, redoGridDraft, GRID_DRAFT_HISTORY_LIMIT, emptyGridDraftState } from '../../../src/client/editable-grid-state.ts'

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

test('should 记录草稿快照并忽略相同状态的重复写入', () => {
  const initial = createGridDraftHistory()
  const changed = { date: { value: '2026-12-19' } }
  const once = recordGridDraft(initial, { ...emptyGridDraftState(), changed })
  const again = recordGridDraft(once, { ...emptyGridDraftState(), changed })
  assert.equal(once.past.length, 1)
  assert.deepEqual(once.current.changed, changed)
  assert.equal(again, once)
})

test('should 撤销与重做在草稿快照之间往返', () => {
  const first = recordGridDraft(createGridDraftHistory(), { ...emptyGridDraftState(), changed: { a: { value: '1' } } })
  const second = recordGridDraft(first, { ...emptyGridDraftState(), draftRows: [{ id: 'd', values: { value: '2' } }] })
  const undone = undoGridDraft(second)
  assert.deepEqual(undone.current.changed, { a: { value: '1' } })
  assert.equal(undone.past.length, 1)
  assert.equal(undone.future.length, 1)
  const redone = redoGridDraft(undone)
  assert.deepEqual(redone.current.draftRows, [{ id: 'd', values: { value: '2' } }])
  assert.equal(redone.future.length, 0)
  const firstUndo = undoGridDraft(undone)
  assert.deepEqual(firstUndo.current.changed, {})
  assert.equal(firstUndo.past.length, 0)
  assert.equal(undoGridDraft(createGridDraftHistory()).past.length, 0)
  assert.equal(redoGridDraft(createGridDraftHistory()).future.length, 0)
})

test('should 新操作截断重做栈 when 撤销后继续编辑', () => {
  const one = recordGridDraft(createGridDraftHistory(), { ...emptyGridDraftState(), changed: { a: { value: '1' } } })
  const two = recordGridDraft(one, { ...emptyGridDraftState(), changed: { a: { value: '2' } } })
  const undone = undoGridDraft(two)
  const branch = recordGridDraft(undone, { ...emptyGridDraftState(), deletedRows: { '#0': 0 } })
  assert.equal(branch.future.length, 0)
  assert.deepEqual(branch.current.deletedRows, { '#0': 0 })
})

test('should 限制历史步数 when 连续提交超过上限', () => {
  let history = createGridDraftHistory()
  for (let step = 1; step <= GRID_DRAFT_HISTORY_LIMIT + 5; step += 1) {
    history = recordGridDraft(history, { ...emptyGridDraftState(), changed: { a: { value: String(step) } } })
  }
  assert.equal(history.past.length, GRID_DRAFT_HISTORY_LIMIT)
  assert.equal(history.past[0].changed.a.value, '5')
})

test('should 只替换当前态并保留历史栈 when 保存中内部同步草稿', () => {
  const one = recordGridDraft(createGridDraftHistory(), { ...emptyGridDraftState(), changed: { a: { value: '1' } } })
  const two = recordGridDraft(one, { ...emptyGridDraftState(), changed: { a: { value: '2' } } })
  const synced = replaceGridDraftCurrent(two, { ...emptyGridDraftState(), changed: { a: { value: 'saved' } } })
  assert.equal(synced.past.length, 2)
  assert.equal(synced.current.changed.a.value, 'saved')
  assert.equal(replaceGridDraftCurrent(synced, synced.current), synced)
})
