/** 文本域选区/行操作共享的纯函数。 */
export function clamp(value: number, length: number): number {
  return Math.max(0, Math.min(length, Number.isFinite(value) ? value : length))
}

export function lineStartAt(value: string, index: number): number {
  return index <= 0 ? 0 : value.lastIndexOf('\n', index - 1) + 1
}
