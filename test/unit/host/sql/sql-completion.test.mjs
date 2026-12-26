import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeContext, buildCompletion, enumerateStatements, isInsideCommentOrLiteral, locateCompletionStatement, locateStatement, matchSuggestion, opensTableSlot, resolveScope, shouldOfferCompletions } from '../../../../src/client/sql/completion/engine.ts'
import { MATCH_TIER } from '../../../../src/shared/search-match.mjs'

const suggestionsOf = input => buildCompletion(input).suggestions
const matches = (query, item) => matchSuggestion(query, item).score > 0

const tables = [{ name: 'user', kind: 'table' }, { name: 'order_info', kind: 'table' }, { name: 'v_user', kind: 'view' }]
const columns = {
  user: [{ name: 'id', type: 'bigint' }, { name: 'username', type: 'varchar(100)' }],
  order_info: [{ name: 'id', type: 'bigint' }, { name: 'user_id', type: 'bigint' }, { name: 'order_no', type: 'varchar(32)' }],
}

test('FROM completes tables and views', () => {
  const sql = 'SELECT *\nFROM '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions.map(item => item.label).sort(), ['order_info', 'user', 'v_user'])
})

test('JOIN also suggests views', () => {
  const sql = 'SELECT * FROM user JOIN '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.label === 'v_user'))
})

test('INSERT INTO does not suggest views', () => {
  const sql = 'INSERT INTO '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions.map(item => item.label).sort(), ['order_info', 'user'])
})

test('alias qualifier only returns that table columns', () => {
  const sql = 'SELECT u.\nFROM user u'
  const offset = sql.indexOf('.') + 1
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, offset),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions.map(item => item.label), ['id', 'username'])
})

test('unqualified SELECT uses scoped alias.column', () => {
  const sql = 'SELECT \nFROM user u\nJOIN order_info o ON o.user_id = u.id'
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  // 插入文本仍带别名前缀；label 自「防截断」改动起只显示列名，来源别名移到 detail（engine.ts columnSuggestion）。
  assert.ok(suggestions.some(item => item.insert === 'u.id'))
  assert.ok(suggestions.some(item => item.insert === 'o.order_no'))
  assert.ok(suggestions.some(item => item.insert === 'u.id' && (item.detail || '').startsWith('u ·')))
  assert.ok(suggestions.some(item => item.insert === 'o.id' && (item.detail || '').startsWith('o ·')))
  assert.ok(!suggestions.some(item => item.insert === 'id'))
})

test('should complete bare column names when the single table has no alias', () => {
  const sql = 'SELECT \nFROM user\nWHERE '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.insert === 'id'))
  assert.ok(suggestions.some(item => item.insert === 'username'))
  assert.ok(!suggestions.some(item => item.insert === 'user.id'))
})

test('should complete alias-prefixed columns when the single table has an alias', () => {
  const sql = 'SELECT \nFROM user u'
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.insert === 'u.id'))
  assert.ok(!suggestions.some(item => item.insert === 'id'))
})

test('AND after WHERE completes alias.column', () => {
  const sql = "SELECT * FROM hotels a WHERE id = '1' AND n"
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'XIE_CHENG',
    tables: [{ name: 'hotels', kind: 'table' }],
    columnsOf: name => name === 'hotels' ? [{ name: 'id', type: 'int' }, { name: 'name', type: 'varchar(255)' }, { name: 'location', type: 'varchar(255)' }] : undefined,
  })
  const name = suggestions.find(item => item.insert === 'a.name')
  assert.ok(name)
  assert.equal(name.insert, 'a.name')
  assert.ok(matches('n', name))
  assert.ok(matches('a', name))
  assert.ok(matches('a.n', name))
  assert.ok(!matches('x', name))
})

test('partial alias.column still uses qualifier columns', () => {
  const sql = 'SELECT u.i FROM user u'
  const offset = sql.indexOf('.i') + 2
  const ctx = analyzeContext(sql, offset)
  assert.equal(ctx.type, 'column')
  assert.equal(ctx.qualifier, 'u')
  const suggestions = suggestionsOf({
    context: ctx,
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.equal(suggestions.find(item => item.label === 'id')?.insert, 'id')
})

test('empty prefix offers table completions after FROM/JOIN but not after SELECT', () => {
  const fromSql = 'SELECT * FROM '
  assert.equal(shouldOfferCompletions('', false, analyzeContext(fromSql, fromSql.length)), true)
  const joinSql = 'SELECT * FROM user JOIN '
  assert.equal(shouldOfferCompletions('', false, analyzeContext(joinSql, joinSql.length)), true)
  assert.equal(shouldOfferCompletions('u', false, analyzeContext('SELECT * FROM u', 'SELECT * FROM u'.length)), true)
  const selectSql = 'SELECT '
  assert.equal(shouldOfferCompletions('', false, analyzeContext(selectSql, selectSql.length)), false)
  assert.equal(shouldOfferCompletions('', true, analyzeContext(selectSql, selectSql.length)), true)
  const dotted = 'SELECT u.\nFROM user u'
  const offset = dotted.indexOf('.') + 1
  assert.equal(shouldOfferCompletions('', false, analyzeContext(dotted, offset)), true)
  const qualified = 'SELECT * FROM biz.'
  assert.equal(analyzeContext(qualified, qualified.length).type, 'table')
})

test('qualified FROM table then space leaves the table slot', () => {
  const sql = 'SELECT * FROM biz.user '
  const ctx = analyzeContext(sql, sql.length)
  assert.equal(ctx.type, 'keyword')
  const suggestions = suggestionsOf({
    context: ctx,
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.label === 'WHERE'))
})

test('FROM partial token still completes tables', () => {
  const sql = 'SELECT * FROM use'
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.label === 'user'))
  assert.ok(!suggestions.some(item => item.kind === 'keyword'))
})

