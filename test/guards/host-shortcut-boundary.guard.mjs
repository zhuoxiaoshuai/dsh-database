import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('H5 Ctrl+S 只在焦点属于本工作台时接管', () => {
  const source = read('../../src/client/sql/use-sql-tab-knowledge.ts')
  assert.match(source, /const inWorkbench = !focus \|\| focus === document\.body \|\| \(focus instanceof Element && !!focus\.closest\('\.db-workbench'\)\)/,
    '必须有焦点归属判据')
  assert.match(source, /if \(!inWorkbench\) return/, '宿主里的 Ctrl+S 直接放行，不 preventDefault')
  const guard = source.indexOf('if (!inWorkbench) return')
  const prevent = source.indexOf('event.preventDefault()', guard)
  assert.ok(guard > 0 && prevent > guard, 'preventDefault 必须在放行判断之后')
})

test('H10 Esc 只在焦点或指针位于字段详情内时收起', () => {
  const source = read('../../src/client/cell-detail-viewer.tsx')
  assert.match(source, /const root = rootRef\.current/, '需要详情根节点')
  assert.match(source, /const inside = \(!!target && root\.contains\(target\)\) \|\| root\.matches\(':hover'\)/
    , '焦点或悬停不在详情里时不响应 Esc')
  assert.match(source, /if \(!inside\) return/)
  assert.match(source, /<div ref=\{rootRef\} className="db-cell-detail-viewer"/, '根节点要挂 ref')
})

test('H7 拖动结束还原 body 原有内联值，而不是一律删除', () => {
  const source = read('../../src/client/workspace/shell/connection-tree-drag.ts')
  assert.match(source, /getPropertyValue\('user-select'\)/, '拖动前要先记住宿主的值')
  assert.match(source, /getPropertyPriority\('user-select'\)/, '优先级也要记住')
  assert.match(source, /if \(value\) b\.style\.setProperty\(name, value, priority\)/, '有原值就还原')
  assert.doesNotMatch(source, /b\.style\.removeProperty\('user-select'\)\s*\n\s*b\.style\.removeProperty\('-webkit-user-select'\)/,
    '不能再无条件删除宿主内联样式')
})
