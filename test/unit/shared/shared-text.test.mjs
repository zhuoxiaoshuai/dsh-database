import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { clipSql } from '../../../src/shared/execution.ts'
import { sha256Hex } from '../../../src/shared/sha256.ts'
import { parseJsonStructure } from '../../../src/client/workspace/parts/json-structure.ts'

const reference = bytes => createHash('sha256').update(bytes).digest('hex')

/** 临时隐藏 crypto.subtle，模拟 http://内网IP 这类非安全上下文。 */
function withoutSubtle(run) {
  const cryptoApi = globalThis.crypto
  Object.defineProperty(cryptoApi, 'subtle', { value: undefined, configurable: true })
  try { return run() } finally { delete cryptoApi.subtle }
}

test('clipSql truncates by UTF-8 bytes without splitting characters', () => {
  const sql = '数'.repeat(6000) // 18000 bytes > 16 KiB
  const clipped = clipSql(sql)
  assert.ok(clipped, '截断结果不得为空')
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 16 * 1024)
  assert.ok(!clipped.includes('\uFFFD'), 'must not produce replacement characters')
})

test('clipSql preserves short SQL unchanged and rejects non-string input', () => {
  assert.equal(clipSql('SELECT 1'), 'SELECT 1')
  assert.equal(clipSql(''), undefined)
  assert.equal(clipSql(undefined), undefined)
  assert.equal(clipSql(null), undefined)
  assert.equal(clipSql(42), undefined)
})

test('clipSql keeps mixed ASCII and multibyte content inside the byte budget', () => {
  const mixed = 'SELECT 1 -- 中文注释'.repeat(2000)
  const clipped = clipSql(mixed)
  assert.ok(clipped)
  assert.ok(Buffer.byteLength(clipped, 'utf8') <= 16 * 1024)
  assert.ok(!clipped.includes('\uFFFD'))
})

test('sha256Hex matches the published test vectors through WebCrypto', async () => {
  assert.equal(await sha256Hex(new Uint8Array()), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(await sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
})

test('sha256Hex falls back to the pure JS implementation without crypto.subtle', async () => {
  const empty = await withoutSubtle(() => sha256Hex(new Uint8Array()))
  assert.equal(empty, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  const abc = await withoutSubtle(() => sha256Hex(new TextEncoder().encode('abc')))
  assert.equal(abc, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('sha256Hex handles block boundaries and long inputs exactly like Node', async () => {
  for (const length of [55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
    const bytes = new Uint8Array(randomBytes(length))
    const native = await sha256Hex(bytes)
    assert.equal(native, reference(bytes), `native length ${length}`)
    const fallback = await withoutSubtle(() => sha256Hex(bytes))
    assert.equal(fallback, native, `fallback length ${length}`)
  }
  const million = new TextEncoder().encode('a'.repeat(1_000_000))
  assert.equal(await withoutSubtle(() => sha256Hex(million)), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0')
})

test('objects and arrays open the structured view', () => {
  assert.deepEqual(parseJsonStructure('{"a":1,"b":[2,3]}'), { a: 1, b: [2, 3] })
  assert.deepEqual(parseJsonStructure('[1,"x",null]'), [1, 'x', null])
})

test('scalars and invalid text stay in the raw view', () => {
  assert.equal(parseJsonStructure('42'), undefined)
  assert.equal(parseJsonStructure('"text"'), undefined)
  assert.equal(parseJsonStructure('null'), undefined)
  assert.equal(parseJsonStructure('not json'), undefined)
  assert.equal(parseJsonStructure(''), undefined)
})

test('values above the parse budget are not attempted', () => {
  const huge = `{"a":"${'x'.repeat(262144)}"}`
  assert.equal(parseJsonStructure(huge), undefined)
})
