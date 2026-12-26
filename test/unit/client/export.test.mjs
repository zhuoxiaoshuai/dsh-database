import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorSelection, EditorState, Transaction } from '@codemirror/state'
import { duplicateSelectionOrLine, insertFlushNewline, editorInputAssistExtensions, editorInputAssistKeymap, toggleLineCommentAtLineStart } from '../../../src/client/workspace/parts/controls/text-editor-extensions.ts'
import { insertBracket, closeBracketsKeymap, startCompletion, completionStatus, pickedCompletion } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { EditorView, keymap } from '@codemirror/view'
import { externalTextSync, hasUserTextChange } from '../../../src/client/workspace/parts/hooks/editor-host.ts'
import { completionOptionSignature, createCompletionInteraction, createCompletionOptionReuse } from '../../../src/client/completion/interaction.ts'
import { executeDmlOp, saveDmlOperations } from '../../../src/client/execute-dml.ts'
import { collectAllPages, EXPORT_ALL_MAX_ROWS } from '../../../src/client/sql/export-all.ts'
import { formatTsv, cellsInSelection } from '../../../src/client/grid-copy/format.ts'
import { canPinColumns, columnsBetween, orderByPinned, pinColumnNames, pinnedIndices, unpinColumnNames } from '../../../src/client/grid-column-order.ts'

// ---- editor-duplicate-shortcut.test.mjs ----
{
/** 无 DOM 的视图替身：命令只用到 state 与 dispatch(spec)。 */
function headlessView(state) {
  const view = { state, dispatch(spec) { view.state = view.state.update(spec).state } }
  return view
}
const range = (view, index = 0) => {
  const selected = view.state.selection.ranges[index]
  return [selected.from, selected.to]
}

test('should duplicate the selected text when Ctrl+D runs with a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'SELECT 1', selection: EditorSelection.range(0, 8) }))

  // Act
  const handled = duplicateSelectionOrLine(view)

  // Assert
  assert.equal(handled, true)
  assert.equal(view.state.doc.toString(), 'SELECT 1SELECT 1')
  assert.deepEqual(range(view), [8, 16])
})

test('should duplicate a multi-line selection as-is when it spans lines', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'a\nb\nc', selection: EditorSelection.range(0, 3) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), 'a\nba\nb\nc')
  assert.deepEqual(range(view), [3, 6])
})

test('should duplicate the whole line and keep the same column when Ctrl+D runs without a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: '  SELECT 1\nFROM t', selection: EditorSelection.cursor(5) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), '  SELECT 1\n  SELECT 1\nFROM t')
  assert.deepEqual(range(view), [16, 16])
})

test('should duplicate the last line without a trailing newline when it is the final line', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'abc', selection: EditorSelection.cursor(1) }))

  // Act
  duplicateSelectionOrLine(view)

  // Assert
  assert.equal(view.state.doc.toString(), 'abc\nabc')
  assert.deepEqual(range(view), [5, 5])
})

test('should insert a flush-left newline when Enter runs on an indented line', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: '  SELECT 1', selection: EditorSelection.cursor(2) }))

  // Act
  const handled = insertFlushNewline(view)

  // Assert
  assert.equal(handled, true)
  assert.equal(view.state.doc.toString(), '  \nSELECT 1')
  const head = view.state.selection.main.head
  assert.equal(head, 3)
  // 新行行首即光标位置，前面没有继承缩进。
  assert.equal(view.state.doc.lineAt(head).from, head)
})

test('should replace the selection with a single newline when Enter runs with a selection', () => {
  // Arrange
  const view = headlessView(EditorState.create({ doc: 'ab', selection: EditorSelection.range(0, 2) }))

  // Act
  insertFlushNewline(view)

  // Assert
  assert.equal(view.state.doc.toString(), '\n')
  assert.deepEqual(range(view), [1, 1])
})

test('should leave read-only documents untouched when the shortcuts run', () => {
  // Arrange
  const view = headlessView(EditorState.create({
    doc: 'abc',
    selection: EditorSelection.cursor(1),
    extensions: EditorState.readOnly.of(true),
  }))

  // Act & Assert
  assert.equal(duplicateSelectionOrLine(view), false)
  assert.equal(insertFlushNewline(view), false)
  assert.equal(view.state.doc.toString(), 'abc')
})
}

