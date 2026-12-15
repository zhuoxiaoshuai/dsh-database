import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 同步原子写文本：先写 temp 再 rename，避免写一半崩溃留下半坏文件。 */
export function atomicWriteFileSync(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' })
    renameSync(temp, path)
  } finally { rmSync(temp, { force: true }) }
}

/** 异步原子写文本：先写 temp 再 rename，避免写一半崩溃留下半坏文件。 */
export async function atomicWriteFileAsync(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally { await rm(temp, { force: true }) }
}

export function readJsonFileSync(path: string, maxBytes: number): unknown {
  if (statSync(path).size > maxBytes) throw new Error('JSON 文件超过安全读取上限。')
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function writeJsonFile(path: string, value: unknown): void {
  atomicWriteFileSync(path, JSON.stringify(value))
}
