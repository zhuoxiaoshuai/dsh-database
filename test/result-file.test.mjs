import test from 'node:test'
import assert from 'node:assert/strict'
import { resultCsvExceedsBytes, writeResultFile } from '../src/host/result-file.ts'

const CWD = '/ws'
/** CSV 落盘固定前置的 UTF-8 BOM，与 buildCsv 保持一致。 */
const BOM = '\uFEFF'

/** 归一化为绝对 posix 路径，供 fake fs 使用。 */
function normalizePath(path, cwd = CWD) {
  const base = path.startsWith('/') ? path : `${cwd}/${path}`
  const parts = []
  for (const part of base.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** 最小结构化 fs 假实现：只覆盖写入器用到的方法。 */
function createFakeFs(initial = {}, overrides = {}) {
  const files = new Map(Object.entries(initial).map(([path, value]) => [path, { content: value.content, mtimeMs: value.mtimeMs ?? 0 }]))
  const deleted = []
  let clock = 1000
  const fs = {
    resolve: async (path, opts = {}) => ({ targetKey: normalizePath(path, opts.cwd ?? CWD), displayPath: path }),
    contains: (parent, child) => child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`),
    listDir: async target => {
      const prefix = `${target.targetKey}/`
      return [...files.keys()]
        .filter(path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
        .map(path => ({ name: path.slice(prefix.length), type: 'file', target: { targetKey: path, displayPath: path } }))
        .sort((left, right) => left.name.localeCompare(right.name))
    },
    stat: async target => {
      const file = files.get(target.targetKey)
      return file ? { type: 'file', mtimeMs: file.mtimeMs } : undefined
    },
    writeText: async (target, content) => {
      if (overrides.failWrite) throw new Error('write denied')
      files.set(target.targetKey, { content, mtimeMs: ++clock })
      return { operation: 'create' }
    },
    deleteFile: async target => {
      if (overrides.failDelete) throw new Error('delete denied')
      files.delete(target.targetKey)
      deleted.push(target.targetKey)
      return { before: null }
    },
  }
  return { fs, files, deleted, read: path => files.get(normalizePath(path))?.content }
}

function input(fake, extra = {}) {
  return { fs: fake.fs, cwd: CWD, executionId: 'run-1', columns: ['id', 'note'], rows: [], ...extra }
}

test('should serialize header and escape comma, quote, LF and CR when writing CSV', async () => {
  const fake = createFakeFs()
  const rows = [
    [1, 'plain'],
    [2, 'a,b'],
    [3, 'say "hi"'],
    [4, null],
    [5, 'line1\nline2'],
    [6, 'carriage\rreturn'],
    [7, { a: 1 }],
    [8, [1, 2]],
    [9, true],
  ]
  const outcome = await writeResultFile(input(fake, { columns: ['id', 'note'], rows }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.format, 'csv')
  assert.equal(outcome.rowCount, rows.length)
  const expected = [
    'id,note',
    '1,plain',
    '2,"a,b"',
    '3,"say ""hi"""',
    '4,',
    '5,"line1\nline2"',
    '6,"carriage\rreturn"',
    '7,"{""a"":1}"',
    '8,"[1,2]"',
    '9,true',
  ].join('\n')
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.equal(content, `${BOM}${expected}`)
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}${expected}`, 'utf8'))
})

test('should quote header fields containing commas', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile(input(fake, { columns: ['a,b', 'c'], rows: [['1', '2']] }))
  assert.equal(outcome.ok, true)
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}"a,b",c\n1,2`)
})

test('should replace masked cells with the fixed redaction marker', async () => {
  const fake = createFakeFs()
  const rows = [[1, { masked: true, type: 'string', length: 5 }], [2, { masked: true, type: 'null' }]]
  const outcome = await writeResultFile(input(fake, { rows }))
  assert.equal(outcome.ok, true)
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}id,note\n1,[REDACTED]\n2,[REDACTED]`)
})

test('should neutralize spreadsheet formula injection in string cells', async () => {
  const fake = createFakeFs()
  const rows = [
    [1, '=1+1'],
    [2, '+SUM(A1)'],
    [3, '-2+3'],
    [4, '@cmd'],
    [5, '\tfoo'],
    [6, '\rfoo'],
    [7, ' =1+1'],
    [8, '=cmd,1'],
    [9, 'plain'],
    [10, null],
    [11, { masked: true, type: 'string' }],
    [12, -2],
    [13, true],
  ]
  const outcome = await writeResultFile(input(fake, { rows }))
  assert.equal(outcome.ok, true)
  const expected = [
    'id,note',
    "1,'=1+1",
    "2,'+SUM(A1)",
    "3,'-2+3",
    "4,'@cmd",
    "5,'\tfoo",
    "6,\"'\rfoo\"",
    "7,' =1+1",
    '8,"\'=cmd,1"',
    '9,plain',
    '10,',
    '11,[REDACTED]',
    '12,-2',
    '13,true',
  ].join('\n')
  assert.equal(fake.read('.dsh/database-results/run-1.csv'), `${BOM}${expected}`)
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}${expected}`, 'utf8'))
})

test('should estimate size with the same formula guard as the CSV output', () => {
  const columns = ['note']
  const rows = [['=1+1']]
  const size = Buffer.byteLength(`${BOM}note\n'=1+1`, 'utf8')
  assert.equal(resultCsvExceedsBytes(columns, rows, size), false)
  assert.equal(resultCsvExceedsBytes(columns, rows, size - 1), true)
})

