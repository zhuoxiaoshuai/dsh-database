/**
 * 受控的环境变量修改：写入后必须在测试结束后恢复，避免跨用例/跨文件共享可变状态。
 *
 * 用法：
 *   const restore = withEnv(t, { DSH_HOME: directory, REDIS_URL: undefined })
 *   // patch 值为 undefined 表示删除该变量
 */
export function withEnv(t, patch = {}) {
  const previous = new Map()
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key])
    if (value === undefined || value === null) delete process.env[key]
    else process.env[key] = String(value)
  }
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  if (typeof t?.after === 'function') t.after(restore)
  return restore
}