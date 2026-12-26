/**
 * 字节数组 ↔ Base64 互转的 shared 工具。
 *
 * 设计：优先用浏览器全局 btoa/atob（覆盖 Chrome/Edge/Safari 以及 vite dev server），
 * 仅在 btoa/atob 不可用时（Node 老版本）回退到 Buffer。
 * 避免用 TextDecoder 转 UTF-8 再 base64：那会把 \x00–\x7F 以外的字节路径搞复杂。
 */

/** 字节数组 → Base64 字符串。 */
export function base64FromBytes(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  if (typeof btoa === 'function') return btoa(binary)
  return Buffer.from(bytes).toString('base64')
}

/** Base64 字符串 → 字节数组。返回类型显式声明为不带泛型的 Uint8Array，与 BlobPart 等 API 签名兼容。 */
export function bytesFromBase64(value: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(value)
    return Uint8Array.from(binary, char => char.charCodeAt(0))
  }
  return new Uint8Array(Buffer.from(value, 'base64'))
}