// ---- editor-input-assist.test.mjs ----
{
function withAssist(doc, selection) {
  const extensions = [...editorInputAssistExtensions()]
  let state = EditorState.create({ doc, selection, extensions })
  const view = { get state() { return state }, dispatch(spec) { state = state.update(spec).state } }
  return { get state() { return state }, view }
}

test('shared editor assist closes quotes and brackets from the input transaction', () => {
  const { state } = withAssist('SELECT ', EditorSelection.cursor(7))
  const transaction = insertBracket(state, "'")
  assert.ok(transaction)
  const next = state.update(transaction).state
  assert.equal(next.doc.toString(), "SELECT ''")
  assert.equal(next.selection.main.head, 8)
})

test('shared editor assist wraps the current selection and skips a typed closing symbol after an opening bracket', () => {
  const { state } = withAssist('name', EditorSelection.range(0, 4))
  const wrapped = state.update(insertBracket(state, '(')).state
  assert.equal(wrapped.doc.toString(), '(name)')
  assert.deepEqual([wrapped.selection.main.from, wrapped.selection.main.to], [1, 5])

  const empty = withAssist('', EditorSelection.cursor(0))
  const opened = empty.state.update(insertBracket(empty.state, '(')).state
  assert.equal(opened.doc.toString(), '()')
  const skipped = opened.update(insertBracket(opened, ')')).state
  assert.equal(skipped.doc.toString(), '()')
  assert.equal(skipped.selection.main.head, 2)
})

test('shared editor assist keymap deletes an empty pair and is exposed for reuse before defaultKeymap', () => {
  assert.equal(editorInputAssistKeymap, closeBracketsKeymap)
  const { state, view } = withAssist('()', EditorSelection.cursor(1))
  const binding = editorInputAssistKeymap.find(item => item.key === 'Backspace')
  assert.ok(binding)
  assert.equal(binding.run(view), true)
  assert.equal(view.state.doc.toString(), '')
  assert.equal(view.state.selection.main.head, 0)
  assert.equal(state.doc.toString(), '()')
})
}

// ---- editor-interactions.test.mjs ----
{
function headlessView(state) {
  const view = { state, dispatch(spec) { view.state = view.state.update(spec).state } }
  return view
}

test('the line comment command inserts and removes the marker at the absolute line start', () => {
  let view = headlessView(EditorState.create({ doc: 'SELECT 1', selection: EditorSelection.single(0) }))
  assert.equal(toggleLineCommentAtLineStart('--')(view), true)
  assert.match(view.state.doc.toString(), /^-- SELECT 1$/)
  view = headlessView(view.state)
  assert.equal(toggleLineCommentAtLineStart('--')(view), true)
  assert.match(view.state.doc.toString(), /^SELECT 1$/)
})

test('external editor sync neither reports user edits nor enters undo history', () => {
  let state = EditorState.create({ doc: 'initial', extensions: history() })
  const remote = state.update({ changes: { from: 0, to: state.doc.length, insert: 'AI query' }, annotations: [externalTextSync.of(true), Transaction.addToHistory.of(false)] })
  assert.equal(hasUserTextChange({ transactions: [remote] }), false)
  state = remote.state
  const typed = state.update({ changes: { from: state.doc.length, insert: '!' } })
  assert.equal(hasUserTextChange({ transactions: [typed] }), true)
  state = typed.state
  const target = { get state() { return state }, dispatch(transaction) { assert.equal(hasUserTextChange({ transactions: [transaction] }), true); state = transaction.state } }
  assert.equal(undo(target), true)
  assert.equal(state.doc.toString(), 'AI query')
  assert.equal(undo(target), false)
})

test('shared completion interaction attaches and removes its tooltip pointer listener', () => {
  const original = globalThis.document
  const listeners = new Map()
  globalThis.document = {
    body: {},
    addEventListener(name, listener, capture) { assert.equal(capture, true); listeners.set(name, listener) },
    removeEventListener(name, listener, capture) { assert.equal(capture, true); assert.equal(listeners.get(name), listener); listeners.delete(name) },
  }
  try {
    const interaction = createCompletionInteraction(() => null)
    assert.ok(interaction.extensions.length >= 3)
    assert.ok(listeners.has('mousedown'))
    interaction.dispose()
    assert.equal(listeners.size, 0)
  } finally {
    globalThis.document = original
  }
})

test('Ctrl-Space starts completion unless the IME is composing', () => {
  const original = globalThis.document
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }
  try {
    const interaction = createCompletionInteraction(() => context => ({ from: context.pos, options: [{ label: 'users' }] }))
    const view = { composing: false, state: EditorState.create({ doc: 'SELECT * FROM ', extensions: interaction.extensions }), dispatch(spec) { this.state = this.state.update(spec).state } }
    const binding = view.state.facet(keymap).flat().find(item => item.key === 'Ctrl-Space')
    assert.ok(binding)
    view.composing = true
    assert.equal(binding.run(view), false)
    view.composing = false
    assert.equal(binding.run(view), true)
    interaction.dispose()
  } finally { globalThis.document = original }
})