test('should write a UTF-8 BOM when serializing the result file', async () => {
  // Arrange
  const fake = createFakeFs()
  // Act
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  // Assert
  assert.equal(outcome.ok, true)
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.ok(content.startsWith(BOM))
  assert.deepEqual([...Buffer.from(content, 'utf8').subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('should include the BOM bytes in the reported size when writing succeeds', async () => {
  // Arrange
  const fake = createFakeFs()
  // Act
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  // Assert
  assert.equal(outcome.ok, true)
  const content = fake.read('.dsh/database-results/run-1.csv')
  assert.equal(outcome.bytes, Buffer.byteLength(content, 'utf8'))
  assert.equal(outcome.bytes, Buffer.byteLength(`${BOM}id,note\n1,a`, 'utf8'))
})

test('should count the BOM in the size guard when estimating the threshold', async () => {
  // Arrange：先真实落盘，拿到 buildCsv 的实际字节数作为基准
  const fake = createFakeFs()
  const columns = ['id', 'note']
  const rows = [[1, 'a,b'], [2, 'say "hi"']]
  const outcome = await writeResultFile(input(fake, { columns, rows }))
  assert.equal(outcome.ok, true)
  const actualBytes = Buffer.byteLength(fake.read('.dsh/database-results/run-1.csv'), 'utf8')
  assert.equal(outcome.bytes, actualBytes)
  // Act & Assert：阈值恰好等于实际字节数时不超限，少 1 字节即超限
  assert.equal(resultCsvExceedsBytes(columns, rows, actualBytes), false)
  assert.equal(resultCsvExceedsBytes(columns, rows, actualBytes - 1), true)
})

test('should degrade to fs-unavailable when no fs service is provided', async () => {
  const outcome = await writeResultFile({ fs: undefined, cwd: CWD, executionId: 'run-1', columns: ['id'], rows: [] })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'fs-unavailable')
})

test('should degrade to cwd-unavailable when the workspace root is missing', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile(input(fake, { cwd: undefined }))
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'cwd-unavailable')
})

test('should reject execution ids outside the allowed character set', async () => {
  const fake = createFakeFs()
  for (const executionId of ['', '..', '../escape', 'a/b', 'a b', 'a:b']) {
    const outcome = await writeResultFile(input(fake, { executionId }))
    assert.equal(outcome.ok, false, `executionId ${JSON.stringify(executionId)} 应被拒绝`)
    assert.equal(outcome.reason, 'invalid-execution-id')
  }
})

test('should reject a resolved path that escapes the workspace root', async () => {
  const fake = createFakeFs()
  const outcome = await writeResultFile({ ...input(fake), fs: { ...fake.fs, contains: () => false } })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'path-escape')
  assert.equal(fake.files.size, 0)
})

test('should write the result file and delete the oldest files beyond the keep limit', async () => {
  const initial = {}
  for (let index = 0; index < 25; index += 1) {
    const name = `old-${String(index).padStart(2, '0')}.csv`
    initial[`${CWD}/.dsh/database-results/${name}`] = { content: 'x', mtimeMs: index + 1 }
  }
  const fake = createFakeFs(initial)
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.path, '.dsh/database-results/run-1.csv')
  assert.equal(fake.deleted.length, 6)
  assert.deepEqual(fake.deleted, [0, 1, 2, 3, 4, 5].map(index => `${CWD}/.dsh/database-results/old-${String(index).padStart(2, '0')}.csv`))
  // 结果目录首次写入会顺带写一份自带 `.gitignore`，保留数量只数结果文件。
  assert.equal([...fake.files.keys()].filter(path => path.endsWith('.csv')).length, 20)
  assert.equal(fake.files.get(`${CWD}/.dsh/database-results/.gitignore`)?.content, '*\n')
  assert.equal(fake.files.has(`${CWD}/.dsh/database-results/run-1.csv`), true)
})

test('should ignore cleanup failures and still report a successful write', async () => {
  const initial = {
    [`${CWD}/.dsh/database-results/old.csv`]: { content: 'x', mtimeMs: 1 },
  }
  const fake = createFakeFs(initial, { failDelete: true })
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']], maxFiles: 1 }))
  assert.equal(outcome.ok, true)
  assert.equal(outcome.path, '.dsh/database-results/run-1.csv')
})

test('should never throw when the filesystem write fails', async () => {
  const fake = createFakeFs({}, { failWrite: true })
  const outcome = await writeResultFile(input(fake, { rows: [['1', 'a']] }))
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, 'write-failed')
})
