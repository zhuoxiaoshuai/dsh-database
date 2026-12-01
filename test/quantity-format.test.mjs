import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// table-structure.tsx 是 .tsx，Node 不能直接剥离类型；用现有 esbuild 打包成 ESM 后导入。
const { outputFiles } = await build({
  stdin: {
    contents: `export { formatBytes, formatBytesText, formatCount } from './src/client/table-structure.tsx'`,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    sourcefile: 'quantity-format-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  logLevel: 'silent',
})
const { formatBytes, formatBytesText, formatCount } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)

test('should format bytes by unit when value crosses each boundary', () => {
  // Arrange / Act / Assert：表驱动覆盖 0、未知与各级边界
  const cases = [
    [0, { value: '0', unit: 'B' }],
    [1023, { value: '1023', unit: 'B' }],
    [1024, { value: '1', unit: 'KB' }],
    [356352, { value: '348', unit: 'KB' }],
    [1048576, { value: '1.0', unit: 'MB' }],
    [2147483648, { value: '2.0', unit: 'GB' }],
    [13314398618, { value: '12.4', unit: 'GB' }],
    [null, null],
    [undefined, null],
    ['', null],
    [NaN, null],
    [Infinity, null],
    [-1, null],
  ]
  for (const [input, expected] of cases) assert.deepEqual(formatBytes(input), expected, `formatBytes(${String(input)})`)
})

test('should keep 0 as a valid value and render unknown as dash when formatting text', () => {
  assert.equal(formatBytesText(0), '0 B')
  assert.equal(formatBytesText(null), '—')
  assert.equal(formatBytesText(''), '—')
  assert.equal(formatBytesText(2048), '2 KB')
  assert.equal(formatBytesText(2147483648), '2.0 GB')
})

test('should add thousands separators and reject non-finite counts', () => {
  assert.deepEqual(formatCount(0), { value: '0' })
  assert.deepEqual(formatCount(1204533), { value: '1,204,533' })
  assert.deepEqual(formatCount(12.6), { value: '13' })
  assert.equal(formatCount(null), null)
  assert.equal(formatCount(NaN), null)
  assert.equal(formatCount(-5), null)
})
