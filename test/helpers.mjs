import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 清理临时目录。
 *
 * Windows 上刚被终止的 JVM 会短暂占住它拷贝过去的 jar，直接删会抛 EPERM/EBUSY，
 * 让一个功能测试因为“打扫卫生”而变红。rmSync 的 maxRetries 正是为这类瞬时锁设计：
 * 遇到 EBUSY/EPERM/ENOTEMPTY 时按 retryDelay 线性退避重试。
 * 退到上限仍失败只告警，不把清理失败当产品缺陷。
 */
function removeTemporary(directory) {
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch (error) {
    if (!['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error?.code)) throw error
    console.warn(`[temporaryDirectory] 未能清理 ${directory}：${error.code}`)
  }
}

export function temporaryDirectory(tOrPrefix, maybePrefix) {
  const t = typeof tOrPrefix === 'string' ? undefined : tOrPrefix
  const prefix = typeof tOrPrefix === 'string' ? tOrPrefix : maybePrefix
  const directory = mkdtempSync(join(tmpdir(), prefix))
  const cleanup = () => removeTemporary(directory)
  if (t) {
    t.after(cleanup)
    return directory
  }
  return { directory, cleanup }
}

export function connectionInput(overrides = {}) {
  return {
    name: 'fixture',
    dialect: 'mysql',
    host: 'db.test',
    port: 3306,
    database: 'app',
    oracleMode: 'service',
    username: 'reader',
    password: 'secret',
    environment: 'sit',
    ...overrides,
  }
}