test('equivalent completion candidates keep object identity while detail updates refresh the signature', () => {
  const reuse = createCompletionOptionReuse()
  const result = detail => ({ from: 0, to: 2, options: [{ label: 'cache:local', apply: 'cache:local', type: 'key', detail }] })
  const first = reuse(result('本页已扫描'))
  const signature = completionOptionSignature(first)
  const second = reuse(result('本页已扫描'))
  assert.equal(second.options[0], first.options[0])
  assert.equal(completionOptionSignature(second), signature)
  const changed = reuse(result('本次限量扫描'))
  assert.equal(changed.options[0], first.options[0])
  assert.equal(changed.options[0].detail, '本次限量扫描')
  assert.notEqual(completionOptionSignature(changed), signature)
})

test('shared completion interaction reports only accepted candidate transactions', () => {
  const original = globalThis.document
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }
  try {
    const accepted = []
    const interaction = createCompletionInteraction(() => null, { onAcceptCompletion: completion => accepted.push(completion) })
    const state = EditorState.create({ doc: 'SELECT ', extensions: interaction.extensions })
    const [listener] = state.facet(EditorView.updateListener)
    assert.equal(typeof listener, 'function')

    const completion = { label: 'users' }
    const acceptedTransaction = state.update({ annotations: pickedCompletion.of(completion) })
    listener({ transactions: [acceptedTransaction] })
    assert.deepEqual(accepted, [completion])

    const ordinaryTransaction = state.update({ changes: { from: 0, insert: 'x' } })
    listener({ transactions: [ordinaryTransaction] })
    assert.deepEqual(accepted, [completion])
    interaction.dispose()
  } finally {
    globalThis.document = original
  }
})

test('pending completion has no usable selection and must not consume arrows, Enter or Tab, including IME', () => {
  const original = globalThis.document
  globalThis.document = { body: {}, addEventListener() {}, removeEventListener() {} }
  try {
    const interaction = createCompletionInteraction(() => null)
    const view = { composing: false, state: EditorState.create({ extensions: interaction.extensions }), dispatch(spec) { this.state = this.state.update(spec).state } }
    startCompletion(view)
    assert.equal(completionStatus(view.state), 'pending')
    const bindings = view.state.facet(keymap).flat()
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Tab']) {
      assert.equal(bindings.find(binding => binding.key === key).run(view), false)
      view.composing = true; assert.equal(bindings.find(binding => binding.key === key).run(view), false); view.composing = false
    }
    interaction.dispose()
  } finally { globalThis.document = original }
})
}

// ---- execute-dml.test.mjs ----
{
test('grid save previews then executes without surfacing SQL to the caller', async () => {
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input.kind)
      if (input.kind === 'preview') return { id: 'r1', sql: 'UPDATE t SET a=?' }
      if (input.kind === 'execute') return { status: 'success' }
      return {}
    },
  }
  await executeDmlOp(bridge, { id: 'c1' }, 'app', 'orders', { kind: 'update', values: { a: '1' }, original: { id: '9', a: '0' } })
  assert.deepEqual(calls, ['preview', 'execute'])
})

test('failed execute rejects the preview ticket', async () => {
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input.kind)
      if (input.kind === 'preview') return { id: 'r1' }
      if (input.kind === 'execute') throw new Error('记录已被其他会话修改或删除，本次已回滚；请保留草稿并刷新。')
      return {}
    },
  }
  await assert.rejects(
    () => executeDmlOp(bridge, { id: 'c1' }, 'app', 'orders', { kind: 'update', values: { a: '1' }, original: { id: '9' } }),
    /其他会话/,
  )
  assert.deepEqual(calls, ['preview', 'execute', 'reject'])
})

