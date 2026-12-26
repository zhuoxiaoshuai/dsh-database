export type ScriptEncoding = 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be'
export type ScriptEncodingChoice = 'auto' | ScriptEncoding

export const SCRIPT_ENCODING_OPTIONS: { value: ScriptEncodingChoice; label: string }[] = [
  { value: 'auto', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030' },
  { value: 'utf-16le', label: 'UTF-16LE' },
  { value: 'utf-16be', label: 'UTF-16BE' },
]

export const SCRIPT_ENCODING_LABEL: Record<ScriptEncoding, string> = {
  'utf-8': 'UTF-8',
  gb18030: 'GB18030',
  'utf-16le': 'UTF-16LE',
  'utf-16be': 'UTF-16BE',
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value)
}

/**
 * 解码 SQL 脚本：自动识别先看 BOM（UTF-8 / UTF-16LE / UTF-16BE），否则严格 UTF-8，再回退 GB18030。
 * 手动选择时严格按所选编码解码，失败给出可操作提示。
 */
export function decodeScriptBytes(bytes: Uint8Array, choice: ScriptEncodingChoice): { text: string; encoding: ScriptEncoding } {
  if (choice === 'auto') {
    if (hasPrefix(bytes, [0xEF, 0xBB, 0xBF])) return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3)), encoding: 'utf-8' }
    if (hasPrefix(bytes, [0xFF, 0xFE])) return { text: new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2)), encoding: 'utf-16le' }
    if (hasPrefix(bytes, [0xFE, 0xFF])) return { text: new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2)), encoding: 'utf-16be' }
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
    } catch {
      try {
        return { text: new TextDecoder('gb18030', { fatal: true }).decode(bytes), encoding: 'gb18030' }
      } catch {
        return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' }
      }
    }
  }
  let offset = 0
  if (choice === 'utf-8' && hasPrefix(bytes, [0xEF, 0xBB, 0xBF])) offset = 3
  if (choice === 'utf-16le' && hasPrefix(bytes, [0xFF, 0xFE])) offset = 2
  if (choice === 'utf-16be' && hasPrefix(bytes, [0xFE, 0xFF])) offset = 2
  try {
    return { encoding: choice, text: new TextDecoder(choice, { fatal: true }).decode(bytes.subarray(offset)) }
  } catch {
    throw new Error(`按 ${SCRIPT_ENCODING_LABEL[choice]} 无法解码，请换一种编码。`)
  }
}

/** 逻辑行数：末尾换行不额外算一行。 */
export function countScriptLines(text: string): number {
  if (!text) return 0
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.length
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function formatClock(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US')
}