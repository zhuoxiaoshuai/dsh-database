import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { sha256Hex } from '../src/shared/sha256.ts'

const reference = bytes => createHash('sha256').update(bytes).digest('hex')

/** 临时隐藏 crypto.subtle，模拟 http://内网IP 这类非安全上下文。 */
function withoutSubtle(run) {
  const cryptoApi = globalThis.crypto
  Object.defineProperty(cryptoApi, 'subtle', { value: undefined, configurable: true })
  try { return run() } finally { delete cryptoApi.subtle }
}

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