for (const outcome of ['missing', 'unknown', 'failed', 'rollback']) {
  test(`grid ${outcome} receipt keeps the original draft and freezes only uncertain writes`, async () => {
    const connection = { id: 'one', name: 'first', generation: 'g1' }
    const operations = [{ kind: 'insert', values: { label: 'first' } }, { kind: 'insert', values: { label: 'later' } }]
    const calls = []
    const bridge = { maintenance: async (owner, input) => {
      assert.equal(owner, connection)
      calls.push(input)
      if (input.kind === 'preview') return { id: 'ticket', sql: 'insert', params: ['first'], executionId: 'write' }
      if (input.kind === 'reject') throw new Error('cleanup failed')
      if (outcome === 'missing') throw new Error('lost')
      if (outcome === 'rollback') throw Object.assign(new Error('rollback'), { effect: 'none' })
      return { status: outcome }
    } }
    const save = () => saveDmlOperations(operations, op => executeDmlOp(bridge, connection, 'app', 'a', op), assert.fail)
    const uncertain = outcome === 'missing' || outcome === 'unknown'
    await assert.rejects(save(), error => {
      assert.equal(error.effect, uncertain ? 'unknown' : 'none')
      if (uncertain) {
        const { createdAt, ...evidence } = error.unknownWrite
        assert.ok(Number.isFinite(Date.parse(createdAt)))
        assert.deepEqual(evidence, { connectionId: 'one', connectionName: 'first', generation: 'g1',
          schema: 'app', table: 'a', sql: 'insert', params: ['first'], previewId: 'ticket', executionId: 'write' })
      } else assert.equal(error.unknownWrite, undefined)
      return true
    })
    assert.equal(operations.length, 2)
    assert.equal(!!operations[0].unknown, uncertain)
    assert.equal(operations[1].unknown, undefined)
    if (uncertain) await assert.rejects(save(), /不能再次提交/)
    assert.deepEqual(calls.slice(1), [{ kind: 'execute', id: 'ticket', confirmed: true }, { kind: 'reject', id: 'ticket' }])
  })
}
}

