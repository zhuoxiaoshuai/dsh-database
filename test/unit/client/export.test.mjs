import test from 'node:test'
import assert from 'node:assert/strict'
import { collectAllPages, EXPORT_ALL_MAX_ROWS } from '../../../src/client/sql/export-all.ts'
import { formatTsv } from '../../../src/client/grid-copy/format.ts'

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
