import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { buildDiagnostics } from '../../../src/client/workspace/parts/controls/editor-diagnostics.ts'
import { diagnoseNacosConfigFormat } from '../../../src/shared/nacos-config-format.mjs'

function rangesOf(set, state) {
  const ranges = []
  set.between(0, state.doc.length, (from, to, decoration) => {
    ranges.push({ from, to, cls: decoration.spec.class, message: decoration.spec.widget?.message })
  })
  return ranges
}

test('shared diagnostics render JSON syntax error line, range and inline reason', () => {
  const source = '{\n    "name": "demo",\n    "port": 8080\n    "enabled": true\n}'
  const issues = diagnoseNacosConfigFormat(source, 'json')
  assert.equal(issues.length, 1)
  const state = EditorState.create({ doc: source })
  const ranges = rangesOf(buildDiagnostics(state, issues, source), state)
  const line = state.doc.line(4)
  assert.deepEqual(ranges.find(range => range.cls === 'db-config-error-line'), { from: line.from, to: line.from, cls: 'db-config-error-line', message: undefined })
  assert.ok(ranges.some(range => range.cls === 'db-config-error-range'), '错误范围应有波浪线装饰')
  assert.ok(ranges.some(range => range.from === line.to && range.to === line.to && range.message === 'JSON 格式错误：字段之间缺少逗号'), '行尾应有内联原因')
})

test('shared diagnostics map YAML duplicate keys and ignore empty issue lists', () => {
  const source = 'name: demo\nname: again\nport: 8080'
  const issues = diagnoseNacosConfigFormat(source, 'yaml')
  assert.equal(issues.length, 1)
  const state = EditorState.create({ doc: source })
  const ranges = rangesOf(buildDiagnostics(state, issues, source), state)
  const line = state.doc.line(2)
  assert.deepEqual(ranges.find(range => range.cls === 'db-config-error-line'), { from: line.from, to: line.from, cls: 'db-config-error-line', message: undefined })
  assert.ok(ranges.some(range => range.from === line.to && range.to === line.to && range.message === 'YAML 格式错误：同一对象内字段名重复'))
  assert.deepEqual(rangesOf(buildDiagnostics(state, [], source), state), [])
})

test('multiple diagnostics on one line share one line marker with combined inline reason', () => {
  const source = '<<<'
  const issues = diagnoseNacosConfigFormat(source, 'html')
  assert.ok(issues.length >= 2)
  const state = EditorState.create({ doc: source })
  const ranges = rangesOf(buildDiagnostics(state, issues, source), state)
  assert.equal(ranges.filter(range => range.cls === 'db-config-error-line').length, 1)
  const inline = ranges.find(range => range.message)
  assert.ok(inline.message.includes('；'), '同行问题用分号合并为一个行尾原因')
})