// ---- export.test.mjs ----
{
/** 构造一页自动分页结果的最小字段集。 */
function page(rows, options = {}) {
  return {
    columns: options.columns ?? ['id', 'name'],
    rows,
    truncated: options.truncated ?? true,
    elapsedMs: options.elapsedMs ?? 10,
    ...(options.paged === false ? {} : { paged: true }),
    ...(options.page === undefined ? {} : { page: options.page }),
  }
}

test('should merge rows in order and take columns from the first page when every page is fetched', async () => {
  // Arrange：2 个满页 + 1 个短页，列名故意在后续页变化以验证只用第一页。
  const pages = [
    page([[1, 'a'], [2, 'b']], { columns: ['id', 'name'], page: 0 }),
    page([[3, 'c'], [4, 'd']], { columns: ['other'], page: 1 }),
    page([[5, 'e']], { columns: [], truncated: false, page: 2 }),
  ]
  const requested = []
  const progress = []

  // Act
  const result = await collectAllPages({
    fetchPage: async index => { requested.push(index); return pages[index] },
    onProgress: (rowsRead, pageIndex) => progress.push([rowsRead, pageIndex]),
  })

  // Assert
  assert.deepEqual(requested, [0, 1, 2])
  assert.deepEqual(result.columns, ['id', 'name'])
  assert.deepEqual(result.rows, [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd'], [5, 'e']])
  assert.equal(result.truncated, false)
  assert.equal(result.pages, 3)
  assert.equal(result.elapsedMs, 30)
  assert.deepEqual(progress, [[2, 0], [4, 1], [5, 2]])
})

test('should stop at the row cap and not request another page when rows reach the limit', async () => {
  // Arrange：每页 200 行，250 页正好 50000 行；第 251 页必须永远不被请求。
  const requested = []
  const fetchPage = async index => {
    requested.push(index)
    return page(Array.from({ length: 200 }, (_, offset) => [index * 200 + offset, `row-${index * 200 + offset}`]))
  }

  // Act
  const result = await collectAllPages({ fetchPage })

  // Assert
  assert.equal(result.rows.length, EXPORT_ALL_MAX_ROWS)
  assert.equal(result.truncated, true)
  assert.equal(result.pages, 250)
  assert.deepEqual(requested, Array.from({ length: 250 }, (_, index) => index))
  assert.deepEqual(result.rows[0], [0, 'row-0'])
  assert.deepEqual(result.rows.at(-1), [EXPORT_ALL_MAX_ROWS - 1, `row-${EXPORT_ALL_MAX_ROWS - 1}`])
})

test('should reject with AbortError and stop requesting when the signal aborts after the first page', async () => {
  // Arrange：第一页返回前主动取消，模拟用户点「取消导出」。
  const controller = new AbortController()
  const requested = []

  // Act
  const running = collectAllPages({
    signal: controller.signal,
    fetchPage: async index => {
      requested.push(index)
      controller.abort()
      return page([[1, 'a']])
    },
  })

  // Assert
  await assert.rejects(running, error => error?.name === 'AbortError')
  assert.deepEqual(requested, [0])
})

test('should read only one page when the result is not paged', async () => {
  // Arrange：单次聚合查询没有分页能力，即使后续页可构造也不应再请求。
  const requested = []
  const pages = [
    page([[1, 'a'], [2, 'b']], { paged: false, truncated: false }),
    page([[3, 'c']]),
  ]

  // Act
  const result = await collectAllPages({
    fetchPage: async index => { requested.push(index); return pages[index] },
  })

  // Assert
  assert.deepEqual(requested, [0])
  assert.deepEqual(result.rows, [[1, 'a'], [2, 'b']])
  assert.equal(result.pages, 1)
  assert.equal(result.truncated, false)
})

test('tsv cells quote tabs, newlines and embedded quotes', () => {
  assert.equal(formatTsv(['a\tb', 'quote"'], [['x\ny', 'z\r\nw']], 'both'),
    '"a\tb"\t"quote"""\n"x\ny"\t"z\r\nw"')
  assert.equal(formatTsv(['empty', 'null'], [['', null]], 'both'), 'empty\tnull\n""\tNULL')
})
}

// ---- grid-column-order.test.mjs ----
{
const COLUMNS = ['id', 'name', 'city', 'amount']

test('orderByPinned moves pinned columns to the front in pin order and keeps the rest in result order', () => {
  assert.deepEqual(orderByPinned(COLUMNS, ['city']), [2, 0, 1, 3])
  assert.deepEqual(orderByPinned(COLUMNS, ['amount', 'id']), [3, 0, 1, 2])
})

test('orderByPinned leaves rendering untouched when nothing is pinned', () => {
  assert.equal(orderByPinned(COLUMNS, undefined), undefined)
  assert.equal(orderByPinned(COLUMNS, []), undefined)
})

test('orderByPinned ignores names that no longer exist in the result', () => {
  assert.deepEqual(orderByPinned(COLUMNS, ['gone', 'name']), [1, 0, 2, 3])
  assert.equal(orderByPinned(COLUMNS, ['gone']), undefined)
})

test('pinnedIndices resolves names once and keeps the stored order', () => {
  assert.deepEqual(pinnedIndices(COLUMNS, ['name', 'name', 'id']), [1, 0])
  assert.deepEqual(pinnedIndices(COLUMNS, ['nope']), [])
})

test('pinColumnNames appends new names and never duplicates an existing pin', () => {
  assert.deepEqual(pinColumnNames(undefined, ['name']), ['name'])
  assert.deepEqual(pinColumnNames(['name'], ['name', 'id']), ['name', 'id'])
})

test('unpinColumnNames drops the column so it falls back to its original position', () => {
  const pinned = unpinColumnNames(['name', 'id'], ['name'])
  assert.deepEqual(pinned, ['id'])
  assert.deepEqual(orderByPinned(COLUMNS, pinned), [0, 1, 2, 3])
})

test('columnsBetween follows display order and stays undefined for an identity layout', () => {
  assert.equal(columnsBetween(undefined, 0, 2), undefined)
  assert.equal(columnsBetween([0, 1, 2, 3], 0, 2), undefined)
  // city 置顶后显示位是 [2,0,1,3]：从 city 框到 name 应得到 {city, id, name}，而不是下标区间 1..2。
  assert.deepEqual(columnsBetween([2, 0, 1, 3], 2, 1), [2, 0, 1])
  assert.deepEqual(columnsBetween([2, 0, 1, 3], 1, 2), [2, 0, 1])
})

test('columnsBetween reports nothing when a column cannot be located', () => {
  assert.equal(columnsBetween([2, 0, 1, 3], 2, 9), undefined)
})

test('canPinColumns rejects duplicate or empty names because pins are resolved by name', () => {
  assert.equal(canPinColumns(COLUMNS), true)
  assert.equal(canPinColumns(['id', 'id']), false)
  assert.equal(canPinColumns(['id', '']), false)
  assert.equal(canPinColumns([]), false)
})

test('copy follows the displayed column order once a pinned order is active', () => {
  const result = { columns: ['id', 'name', 'city'], rows: [['1', 'amy', 'bj']] }
  const order = [2, 0, 1]
  const grid = cellsInSelection(result, [], {}, [], { kind: 'range', r1: 0, c1: 0, r2: 0, c2: 2, columns: order }, [], 'range', order)
  assert.deepEqual(grid.columns, ['city', 'id', 'name'])
  assert.deepEqual(grid.rows, [['bj', '1', 'amy']])
  // 不传 order 时保持原契约：按下标升序输出。
  const plain = cellsInSelection(result, [], {}, [], { kind: 'range', r1: 0, c1: 0, r2: 0, c2: 2 })
  assert.deepEqual(plain.columns, ['id', 'name', 'city'])
})
}
