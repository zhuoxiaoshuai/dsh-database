import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorSelection, EditorState, Transaction } from '@codemirror/state'
import { toggleBlockComment } from '@codemirror/commands'
import { sql } from '@codemirror/lang-sql'
import { hasNextSnippetField, nextSnippetField } from '@codemirror/autocomplete'
import {
  cutSqlSelectionSpec,
  joinSelectedSql,
  pasteSqlSelectionSpec,
  selectedSqlSnapshot,
  selectedSqlText,
} from '../../../src/client/sql/editor-selection.ts'
import { resolveEditorHover } from '../../../src/client/sql/editor-hover.ts'
import { computeCompletion } from '../../../src/client/sql/completion/source.ts'
import { SQL_SNIPPET_TEMPLATES, sqlSnippetCompletions } from '../../../src/client/sql/completion/snippets.ts'

function stateWith(doc, ranges, mainIndex = 0) {
  return EditorState.create({
    doc,
    selection: EditorSelection.create(ranges, mainIndex),
    extensions: EditorState.allowMultipleSelections.of(true),
  })
}

function headlessView(state) {
  const view = { state }
  view.dispatch = spec => {
    view.state = spec instanceof Transaction ? spec.state : view.state.update(spec).state
  }
  return view
}

const column = (name, extra = {}) => ({ name, type: 'varchar(20)', comment: '', key: '', nullable: 'YES', extra: '', ...extra })

function hoverFixture() {
  const tables = {
    app: [
      { name: 'orders', kind: 'table', comment: '订单表' },
      { name: 'users', kind: 'table', comment: '' },
      { name: 'empty_cache', kind: 'view', comment: '未加载列' },
    ],
    archive: [{ name: 'orders', kind: 'table', comment: '归档订单' }],
  }
  const orderColumns = [
    { name: 'id', type: 'bigint', comment: '主键', key: 'PRI', nullable: false, extra: 'auto_increment' },
    { name: 'status', type: 'varchar(20)', comment: '订单状态', key: '', nullable: 'NO', defaultValue: 'new' },
    { name: 'user_id', type: 'bigint', comment: '用户 ID', key: '', nullable: 'NO' },
    ...Array.from({ length: 7 }, (_, index) => column(`extra_${index + 1}`)),
  ]
  const details = {
    'app.orders': { tableComment: '订单主表', columns: orderColumns },
    'app.users': { tableComment: '用户表', columns: [
      { name: 'id', type: 'bigint', key: 'PRI', nullable: false },
      column('name', { comment: '用户名' }),
    ] },
    'archive.orders': { tableComment: '归档订单表', columns: [column('archived_at', { type: 'datetime' })] },
  }
  const cache = {
    tablesSnapshot: (_connection, schema) => tables[schema],
    detailSnapshot: (_connection, schema, table) => details[`${schema}.${table}`],
    columnsSnapshot: (_connection, schema, table) => details[`${schema}.${table}`],
  }
  return {
    dialect: 'mysql',
    connection: { id: 'connection-1' },
    cache,
    schema: 'app',
    schemas: ['app', 'archive'],
  }
}

test('joinSelectedSql: inserts a newline only between identifier boundaries and keeps each block intact', () => {
  assert.equal(joinSelectedSql(['select * from a', 'where b = 1']), 'select * from a\nwhere b = 1')
  assert.equal(joinSelectedSql(['select * from a ', 'where b = 1']), 'select * from a where b = 1')
  assert.equal(joinSelectedSql(['select a,', 'b from t']), 'select a,b from t')
  assert.equal(joinSelectedSql(['', '  select 1  ', '']), '  select 1  ')
})

test('selectedSqlText: joins non-empty selection ranges in document order and ignores cursors', () => {
  const state = stateWith('SELECT a FROM t\nSELECT b FROM u', [
    EditorSelection.range(0, 8),
    EditorSelection.cursor(10),
    EditorSelection.range(16, 24),
  ])

  const snapshot = selectedSqlSnapshot(state)

  assert.equal(selectedSqlText(state), 'SELECT a\nSELECT b')
  assert.deepEqual(snapshot, { text: 'SELECT a\nSELECT b', empty: false })
})

test('selectedSqlSnapshot: reports an empty result when the selection only contains cursors', () => {
  const state = stateWith('SELECT 1', [EditorSelection.cursor(2), EditorSelection.cursor(8)])

  assert.deepEqual(selectedSqlSnapshot(state), { text: '', empty: true })
})