test('SELECT list offers FROM keyword and table-opening keywords expose bare keyword text', () => {
  const sql = 'SELECT * '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  const from = suggestions.find(item => item.label === 'FROM')
  assert.ok(from)
  assert.equal(from.insert, 'FROM')
  assert.ok(matches('f', from))
  assert.ok(matches('fr', from))
  assert.ok(!suggestions.some(item => item.label === 'WHERE'))
  assert.equal(opensTableSlot('FROM'), true)
  assert.equal(opensTableSlot('LEFT JOIN'), true)
  assert.equal(opensTableSlot('WHERE'), false)
})

test('INSERT and UPDATE keywords also open a table slot', () => {
  const insertSql = 'INSERT '
  const insert = suggestionsOf({
    context: analyzeContext(insertSql, insertSql.length),
    scope: resolveScope(insertSql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  }).find(item => item.label === 'INTO')
  assert.ok(insert)
  assert.equal(insert.insert, 'INTO')
  const updateSql = 'UPDATE '
  assert.equal(analyzeContext(updateSql, updateSql.length).type, 'table')
})

test('JOIN table candidates carry collision-free aliases and ON scaffold flags', () => {
  const joinSql = 'SELECT * FROM user u JOIN '
  const joinAt = joinSql.length
  const joinSuggestions = suggestionsOf({
    context: analyzeContext(joinSql, joinAt),
    scope: resolveScope(joinSql, 'mysql', joinAt),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  const order = joinSuggestions.find(item => item.label === 'order_info')
  assert.equal(order?.insert, 'order_info')
  assert.equal(order?.alias, 'oi')
  assert.equal(order?.joinOn, true)
  const selfJoin = joinSuggestions.find(item => item.label === 'user')
  assert.equal(selfJoin?.alias, 'u2')
  const view = joinSuggestions.find(item => item.label === 'v_user')
  assert.equal(view?.alias, 'vu')

  const fromSuggestions = suggestionsOf({
    context: analyzeContext('SELECT * FROM ', 'SELECT * FROM '.length),
    scope: resolveScope('SELECT * FROM '),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.equal(fromSuggestions.find(item => item.label === 'user')?.alias, undefined)

  const crossSql = 'SELECT * FROM user CROSS JOIN '
  const cross = suggestionsOf({
    context: analyzeContext(crossSql, crossSql.length),
    scope: resolveScope(crossSql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  }).find(item => item.label === 'order_info')
  assert.equal(cross?.alias, 'oi')
  assert.equal(cross?.joinOn, undefined)

  const naturalSql = 'SELECT * FROM user NATURAL LEFT JOIN '
  const natural = suggestionsOf({
    context: analyzeContext(naturalSql, naturalSql.length),
    scope: resolveScope(naturalSql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  }).find(item => item.label === 'order_info')
  assert.equal(natural?.alias, 'oi')
  assert.equal(natural?.joinOn, undefined)
})

test('table aliases avoid reserved words and fall back for non-ASCII names', () => {
  const sql = 'SELECT * FROM user JOIN '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables: [{ name: 'address_street', kind: 'table' }, { name: '用户资料', kind: 'table' }, { name: 'orders', kind: 'table' }],
    columnsOf: () => [],
  })
  assert.equal(suggestions.find(item => item.label === 'address_street')?.alias, 'as2')
  assert.equal(suggestions.find(item => item.label === '用户资料')?.alias, 't1')
  assert.equal(suggestions.find(item => item.label === 'orders')?.alias, 'o')
})

test('AS and ORDER BY direction keywords are offered in their writing contexts', () => {
  const selectSql = 'SELECT id '
  const select = suggestionsOf({
    context: analyzeContext(selectSql, selectSql.length),
    scope: resolveScope(selectSql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(select.some(item => item.label === 'AS' && item.insert === 'AS'))
  const orderSql = 'SELECT id FROM user ORDER BY id '
  const order = suggestionsOf({
    context: analyzeContext(orderSql, orderSql.length),
    scope: resolveScope(orderSql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(order.some(item => item.label === 'ASC' && item.insert === 'ASC'))
  assert.ok(order.some(item => item.label === 'DESC' && item.insert === 'DESC'))
})

test('SELECT aliases complete in ORDER BY, GROUP BY and HAVING but not WHERE', () => {
  const suggest = (sql, offset = sql.length) => suggestionsOf({
    context: analyzeContext(sql, offset),
    scope: resolveScope(sql, 'mysql', offset),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  const group = suggest('SELECT COUNT(*) AS cnt FROM user GROUP BY c')
  assert.ok(group.some(item => item.label === 'cnt' && item.insert === 'cnt' && item.detail === 'SELECT 别名'))
  assert.ok(!group.some(item => item.label === 'COUNT'))

  const implicit = suggest('SELECT COUNT(*) cnt FROM user ORDER BY c')
  assert.ok(implicit.some(item => item.label === 'cnt'))

  const having = suggest('SELECT id AS uid FROM user GROUP BY id HAVING u')
  assert.ok(having.some(item => item.label === 'uid'))

  const order = suggest('SELECT id FROM user ORDER BY id DESC, i')
  assert.ok(order.some(item => item.label === 'id' && item.insert === 'id'))

  const where = suggest('SELECT id AS uid FROM user WHERE u')
  assert.ok(!where.some(item => item.label === 'uid'))

  const star = suggest('SELECT * FROM user ORDER BY u')
  assert.ok(!star.some(item => item.label === 'COUNT'))
})

test('multi-word keywords match on any word', () => {
  assert.ok(matches('j', { label: 'LEFT JOIN', insert: 'LEFT JOIN', kind: 'keyword', boost: 40 }))
  assert.ok(matches('n', { label: 'IS NULL', insert: 'IS NULL', kind: 'keyword', boost: 20 }))
  assert.ok(matches('not', { label: 'IS NOT NULL', insert: 'IS NOT NULL', kind: 'keyword', boost: 20 }))
  assert.ok(matches('ord', { label: 'order_no', insert: 'o.order_no', kind: 'column', boost: 100 }))
})

test('WHERE suggests IS NOT NULL', () => {
  const sql = 'SELECT * FROM user WHERE '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.label === 'IS NOT NULL'))
  assert.ok(suggestions.some(item => item.label === 'IS NULL'))
})

test('fuzzy match ranks prefix above subsequence and ignores single-char noise', () => {
  const user = { label: 'user', insert: 'user', kind: 'table', boost: 80 }
  const userStatus = { label: 'user_status', insert: 'user_status', kind: 'table', boost: 80 }
  const orderNo = { label: 'order_no', insert: 'o.order_no', kind: 'column', boost: 100 }
  assert.ok(matches('usr', user))
  assert.ok(matches('ono', orderNo))
  assert.ok(matchSuggestion('user', user).score > matchSuggestion('user', userStatus).score)
  assert.ok(matchSuggestion('usr', user).score > matchSuggestion('usr', userStatus).score)
  assert.ok(!matches('x', { label: 'AND', insert: 'AND', kind: 'keyword', boost: 20 }))
  assert.ok(!matches('i', { label: 'DISTINCT', insert: 'DISTINCT', kind: 'keyword', boost: 45 }))
  assert.ok(matches('d', { label: 'DISTINCT', insert: 'DISTINCT', kind: 'keyword', boost: 45 }))
  assert.ok(matches('i', { label: 'id', insert: 'u.id', kind: 'column', boost: 100 }))
})

test('matchSuggestion returns label highlight ranges from the same match', () => {
  const where = { label: 'WHERE', insert: 'WHERE ', kind: 'keyword', boost: 40 }
  assert.deepEqual(matchSuggestion('wh', where).ranges, [0, 2])
  assert.deepEqual(matchSuggestion('we', where).ranges, [0, 1, 2, 3])
  assert.deepEqual(matchSuggestion('wre', where).ranges, [0, 1, 3, 5])
  assert.deepEqual(matchSuggestion('j', { label: 'LEFT JOIN', insert: 'LEFT JOIN', kind: 'keyword', boost: 40 }).ranges, [5, 6])
  assert.deepEqual(matchSuggestion('用户', { label: '用户资料', insert: '用户资料', kind: 'table', boost: 80 }).ranges, [0, 2])
  assert.deepEqual(matchSuggestion('a.n', { label: 'name', insert: 'a.name', kind: 'column', boost: 100 }).ranges, [])
  assert.deepEqual(matchSuggestion('客户', { label: '用户', insert: '用户', kind: 'table', comment: '客户资料', boost: 80 }).ranges, [])
  assert.deepEqual(matchSuggestion('', where).ranges, [])
})

test('statement locator ignores semicolons in strings', () => {
  const sql = "SELECT 'a;b';\nSELECT * FROM user"
  const found = locateStatement(sql, sql.length)
  assert.match(found.sql, /FROM user/)
})

test('enumerateStatements splits executable statements and keeps comment/string semicolons', () => {
  const sql = "SELECT 1; -- skip;\nSELECT 'a;b' FROM dual;   ;\nUPDATE t SET x = 1"
  const all = enumerateStatements(sql)
  assert.equal(all.length, 4)
  const found = locateStatement(sql, sql.indexOf('UPDATE'))
  assert.match(found.sql, /UPDATE t SET x = 1/)
  const comment = "SELECT 1 /* ; inner */ ; SELECT 2"
  const ranges = enumerateStatements(comment)
  assert.equal(ranges.filter(item => item.sql.trim()).length, 2)
})

test('statements without a semicolon do not share table scope', () => {
  const sql = 'SELECT * FROM user\nSELECT * FROM order_info WHERE '
  const second = locateCompletionStatement(sql, sql.length)
  assert.doesNotMatch(second.sql, /user/)
  assert.match(second.sql, /order_info/)
  assert.deepEqual(resolveScope(second.sql, 'mysql', sql.length - second.start).tables.map(item => item.table), ['order_info'])
  const firstAt = 'SELECT * FROM user'.length
  const first = locateCompletionStatement(sql, firstAt)
  assert.match(first.sql, /user/)
  assert.doesNotMatch(first.sql, /order_info/)
})

test('unrelated statement tables do not pollute completion candidates', () => {
  const sql = 'SELECT * FROM user\nSELECT * FROM order_info WHERE '
  const found = locateCompletionStatement(sql, sql.length)
  const offset = sql.length - found.start
  const suggestions = suggestionsOf({
    context: analyzeContext(found.sql, offset),
    scope: resolveScope(found.sql, 'mysql', offset),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions.filter(item => item.kind === 'column').map(item => item.label), ['id', 'user_id', 'order_no'])
  assert.ok(!suggestions.some(item => item.label === 'username'))
})

test('completion statement boundary keeps INSERT...SELECT, UNION and subqueries intact', () => {
  const insert = 'INSERT INTO user SELECT * FROM order_info\nSELECT * FROM user'
  assert.match(locateCompletionStatement(insert, 'INSERT INTO user SELECT * FROM order_info'.length).sql, /INSERT INTO user/)
  assert.equal(locateCompletionStatement(insert, insert.length).sql.trim(), 'SELECT * FROM user')

  const union = 'SELECT * FROM user UNION SELECT * FROM order_info'
  assert.equal(locateCompletionStatement(union, union.length).sql.trim(), union)
  const unionAll = 'SELECT * FROM user UNION ALL SELECT * FROM order_info'
  assert.equal(locateCompletionStatement(unionAll, unionAll.length).sql.trim(), unionAll)

  const derived = 'SELECT * FROM user\nWHERE id IN (SELECT id FROM order_info)\n'
  assert.match(locateCompletionStatement(derived, derived.length).sql, /user/)

  const locked = 'SELECT * FROM user FOR UPDATE'
  assert.equal(locateCompletionStatement(locked, locked.length).sql.trim(), locked)
  const duplicate = 'INSERT INTO user VALUES (1) ON DUPLICATE KEY UPDATE id = 2'
  assert.equal(locateCompletionStatement(duplicate, duplicate.length).sql.trim(), duplicate)

  const withCte = 'WITH c AS (SELECT * FROM order_info) SELECT * FROM c\nSELECT * FROM user'
  assert.match(locateCompletionStatement(withCte, withCte.length).sql, /user/)
  assert.match(locateCompletionStatement(withCte, 'WITH c AS (SELECT * FROM order_info) SELECT * FROM c'.length).sql, /^WITH c/)

  const setVar = 'SET @x = 1\nSELECT * FROM user'
  assert.equal(locateCompletionStatement(setVar, setVar.length).sql.trim(), 'SELECT * FROM user')
})

test('semicolon-separated statements keep the existing boundary', () => {
  const sql = 'SELECT * FROM user;\nSELECT * FROM order_info WHERE '
  assert.equal(locateCompletionStatement(sql, sql.length).sql.trim(), 'SELECT * FROM order_info WHERE')
})

const oracleTables = [{ name: 'EMP', kind: 'table' }, { name: 'DEPT', kind: 'table' }, { name: 'V_EMP', kind: 'view' }]
const oracleColumns = {
  EMP: [{ name: 'EMPNO', type: 'NUMBER' }, { name: 'ENAME', type: 'VARCHAR2(10)' }],
  DEPT: [{ name: 'DEPTNO', type: 'NUMBER' }],
  V_EMP: [{ name: 'EMPNO', type: 'NUMBER' }],
}
function oracleSuggest(sql, offset = sql.length) {
  return suggestionsOf({
    context: analyzeContext(sql, offset, 'oracle'),
    scope: resolveScope(sql, 'oracle'),
    schema: 'HR',
    dialect: 'oracle',
    tables: oracleTables,
    columnsOf: name => oracleColumns[name] || oracleColumns[name.toUpperCase()],
  })
}

test('Oracle alias columns and unquoted case-insensitive match', () => {
  const sql = 'SELECT e.\nFROM emp e'
  const offset = sql.indexOf('.') + 1
  const suggestions = oracleSuggest(sql, offset)
  assert.deepEqual(suggestions.map(item => item.label), ['EMPNO', 'ENAME'])
})

test('Oracle FROM suggests tables and views', () => {
  const sql = 'SELECT * FROM '
  const labels = oracleSuggest(sql).map(item => item.label).sort()
  assert.deepEqual(labels, ['DEPT', 'EMP', 'V_EMP'])
})

test('Oracle UPDATE does not suggest views', () => {
  const sql = 'UPDATE '
  const labels = oracleSuggest(sql).map(item => item.label).sort()
  assert.deepEqual(labels, ['DEPT', 'EMP'])
})

test('Oracle keyword completion includes FETCH FIRST', () => {
  const sql = 'SELECT * FROM EMP '
  const suggestions = oracleSuggest(sql)
  assert.ok(suggestions.some(item => item.label === 'FETCH FIRST'))
  assert.ok(suggestions.some(item => item.label === 'OFFSET'))
  assert.ok(!suggestions.some(item => item.label === 'LIMIT'))
})

test('Oracle qualified names only load columns for the current schema', () => {
  const current = 'SELECT HR.EMP.\nFROM EMP'
  const currentCols = oracleSuggest(current, current.lastIndexOf('.') + 1)
  assert.deepEqual(currentCols.map(item => item.label), ['EMPNO', 'ENAME'])
  const other = 'SELECT OTHER.EMP.\nFROM EMP'
  assert.deepEqual(oracleSuggest(other, other.lastIndexOf('.') + 1), [])
  const otherFrom = 'SELECT * FROM OTHER.'
  assert.deepEqual(oracleSuggest(otherFrom, otherFrom.length), [])
})

test('qualified columns require the table to be in scope', () => {
  const sql = 'SELECT user.'
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions, [])
  const other = 'SELECT user. FROM order_info'
  assert.deepEqual(suggestionsOf({
    context: analyzeContext(other, other.indexOf('.') + 1),
    scope: resolveScope(other),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  }), [])
})

test('Oracle q-quote literals do not split statements', () => {
  const sql = "SELECT q'[it's a;test]' FROM dual"
  const quoted = locateStatement(sql, sql.length, 'oracle')
  assert.equal(quoted.sql, sql)
  const naive = locateStatement(sql, sql.length, 'mysql')
  assert.ok(naive.sql.length < sql.length)
})

test('cursor inside comments and string literals blocks completion', () => {
  const line = 'SELECT 1 -- note'
  assert.equal(isInsideCommentOrLiteral(line, line.indexOf('n')), true)
  assert.equal(isInsideCommentOrLiteral(line, line.indexOf('-')), false)
  const block = 'SELECT 1 /* x */ FROM t'
  assert.equal(isInsideCommentOrLiteral(block, block.indexOf('x')), true)
  assert.equal(isInsideCommentOrLiteral(block, block.indexOf('F')), false)
  const open = "SELECT 'abc"
  assert.equal(isInsideCommentOrLiteral(open, open.length), true)
  const closed = "SELECT 'abc' FROM"
  assert.equal(isInsideCommentOrLiteral(closed, closed.indexOf('b')), true)
  assert.equal(isInsideCommentOrLiteral(closed, closed.indexOf('F')), false)
  const after = 'SELECT 1 -- note\nFROM t'
  assert.equal(isInsideCommentOrLiteral(after, after.indexOf('\n')), true)
  assert.equal(isInsideCommentOrLiteral(after, after.indexOf('F')), false)
  const q = "SELECT q'[it's a;test]' FROM dual"
  assert.equal(isInsideCommentOrLiteral(q, q.indexOf('a'), 'oracle'), true)
  assert.equal(isInsideCommentOrLiteral(q, q.indexOf('F'), 'oracle'), false)
  const mysqlDq = 'SELECT "abc'
  assert.equal(isInsideCommentOrLiteral(mysqlDq, mysqlDq.length), true)
  const mysqlDqClosed = 'SELECT "abc" FROM t'
  assert.equal(isInsideCommentOrLiteral(mysqlDqClosed, mysqlDqClosed.indexOf('b')), true)
  assert.equal(isInsideCommentOrLiteral(mysqlDqClosed, mysqlDqClosed.indexOf('F')), false)
})

test('quoted identifiers still complete', () => {
  const mysql = 'SELECT `us'
  assert.equal(isInsideCommentOrLiteral(mysql, mysql.length), false)
  const oracle = 'SELECT "US'
  assert.equal(isInsideCommentOrLiteral(oracle, oracle.length, 'oracle'), false)
})

test('quoted table names stay in scope', () => {
  const sql = 'SELECT u.\nFROM `user` u'
  const offset = sql.indexOf('.') + 1
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, offset),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.deepEqual(suggestions.map(item => item.label), ['id', 'username'])
})

test('Oracle quoted table names stay in scope', () => {
  const sql = 'SELECT E.\nFROM "EMP" E'
  const offset = sql.indexOf('.') + 1
  assert.deepEqual(oracleSuggest(sql, offset).map(item => item.label), ['EMPNO', 'ENAME'])
})

test('MySQL hash comments block completion and are not aliases', () => {
  const hash = 'SELECT 1 # note'
  assert.equal(isInsideCommentOrLiteral(hash, hash.indexOf('n')), true)
  assert.equal(isInsideCommentOrLiteral(hash, hash.indexOf('#')), false)
  assert.equal(isInsideCommentOrLiteral('SELECT 1 # n', 'SELECT 1 # n'.length, 'oracle'), false)
  const sql = 'SELECT * FROM user # hidden\nWHERE '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.equal(suggestions.find(item => item.label === 'username')?.insert, 'username')
  assert.ok(!suggestions.some(item => String(item.insert).startsWith('hidden.')))
  const commented = 'SELECT 1 # a;b\nSELECT 2'
  const ranges = enumerateStatements(commented)
  assert.equal(ranges.length, 1)
  assert.equal(ranges[0].sql, commented)
})

test('USING is not taken as a table alias', () => {
  const sql = 'SELECT \nFROM user JOIN order_info USING (id)'
  const scope = resolveScope(sql)
  assert.equal(scope.tables.find(item => item.table === 'order_info')?.alias, undefined)
  assert.equal(scope.aliases.using, undefined)
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope,
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.insert === 'user.id'))
  assert.ok(suggestions.some(item => item.insert === 'order_info.order_no'))
})

test('comma FROM includes later tables', () => {
  const sql = 'SELECT \nFROM user, order_info o'
  const scope = resolveScope(sql)
  assert.deepEqual(scope.tables.map(item => [item.table, item.alias]), [['user', undefined], ['order_info', 'o']])
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope,
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(suggestions.some(item => item.insert === 'user.id'))
  assert.ok(suggestions.some(item => item.insert === 'o.order_no'))
})

function suggestAt(sql, offset = sql.length, dialect = 'mysql') {
  return suggestionsOf({
    context: analyzeContext(sql, offset, dialect),
    scope: resolveScope(sql, dialect, offset),
    schema: dialect === 'oracle' ? 'HR' : 'biz',
    dialect,
    tables: dialect === 'oracle' ? oracleTables : tables,
    columnsOf: name => dialect === 'oracle' ? oracleColumns[name] || oracleColumns[name.toUpperCase()] : columns[name],
  })
}

test('FOR UPDATE and NATURAL JOIN are not aliases', () => {
  const locked = 'SELECT * FROM user FOR UPDATE'
  const lockScope = resolveScope(locked)
  assert.equal(lockScope.tables[0]?.alias, undefined)
  assert.equal(lockScope.aliases.for, undefined)
  assert.notEqual(analyzeContext(locked, locked.length).type, 'table')
  const where = 'SELECT * FROM user FOR UPDATE WHERE '
  assert.equal(suggestAt(where).find(item => item.label === 'username')?.insert, 'username')
  const natural = 'SELECT \nFROM user NATURAL JOIN order_info'
  const scope = resolveScope(natural, 'mysql', 'SELECT '.length)
  assert.equal(scope.tables.find(item => item.table === 'user')?.alias, undefined)
  assert.equal(scope.aliases.natural, undefined)
  const suggestions = suggestAt(natural, 'SELECT '.length)
  assert.ok(suggestions.some(item => item.insert === 'user.id'))
  assert.ok(suggestions.some(item => item.insert === 'order_info.order_no'))
})

test('INSERT INTO column list completes columns', () => {
  const sql = 'INSERT INTO user ('
  const ctx = analyzeContext(sql, sql.length)
  assert.equal(ctx.type, 'column')
  const suggestions = suggestAt(sql)
  assert.deepEqual(suggestions.filter(item => item.kind === 'column').map(item => item.insert).sort(), ['id', 'username'])
  assert.ok(!suggestions.some(item => item.kind === 'table'))
  assert.equal(shouldOfferCompletions('', false, ctx), true)
  const partial = 'INSERT INTO user (u'
  assert.ok(suggestAt(partial).some(item => item.insert === 'username'))
})

test('IS and IS NULL stay in the WHERE expression branch', () => {
  const afterIs = 'SELECT * FROM user WHERE id IS '
  assert.equal(analyzeContext(afterIs, afterIs.length).type, 'expression')
  const isLabels = suggestAt(afterIs).map(item => item.label)
  assert.ok(isLabels.includes('IS NULL'))
  assert.ok(isLabels.includes('IS NOT NULL'))
  assert.ok(!suggestAt(afterIs).some(item => item.kind === 'table'))
  const afterNull = 'SELECT * FROM user WHERE id IS NULL '
  assert.equal(analyzeContext(afterNull, afterNull.length).type, 'expression')
  assert.ok(suggestAt(afterNull).some(item => item.label === 'AND'))
  assert.ok(!suggestAt(afterNull).some(item => item.kind === 'table'))
})

test('subquery and CTE tables follow nesting', () => {
  const cte = 'WITH c AS (SELECT id FROM user) SELECT \nFROM c'
  const outer = 'WITH c AS (SELECT id FROM user) SELECT '.length
  assert.deepEqual(resolveScope(cte, 'mysql', outer).tables.map(item => item.table), ['c'])
  assert.ok(suggestAt(cte, outer).some(item => item.insert === 'id'))
  assert.ok(!suggestAt(cte, outer).some(item => item.insert === 'username' || item.insert === 'c.username'))
  const innerSql = 'WITH c AS (SELECT \nFROM user) SELECT * FROM c'
  const inner = 'WITH c AS (SELECT '.length
  assert.deepEqual(resolveScope(innerSql, 'mysql', inner).tables.map(item => item.table), ['user', 'c'])
  assert.ok(suggestAt(innerSql, inner).some(item => item.insert === 'user.id' || item.insert === 'id'))
  const derived = 'SELECT \nFROM (SELECT id FROM user) t'
  const derivedOffset = 'SELECT '.length
  assert.deepEqual(resolveScope(derived, 'mysql', derivedOffset).tables.map(item => item.table), ['t'])
  assert.ok(suggestAt(derived, derivedOffset).some(item => item.insert === 't.id'))
  assert.ok(!suggestAt(derived, derivedOffset).some(item => item.insert === 'username' || item.insert === 'user.username' || item.insert === 't.username'))
  const nested = 'SELECT * FROM (SELECT \nFROM user) t'
  const nestedOffset = 'SELECT * FROM (SELECT '.length
  assert.ok(resolveScope(nested, 'mysql', nestedOffset).tables.some(item => item.table === 'user'))
  assert.ok(suggestAt(nested, nestedOffset).some(item => item.insert === 'user.id' || item.insert === 'id'))
  const siblings = 'SELECT * FROM (SELECT \nFROM user) a, (SELECT id FROM order_info) b'
  const siblingOffset = 'SELECT * FROM (SELECT '.length
  const siblingScope = resolveScope(siblings, 'mysql', siblingOffset)
  assert.ok(siblingScope.tables.some(item => item.table === 'user'))
  assert.ok(!siblingScope.tables.some(item => item.table === 'order_info'))
})

test('UNION branches do not share FROM tables', () => {
  const sql = 'SELECT \nFROM user UNION SELECT id FROM order_info'
  const first = 'SELECT '.length
  assert.deepEqual(resolveScope(sql, 'mysql', first).tables.map(item => item.table), ['user'])
  assert.ok(suggestAt(sql, first).some(item => item.insert === 'id' || item.insert === 'username'))
  assert.ok(!suggestAt(sql, first).some(item => String(item.insert).includes('order')))
  const secondSql = 'SELECT id FROM user UNION SELECT \nFROM order_info'
  const second = 'SELECT id FROM user UNION SELECT '.length
  assert.deepEqual(resolveScope(secondSql, 'mysql', second).tables.map(item => item.table), ['order_info'])
  assert.ok(suggestAt(secondSql, second).some(item => item.insert === 'order_no' || item.label === 'order_no'))
  assert.ok(!suggestAt(secondSql, second).some(item => item.label === 'username'))
  const all = 'SELECT \nFROM user UNION ALL SELECT id FROM order_info'
  assert.deepEqual(resolveScope(all, 'mysql', 'SELECT '.length).tables.map(item => item.table), ['user'])
})

test('derived table comma list keeps later tables', () => {
  const sql = 'SELECT \nFROM (SELECT 1) t, order_info o'
  const offset = 'SELECT '.length
  const scope = resolveScope(sql, 'mysql', offset)
  assert.deepEqual(scope.tables.map(item => [item.table, item.alias]), [['t', 't'], ['order_info', 'o']])
  assert.ok(suggestAt(sql, offset).some(item => item.insert === 'o.order_no'))
  const two = 'SELECT \nFROM (SELECT 1) a, (SELECT 2) b'
  assert.deepEqual(resolveScope(two, 'mysql', 'SELECT '.length).tables.map(item => item.table), ['a', 'b'])
})

test('STRAIGHT_JOIN is a join not an alias', () => {
  const sql = 'SELECT \nFROM user STRAIGHT_JOIN order_info'
  const offset = 'SELECT '.length
  const scope = resolveScope(sql, 'mysql', offset)
  assert.equal(scope.tables.find(item => item.table === 'user')?.alias, undefined)
  assert.ok(scope.tables.some(item => item.table === 'order_info'))
  const suggestions = suggestAt(sql, offset)
  assert.ok(suggestions.some(item => item.insert === 'user.id'))
  assert.ok(suggestions.some(item => item.insert === 'order_info.order_no'))
})

test('MySQL dash-dash comments require whitespace', () => {
  const glued = 'SELECT a--b FROM user'
  assert.equal(isInsideCommentOrLiteral(glued, glued.indexOf('b')), false)
  assert.ok(resolveScope(glued, 'mysql', glued.length).tables.some(item => item.table === 'user'))
  const spaced = 'SELECT 1 -- note\nFROM user'
  assert.equal(isInsideCommentOrLiteral(spaced, spaced.indexOf('n')), true)
  const oracle = 'SELECT a--b FROM EMP'
  assert.equal(isInsideCommentOrLiteral(oracle, oracle.indexOf('b'), 'oracle'), true)
  assert.ok(!resolveScope(oracle, 'oracle', oracle.length).tables.some(item => item.table === 'EMP'))
})

test('no table scope means no column guessing', () => {
  const sql = 'SELECT '
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, sql.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: name => columns[name],
  })
  assert.ok(!suggestions.some(item => item.kind === 'column'))
})

test('buildCompletion reports tables with unknown columns', () => {
  const sql = 'SELECT \nFROM user JOIN order_info o'
  const result = buildCompletion({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: () => undefined,
  })
  assert.deepEqual([...result.pending].sort(), ['order_info', 'user'])
  assert.ok(!result.suggestions.some(item => item.kind === 'column'))
  const again = buildCompletion({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: () => undefined,
  })
  assert.equal(again.pending.filter(name => name === 'user').length, 1)
})

test('ORDER BY and GROUP BY suggest columns without WHERE keywords', () => {
  for (const sql of ['SELECT id FROM user ORDER BY ', 'SELECT id FROM user GROUP BY ']) {
    const suggestions = suggestAt(sql)
    assert.ok(suggestions.some(item => item.insert === 'id'))
    assert.ok(!suggestions.some(item => item.label === 'AND' || item.label === 'IS NULL' || item.label === 'IS NOT NULL'))
  }
  const having = 'SELECT id FROM user GROUP BY id HAVING '
  assert.ok(suggestAt(having).some(item => item.label === 'AND'))
})

test('single-letter keyword query does not match DISTINCT', () => {
  const sql = 'SELECT i\nFROM user'
  const matched = suggestAt(sql, 'SELECT i'.length).filter(item => matches('i', item))
  assert.ok(matched.some(item => item.insert === 'id'))
  assert.ok(!matched.some(item => item.label === 'DISTINCT'))
})

test('Oracle quoted identifiers keep a backslash', () => {
  const sql = 'SELECT * FROM "id\\x" t WHERE '
  const scope = resolveScope(sql, 'oracle')
  assert.equal(scope.tables[0]?.table, 'id\\x')
  assert.equal(scope.tables[0]?.alias, 't')
  assert.equal(isInsideCommentOrLiteral("SELECT 'a\\'b' FROM EMP", 10, 'oracle'), true)
})

test('derived star and CTE column lists project columns', () => {
  const star = 'SELECT \nFROM (SELECT * FROM user) t'
  assert.ok(suggestAt(star, 'SELECT '.length).some(item => item.insert === 't.username'))
  const named = 'WITH c (a, b) AS (SELECT id, username FROM user) SELECT \nFROM c'
  const labels = suggestAt(named, 'WITH c (a, b) AS (SELECT id, username FROM user) SELECT '.length).map(item => item.insert)
  assert.ok(labels.includes('a'))
  assert.ok(labels.includes('b'))
  assert.ok(!labels.includes('id'))
  const aliased = 'WITH c AS (SELECT id AS user_id FROM user) SELECT \nFROM c'
  assert.ok(suggestAt(aliased, 'WITH c AS (SELECT id AS user_id FROM user) SELECT '.length).some(item => item.insert === 'user_id'))
})

test('matchSuggestion exposes match tiers and keeps comment hits below name hits', () => {
  const base = { kind: 'table', boost: 80 }
  assert.equal(matchSuggestion('user', { ...base, label: 'user', insert: 'user' }).tier, MATCH_TIER.EXACT)
  assert.equal(matchSuggestion('us', { ...base, label: 'user', insert: 'user' }).tier, MATCH_TIER.PREFIX)
  assert.equal(matchSuggestion('ser', { ...base, label: 'user', insert: 'user' }).tier, MATCH_TIER.CONTAINS)
  assert.equal(matchSuggestion('usr', { ...base, label: 'user', insert: 'user' }).tier, MATCH_TIER.SUBSEQUENCE)
  const comment = matchSuggestion('客户', { ...base, label: '用户', insert: '用户', comment: '客户资料' })
  assert.equal(comment.score > 0, true)
  assert.equal(comment.tier, MATCH_TIER.COMMENT)
})

test('catalog columns carry a resolved table origin across aliases and skip derived projections', () => {
  const aliased = suggestAt('SELECT u.i FROM user u', 'SELECT u.i'.length)
  const byAlias = aliased.find(item => item.label === 'id')
  assert.deepEqual(byAlias?.origin, { table: 'user' })

  const unqualified = suggestAt('SELECT i FROM user u JOIN order_info o ON u.id = o.id', 'SELECT i'.length)
  assert.deepEqual(unqualified.find(item => item.insert === 'u.id')?.origin, { table: 'user' })
  assert.deepEqual(unqualified.find(item => item.insert === 'o.id')?.origin, { table: 'order_info' })

  const foreign = suggestionsOf({
    context: analyzeContext('SELECT \nFROM other.user', 'SELECT '.length),
    scope: resolveScope('SELECT \nFROM other.user'),
    schema: 'biz',
    tables,
    columnsOf: (name, database) => database === 'other' && name === 'user' ? [{ name: 'remote_id', type: 'int' }] : undefined,
  }).find(item => item.label === 'remote_id')
  assert.deepEqual(foreign?.origin, { database: 'other', table: 'user' })

  const derived = suggestAt('SELECT \nFROM (SELECT * FROM user) t', 'SELECT '.length).find(item => item.label === 'id')
  assert.equal(derived?.origin, undefined)
})

test('FROM other.table completes columns from that schema', () => {
  const sql = 'SELECT \nFROM other.user'
  const suggestions = suggestionsOf({
    context: analyzeContext(sql, 'SELECT '.length),
    scope: resolveScope(sql),
    schema: 'biz',
    tables,
    columnsOf: (name, database) => database === 'other' && name === 'user' ? [{ name: 'remote_id', type: 'int' }] : undefined,
  })
  assert.ok(suggestions.some(item => item.insert === 'remote_id'))
  const dotted = 'SELECT user.\nFROM other.user'
  const qualified = suggestionsOf({
    context: analyzeContext(dotted, dotted.indexOf('.') + 1),
    scope: resolveScope(dotted),
    schema: 'biz',
    tables,
    columnsOf: (name, database) => database === 'other' && name === 'user' ? [{ name: 'remote_id', type: 'int' }] : undefined,
  })
  assert.deepEqual(qualified.map(item => item.label), ['remote_id'])
})

test('qualified completion selects the alias before matching identical table names', () => {
  const sql = 'SELECT b. FROM biz.user a JOIN other.user b ON a.id=b.id'
  const pos = sql.indexOf('.') + 1
  const result = suggestionsOf({
    context: analyzeContext(sql, pos), scope: resolveScope(sql, 'mysql', pos), schema: 'biz', tables,
    columnsOf: (_, database) => [{ name: database === 'other' ? 'staff_id' : 'user_id' }],
  })
  assert.deepEqual(result.map(item => item.label), ['staff_id'])
})

for (const [projection, expected] of [['COUNT(*) cnt', ['cnt']], ['o.*', ['id', 'username']]]) {
  test(`derived projection ${projection} exposes its output columns`, () => {
    const sql = `SELECT x. FROM (SELECT ${projection} FROM user o) x`
    assert.deepEqual(suggestAt(sql, 'SELECT x.'.length).map(item => item.label), expected)
  })
}

test('plain JOIN after CROSS JOIN still inserts ON', () => {
  const sql = 'SELECT * FROM user u CROSS JOIN v_user v JOIN '
  assert.equal(analyzeContext(sql, sql.length).autoOn, true)
})

for (const [inner, expected] of [
  ['orders u', 'order_id'],
  ['other.user U', 'staff_id'],
  ['orders o', 'user_id'],
]) {
  test(`correlated subquery with ${inner} resolves u in the nearest scope`, () => {
    const sql = `SELECT * FROM user u WHERE EXISTS (SELECT u. FROM ${inner})`
    const pos = sql.indexOf('u.') + 2
    const result = suggestionsOf({
      context: analyzeContext(sql, pos), scope: resolveScope(sql, 'mysql', pos), schema: 'biz', tables,
      columnsOf: (table, database) => [{ name: database === 'other' ? 'staff_id' : table === 'orders' ? 'order_id' : 'user_id' }],
    })
    assert.deepEqual(result.map(item => item.label), [expected])
  })
}
