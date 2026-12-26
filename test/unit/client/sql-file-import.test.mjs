import test from 'node:test'
import assert from 'node:assert/strict'
import { countScriptLines, decodeScriptBytes, formatByteSize, formatCount, formatDuration } from '../../../src/client/sql-file-import.ts'

test('auto encoding detects BOM first, then strict UTF-8, then GB18030', () => {
  const utf8Bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('SELECT 1;')])
  assert.deepEqual(decodeScriptBytes(utf8Bom, 'auto'), { encoding: 'utf-8', text: 'SELECT 1;' })
  const utf16le = new Uint8Array([0xFF, 0xFE, 0x53, 0x00, 0x45, 0x00])
  assert.deepEqual(decodeScriptBytes(utf16le, 'auto'), { encoding: 'utf-16le', text: 'SE' })
  const utf16be = new Uint8Array([0xFE, 0xFF, 0x00, 0x53, 0x00, 0x45])
  assert.deepEqual(decodeScriptBytes(utf16be, 'auto'), { encoding: 'utf-16be', text: 'SE' })
  // GB18030：「中文」= D6 D0 CE C4，不是合法 UTF-8，自动回退 GB18030。
  const gb = new Uint8Array([0xD6, 0xD0, 0xCE, 0xC4])
  assert.deepEqual(decodeScriptBytes(gb, 'auto'), { encoding: 'gb18030', text: '中文' })
})

test('explicit encoding is strict and reports a switchable error', () => {
  const gb = new Uint8Array([0xD6, 0xD0, 0xCE, 0xC4])
  assert.deepEqual(decodeScriptBytes(gb, 'gb18030'), { encoding: 'gb18030', text: '中文' })
  assert.throws(() => decodeScriptBytes(gb, 'utf-8'), /UTF-8 无法解码/)
  assert.deepEqual(decodeScriptBytes(new Uint8Array([0xFF, 0xFE, 0x41, 0x00]), 'utf-16le'), { encoding: 'utf-16le', text: 'A' })
})

test('line count ignores a trailing newline and byte size is compact', () => {
  assert.equal(countScriptLines(''), 0)
  assert.equal(countScriptLines('SELECT 1;\n'), 1)
  assert.equal(countScriptLines('SELECT 1;\r\nSELECT 2;'), 2)
  assert.equal(formatByteSize(512), '512 B')
  assert.equal(formatByteSize(8602), '8.4 KB')
  assert.equal(formatByteSize(3 * 1024 * 1024), '3.0 MB')
})

for (const [ms, expected] of [
  [0, '0 ms'],
  [999, '999 ms'],
  [1000, '1.00 s'],
  [1234.5, '1.23 s'],
  [-20, '0 ms'],
]) test(`duration format for ${ms} ms → ${expected}`, () => {
  assert.equal(formatDuration(ms), expected)
})

test('count format groups thousands with commas', () => {
  assert.equal(formatCount(1234567), '1,234,567')
  assert.equal(formatCount(0), '0')
})