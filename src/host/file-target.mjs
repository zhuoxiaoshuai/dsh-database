import { realpathSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, extname, join, normalize, resolve, sep } from 'node:path'

const WINDOWS = process.platform === 'win32'
export const DEFAULT_EXTENSIONS = ['.db', '.sqlite', '.sqlite3']

/**
 * 可选的目录收紧：只认 `DSH_SQLITE_ROOTS`（path.delimiter 分隔）。
 * 未配置时返回空数组，表示不限制位置——文件由用户在系统框里选定，选定即授权。
 * 放在 host 层，picker 与 driver 共用；driver 再 re-export，避免宿主反向依赖驱动。
 */
export function sqliteRoots(env = process.env) {
  const configured = typeof env?.DSH_SQLITE_ROOTS === 'string' ? env.DSH_SQLITE_ROOTS.trim() : ''
  return configured ? configured.split(delimiter).map(item => item.trim()).filter(Boolean).map(root => resolve(root)) : []
}

function invalidPath() {
  return new Error('文件路径无效。')
}

/**
 * 规范化文件路径：解析相对路径与 `..`，优先取真实路径，Windows 统一小写。
 * 文件不存在时解析父目录，避免符号链接把目标带出白名单。
 */
export function normalizeFilePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || /[\x01-\x1f]/.test(value)) throw invalidPath()
  let file = value.trim()
  if (WINDOWS) file = file.replaceAll('/', '\\')
  file = resolve(file)
  try {
    file = realpathSync.native(file)
  } catch {
    try { file = join(realpathSync.native(dirname(file)), basename(file)) } catch { /* 文件与父目录都不存在时保留 resolve 结果 */ }
  }
  file = normalize(file)
  return WINDOWS ? file.toLowerCase() : file
}

/**
 * 校验文件目标并返回规范化后的真实路径。
 * 扩展名始终校验；`roots` 为空时不限制所在目录（用户选定即授权），
 * 配置了白名单才额外要求文件落在白名单目录内。
 * @param {string} value
 * @param {{roots?: string[], extensions?: string[]}} [options]
 */
export function assertFileTargetAllowed(value, { roots = [], extensions = DEFAULT_EXTENSIONS } = {}) {
  const file = normalizeFilePath(value)
  const extension = extname(file).toLowerCase()
  if (!extensions.includes(extension)) throw new Error('文件扩展名不在允许范围。')
  if (!Array.isArray(roots)) throw new Error('文件允许目录配置无效。')
  if (!roots.length) return file
  const allowed = roots.map(root => normalizeFilePath(root))
  const inside = allowed.some(root => file === root || file.startsWith(root.endsWith(sep) ? root : root + sep))
  if (!inside) throw new Error('文件不在允许目录内。')
  return file
}

/** 连接指纹使用真实路径；能拿到设备/ inode 时一并纳入，避免不同文件共用缓存。 */
export function fileFingerprint(value) {
  const file = normalizeFilePath(value)
  try {
    const stat = statSync(file)
    return `${file}\0${stat.dev}:${stat.ino}`
  } catch {
    return file
  }
}