test('cutSqlSelectionSpec: removes every non-empty selection and leaves cursor-only selections untouched', () => {
  const state = stateWith('a b c', [
    EditorSelection.range(0, 1),
    EditorSelection.range(4, 5),
  ])

  const result = state.update(cutSqlSelectionSpec(state)).state

  assert.equal(result.doc.toString(), ' b ')
  assert.equal(result.selection.ranges.length, 2)
})

test('cutSqlSelectionSpec: returns undefined when there is no non-empty selection', () => {
  const state = stateWith('abc', [EditorSelection.cursor(1)])

  assert.equal(cutSqlSelectionSpec(state), undefined)
})

test('pasteSqlSelectionSpec: replaces all selections in one transaction and places cursors after inserted text', () => {
  const state = stateWith('foo bar', [
    EditorSelection.range(0, 3),
    EditorSelection.range(4, 7),
  ])

  const result = state.update(pasteSqlSelectionSpec(state, 'x')).state

  assert.equal(result.doc.toString(), 'x x')
  assert.deepEqual(result.selection.ranges.map(range => range.head), [1, 3])
})

test('resolveEditorHover: resolves an alias-qualified column from cached metadata', () => {
  const sql = 'SELECT o.status FROM orders o'

  const info = resolveEditorHover({ ...hoverFixture(), sql, offset: sql.indexOf('status') })

  assert.equal(info?.kind, 'column')
  assert.equal(info?.title, 'status')
  assert.equal(info?.badge, 'app.orders')
  assert.deepEqual(info?.rows, [
    { label: '类型', value: 'varchar(20)' },
    { label: '所属', value: 'app.orders' },
    { label: '注释', value: '订单状态' },
    { label: '属性', value: '非空 · 默认 new' },
  ])
})

test('resolveEditorHover: resolves an unqualified column when the query scope identifies one table', () => {
  const sql = 'SELECT name FROM users'

  const info = resolveEditorHover({ ...hoverFixture(), sql, offset: sql.indexOf('name') })

  assert.equal(info?.kind, 'column')
  assert.equal(info?.badge, 'app.users')
  assert.deepEqual(info?.rows[2], { label: '注释', value: '用户名' })
})

test('resolveEditorHover: resolves a table with comment and caps displayed columns with remaining count', () => {
  const sql = 'SELECT * FROM orders'

  const info = resolveEditorHover({ ...hoverFixture(), sql, offset: sql.indexOf('orders') })

  assert.equal(info?.kind, 'table')
  assert.equal(info?.title, 'app.orders')
  assert.equal(info?.badge, '表')
  assert.deepEqual(info?.rows, [{ label: '注释', value: '订单主表' }])
  assert.equal(info?.columns?.length, 8)
  assert.equal(info?.moreColumns, 2)
  assert.deepEqual(info?.columns?.[0], { name: 'id', type: 'bigint', key: '主键' })
})

test('resolveEditorHover: keeps table lookup inside the active schema and resolves an explicit schema prefix', () => {
  const fixture = hoverFixture()
  const current = 'SELECT * FROM orders'
  const archive = 'SELECT * FROM archive.orders'

  const currentInfo = resolveEditorHover({ ...fixture, sql: current, offset: current.indexOf('orders') })
  const archiveInfo = resolveEditorHover({ ...fixture, sql: archive, offset: archive.indexOf('orders') })

  assert.equal(currentInfo?.title, 'app.orders')
  assert.equal(archiveInfo?.title, 'archive.orders')
  assert.deepEqual(archiveInfo?.rows, [{ label: '注释', value: '归档订单表' }])
})

test('resolveEditorHover: integrates hover on an alias prefix to show the underlying table', () => {
  const sql = 'SELECT o.id FROM orders o'

  const info = resolveEditorHover({ ...hoverFixture(), sql, offset: sql.indexOf('o.') })

  assert.equal(info?.kind, 'table')
  assert.equal(info?.title, 'app.orders')
})

