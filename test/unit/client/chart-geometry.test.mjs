import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildChartGeometry,
  linePath,
  numericColumnIndexes,
  parseChartNumber,
  truncateChartLabel,
  CHART_LABEL_MAX,
} from '../../../src/client/charts/chart-geometry.ts'

const BASE = { width: 400, height: 200, padding: 50 }

test('should map values to the 0-based plot scale when drawing a line', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['a', '0'], ['b', '100']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.deepEqual(geometry.plot, { x: 50, y: 50, width: 300, height: 100 })
  assert.equal(geometry.min, 0)
  assert.equal(geometry.max, 100)
  assert.equal(geometry.ticks.length, 5)
  assert.equal(geometry.ticks[0].value, 0)
  assert.equal(geometry.ticks[0].y, 150)
  assert.equal(geometry.ticks[4].value, 100)
  assert.equal(geometry.ticks[4].y, 50)
  assert.equal(geometry.zeroY, 150)
  assert.equal(geometry.points.length, 2)
  assert.equal(geometry.points[0].y, 150)
  assert.equal(geometry.points[1].y, 50)
})

test('should keep 0 inside the scale when values are negative and positive', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['a', '-50'], ['b', '100']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  const zeroTick = geometry.ticks.find(tick => tick.value === 0)
  assert.ok(zeroTick)
  assert.ok(zeroTick.y > geometry.plot.y)
  assert.ok(zeroTick.y < geometry.plot.y + geometry.plot.height)
  assert.equal(geometry.points[0].value, -50)
  assert.ok(geometry.points[0].y > zeroTick.y)
})

test('should put the 0 baseline on top when every value is negative', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', '-20'], ['b', '-5']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.max, 0)
  assert.equal(geometry.zeroY, geometry.plot.y)
  const zeroTick = geometry.ticks.find(tick => tick.value === 0)
  assert.ok(zeroTick)
  assert.equal(zeroTick.y, geometry.plot.y)
  assert.ok(geometry.bars.every(bar => bar.y === geometry.zeroY && bar.height > 0))
})

test('should center a single point when only one row is numeric', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'v'], rows: [['only', '7']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.points.length, 1)
  assert.equal(geometry.points[0].x, 200)
  assert.ok(geometry.points[0].y > geometry.plot.y && geometry.points[0].y < 150)
})

test('should emit one legend item and two series when multiple Y columns are selected', () => {
  // Arrange
  const input = { kind: 'line', columns: ['x', 'alpha', 'beta'], rows: [['r1', 1, 2], ['r2', 3, 4]], x: 0, y: [1, 2], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.deepEqual(geometry.legend, [
    { seriesIndex: 0, name: 'alpha' },
    { seriesIndex: 1, name: 'beta' },
  ])
  assert.equal(geometry.points.length, 4)
  assert.equal(geometry.points.filter(point => point.seriesIndex === 0).length, 2)
  assert.equal(geometry.points.filter(point => point.seriesIndex === 1).length, 2)
})

test('should filter non-positive values when drawing a pie chart', () => {
  // Arrange
  const input = { kind: 'pie', columns: ['x', 'v'], rows: [['a', -1], ['b', 0], ['c', 10], ['d', 30]], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, false)
  assert.equal(geometry.slices.length, 2)
  assert.equal(geometry.slices[0].ratio, 0.25)
  assert.equal(geometry.slices[1].ratio, 0.75)
  assert.equal(geometry.slices[0].startAngle, -Math.PI / 2)
  assert.equal(geometry.slices[0].endAngle, geometry.slices[1].startAngle)
  assert.ok(Math.abs(geometry.slices[1].endAngle - (Math.PI * 3) / 2) < 1e-9)
})

test('should return an empty pie when no positive value exists', () => {
  // Arrange
  const input = { kind: 'pie', columns: ['x', 'v'], rows: [['a', -1], ['b', '0'], ['c', '']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, true)
  assert.deepEqual(geometry.slices, [])
  assert.deepEqual(geometry.legend, [])
})

test('should truncate the displayed label but keep the full label', () => {
  // Arrange
  const fullLabel = 'a-very-long-category-name-beyond-limit'
  const input = { kind: 'line', columns: ['x', 'v'], rows: [[fullLabel, '1']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.points[0].fullLabel, fullLabel)
  assert.equal(geometry.points[0].label, `${fullLabel.slice(0, CHART_LABEL_MAX)}…`)
  assert.equal(geometry.points[0].label.length, CHART_LABEL_MAX + 1)
  assert.equal(geometry.categories[0].fullLabel, fullLabel)
  assert.equal(truncateChartLabel(fullLabel), geometry.points[0].label)
  assert.equal(truncateChartLabel('short'), 'short')
})

test('should return an empty series when every Y value is non-numeric', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', 'foo'], ['b', ''], ['c', null]], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.empty, true)
  assert.deepEqual(geometry.points, [])
  assert.deepEqual(geometry.bars, [])
  assert.equal(numericColumnIndexes(['x', 'v'], [['a', 'foo'], ['b', '']]).length, 0)
})

test('should keep negative bars anchored on the zero baseline', () => {
  // Arrange
  const input = { kind: 'bar', columns: ['x', 'v'], rows: [['a', '-10'], ['b', '20']], x: 0, y: [1], ...BASE }
  // Act
  const geometry = buildChartGeometry(input)
  // Assert
  assert.equal(geometry.bars.length, 2)
  // 负值柱子从 0 基准向下生长；正值柱子顶端在数值处、底部贴 0 基准。
  assert.equal(geometry.bars[0].y, geometry.zeroY)
  assert.ok(geometry.bars[1].y < geometry.zeroY)
  assert.equal(geometry.bars[1].y + geometry.bars[1].height, geometry.zeroY)
  assert.ok(geometry.bars[0].height > 0)
  assert.ok(geometry.bars[1].height > 0)
})

test('should normalize empty and non-numeric cells when parsing numbers', () => {
  // Act / Assert
  assert.equal(parseChartNumber(''), null)
  assert.equal(parseChartNumber(null), null)
  assert.equal(parseChartNumber(undefined), null)
  assert.equal(parseChartNumber('abc'), null)
  assert.equal(parseChartNumber(Number.NaN), null)
  assert.equal(parseChartNumber('0'), 0)
  assert.equal(parseChartNumber('-3.5'), -3.5)
  assert.equal(parseChartNumber(42), 42)
})

test('should start the line path with move and continue with line segments', () => {
  assert.equal(linePath([
    { x: 0, y: 10 },
    { x: 20, y: 0 },
    { x: 40, y: 30 },
  ]), 'M 0 10 L 20 0 L 40 30')
  assert.equal(linePath([]), '')
})
