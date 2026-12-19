import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReportHtml, escapeHtml, reportFileName } from '../../../src/client/charts/report-html.ts'

const XSS = '<script>alert(1)</script>'

test('should escape markup when a cell value contains a script tag', () => {
  // Arrange
  const options = {
    result: { columns: [XSS], rows: [[XSS]] },
    chart: { kind: 'bar', x: 0, y: [1] },
    generatedAt: new Date('2026-12-10T08:30:00'),
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.ok(html.includes('&lt;script&gt;'))
  assert.ok(!html.includes('<script'))
  assert.ok(!html.includes('<img'))
  assert.equal(escapeHtml(XSS), '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;')
})

test('should stay self-contained when rendering the report', () => {
  // Arrange
  const options = {
    result: { columns: ['name', 'value'], rows: [['a', '1'], ['b', '2']] },
    chart: { kind: 'line', x: 0, y: [1] },
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /<link/i)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /@import/i)
  assert.doesNotMatch(html, /\ssrc\s*=/i)
  assert.ok(html.includes('<svg'))
  assert.ok(html.includes('style='))
})

test('should mark truncation and cap rows when more than 5000 rows exist', () => {
  // Arrange
  const rows = Array.from({ length: 5001 }, (_, index) => [`row-${index}`])
  // Act
  const html = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] } })
  // Assert
  assert.ok(html.includes('已截断'))
  assert.equal((html.match(/<tr>/g) || []).length, 5001)
  assert.equal((html.match(/<td/g) || []).length, 5000)
})

test('should not mark truncation when rows are within the custom limit', () => {
  // Arrange
  const rows = [['a'], ['b'], ['c']]
  // Act
  const html = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] }, maxRows: 2 })
  // Assert
  assert.ok(html.includes('已截断'))
  assert.equal((html.match(/<tr>/g) || []).length, 3)

  const complete = buildReportHtml({ result: { columns: ['name'], rows }, chart: { kind: 'bar', x: 0, y: [] }, maxRows: 10 })
  assert.ok(!complete.includes('已截断'))
})

test('should include the generation time and column names in the report', () => {
  // Act
  const html = buildReportHtml({
    result: { columns: ['total_count'], rows: [['42']] },
    chart: { kind: 'bar', x: 0, y: [1] },
    generatedAt: new Date('2026-12-10T08:30:00'),
  })
  // Assert
  assert.ok(html.includes('生成时间：2026-12-10 08:30:00'))
  assert.ok(html.includes('total_count'))
})

test('should escape chart labels when the X column contains markup', () => {
  // Arrange
  const options = {
    result: { columns: ['name', 'value'], rows: [[XSS, '5']] },
    chart: { kind: 'line', x: 0, y: [1] },
  }
  // Act
  const html = buildReportHtml(options)
  // Assert
  assert.ok(!html.includes('<script'))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('should build a timestamped html file name', () => {
  // Act
  const name = reportFileName(new Date('2026-12-10T08:30:05'))
  // Assert
  assert.equal(name, 'query-report-20261210-083005.html')
})