test('resolveEditorHover: returns undefined for ambiguous unqualified columns and uncached metadata', () => {
  const fixture = hoverFixture()
  const ambiguousSql = 'SELECT id FROM orders o JOIN users u ON o.user_id = u.id'
  const uncachedSql = 'SELECT * FROM empty_cache'

  assert.equal(resolveEditorHover({ ...fixture, sql: ambiguousSql, offset: ambiguousSql.indexOf('id') }), undefined)
  assert.deepEqual(resolveEditorHover({ ...fixture, sql: uncachedSql, offset: uncachedSql.indexOf('empty_cache') })?.columns, undefined)
  assert.equal(resolveEditorHover({ ...fixture, connection: undefined, sql: uncachedSql, offset: uncachedSql.indexOf('empty_cache') }), undefined)
})

test('resolveEditorHover: returns undefined inside comments and string literals', () => {
  const fixture = hoverFixture()
  const commentSql = 'SELECT o.id /* status */ FROM orders o'
  const stringSql = "SELECT * FROM orders WHERE status = 'orders'"

  assert.equal(resolveEditorHover({ ...fixture, sql: commentSql, offset: commentSql.indexOf('status') }), undefined)
  assert.equal(resolveEditorHover({ ...fixture, sql: stringSql, offset: stringSql.lastIndexOf('orders') }), undefined)
})

test('sqlSnippetCompletions: matches snippet prefixes case-insensitively and ignores empty input', () => {
  assert.deepEqual(sqlSnippetCompletions('').map(item => item.label), [])
  assert.deepEqual(sqlSnippetCompletions('SE').map(item => item.label), ['sel'])
  assert.deepEqual(sqlSnippetCompletions('l').map(item => item.label), ['lj'])
  assert.deepEqual(SQL_SNIPPET_TEMPLATES.map(item => item.prefix), ['sel', 'ins', 'upd', 'del', 'join', 'lj', 'cte', 'case'])
})

test('computeCompletion: appends matching SQL snippets after regular candidates and hides them in qualified positions', () => {
  const live = { dialect: 'mysql', schema: '' }

  const regular = computeCompletion(live, 'se', 2, 'se', true)
  const qualified = computeCompletion(live, 'SELECT t.se', 11, 'se', true)
  const literal = computeCompletion(live, "SELECT 'sel'", 12, 'sel', true)

  const labels = regular?.options.map(item => item.label) || []
  assert.ok(labels.indexOf('sel') > labels.indexOf('SELECT'))
  assert.equal(regular?.options.find(item => item.label === 'sel')?.detail, 'SQL 模板')
  assert.equal(typeof regular?.options.find(item => item.label === 'sel')?.apply, 'function')
  assert.equal(qualified?.options.some(item => item.type === 'snippet'), false)
  assert.equal(literal?.options.some(item => item.type === 'snippet'), false)
})

test('computeCompletion: hides snippets inside comments', () => {
  const result = computeCompletion({ dialect: 'mysql', schema: '' }, 'SELECT /* sel */ 1', 13, 'sel', true)

  assert.equal(result?.options.some(item => item.type === 'snippet'), false)
})

test('SQL snippets: applying sel creates placeholders in order and Tab advances through them', () => {
  const completion = sqlSnippetCompletions('sel')[0]
  const view = headlessView(EditorState.create({ doc: '' }))

  completion.apply(view, completion, 0, 0)

  assert.equal(view.state.doc.toString(), 'SELECT  FROM  WHERE ')
  assert.equal(view.state.selection.main.head, 7)
  assert.equal(hasNextSnippetField(view.state), true)

  const nextField = () => nextSnippetField({
    state: view.state,
    dispatch: transaction => { view.state = view.state.update(transaction).state },
  })

  assert.equal(nextField(), true)
  assert.equal(view.state.selection.main.head, 13)
  assert.equal(nextField(), true)
  assert.equal(view.state.selection.main.head, 20)
  assert.equal(hasNextSnippetField(view.state), false)
})

test('toggleBlockComment: wraps the selected SQL and unwraps an existing block comment', () => {
  const doc = 'select id from users'
  const view = headlessView(EditorState.create({
    doc,
    selection: EditorSelection.single(0, 6),
    extensions: sql(),
  }))

  assert.equal(toggleBlockComment(view), true)
  assert.equal(view.state.doc.toString(), '/* select */ id from users')

  view.state = EditorState.create({
    doc: '/* select */',
    selection: EditorSelection.single(0, '/* select */'.length),
    extensions: sql(),
  })
  assert.equal(toggleBlockComment(view), true)
  assert.equal(view.state.doc.toString(), 'select')
})