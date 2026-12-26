/**
 * 测试连接结果只留一行关键信息。
 * 各驱动回传的原生版本串差异极大（MySQL 带发行版后缀、PostgreSQL 带编译信息、SQL Server 的 @@VERSION 是四行），
 * 连接弹窗与连接树都不直接展示原文：版本归一到 x.y[.z]，失败只留首行，超长截断。
 */
export const VERSION_MAX = 24
export const FAILURE_MAX = 120

/** 取版本号主体：优先带标记的版本（OceanBase_CE-v4.2.1.4 / TiDB-v7.5.0 / Release 19.0.0.0.0），否则第一段 x.y[.z]。 */
export function shortVersion(value: unknown): string {
  const line = String(value ?? '').split(/[\r\n]+/)[0].replace(/\s+/g, ' ').trim()
  if (!line) return ''
  // 分支版本必须优先：MySQL 兼容层回传 5.7.25-OceanBase_CE-v4.2.1.4，首个数字是协议版本，不是用户要看的版本。
  const tagged = line.match(/(?:\bv|release\s+)(\d+(?:\.\d+){1,4})/i)?.[1]
  const version = tagged ?? line.match(/\d+(?:\.\d+){1,4}/)?.[0]
  if (version) return version
  return line.length > VERSION_MAX ? `${line.slice(0, VERSION_MAX)}…` : line
}

/** 成功文案固定三段：`连接成功 · <版本> · <ms> ms`，不受驱动原文长度影响。 */
export function connectionTestSuccess(version: unknown, elapsedMs: unknown): string {
  const ms = Number(elapsedMs)
  const elapsed = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0
  return `连接成功 · ${shortVersion(version) || '已连接'} · ${elapsed} ms`
}

/** 压成一行：去换行、压缩连续空白，超长截断。连接树、状态行同样用它。 */
export function singleLineText(value: unknown, max = FAILURE_MAX): string {
  const raw = value instanceof Error ? value.message : String(value ?? '')
  const line = raw.split(/[\r\n]+/).map(item => item.replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/** 失败文案里最值得保留的定位信息：`'user'@'host'` 或 `user@host`。 */
const FAILURE_IDENTITY = /(?:'[^']+'|[\w.-]+)@(?:'[^']+'|[\w.:-]+)/

/**
 * 失败文案只保留首行：驱动会把多行堆栈、连接串片段塞进 message，弹窗不展示第二行。
 * 超长时优先保住 `user@host` 段并把它压到前部（`前缀…user@host`）：
 * 界面是单行 text-overflow:ellipsis，若把定位段留在 120 字符尾部，浏览器省略号仍会把它吃掉。
 */
export function connectionFailureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const line = raw.split(/[\r\n]+/).map(item => item.replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  if (!line) return '连接失败，请检查连接信息。'
  if (line.length <= FAILURE_MAX) return line
  const identity = line.match(FAILURE_IDENTITY)
  if (identity && identity[0].length <= 80) {
    const segment = identity[0]
    const end = (identity.index ?? 0) + segment.length
    if (end > FAILURE_MAX) {
      const before = line.slice(0, identity.index ?? 0).trimEnd()
      const head = before.slice(0, Math.min(16, Math.max(0, FAILURE_MAX - segment.length - 1))).trimEnd()
      return head ? `${head}…${segment}` : segment
    }
  }
  return `${line.slice(0, FAILURE_MAX)}…`
}
