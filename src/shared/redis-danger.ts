/** Redis 危险命令前端确认：只做提示，不替代宿主命令策略（黑名单/审批仍由宿主决定）。 */

export type RedisDangerKind = 'flush' | 'blocking' | 'destructive' | 'config'

export type RedisDangerMatch = {
  command: string
  kind: RedisDangerKind
  message: string
}

export type RedisDangerPrompt = {
  title: string
  body: string
  confirmLabel: string
  danger: boolean
}

type DangerRule = { words: string[]; kind: RedisDangerKind; message: string }

const RULES: DangerRule[] = [
  { words: ['FLUSHALL'], kind: 'flush', message: 'FLUSHALL 会清空当前实例所有数据库的数据' },
  { words: ['FLUSHDB'], kind: 'flush', message: 'FLUSHDB 会清空当前数据库的全部 Key' },
  { words: ['KEYS'], kind: 'blocking', message: 'KEYS 会遍历全部 Key，数据量大时可能阻塞 Redis' },
  { words: ['SHUTDOWN'], kind: 'destructive', message: 'SHUTDOWN 会停止 Redis 服务' },
  { words: ['SWAPDB'], kind: 'destructive', message: 'SWAPDB 会交换两个数据库的数据' },
  { words: ['MIGRATE'], kind: 'destructive', message: 'MIGRATE 会把 Key 迁移到其他实例并从当前库删除' },
  { words: ['RESTORE'], kind: 'destructive', message: 'RESTORE 会用序列化内容覆盖同名 Key' },
  { words: ['CONFIG', 'SET'], kind: 'config', message: 'CONFIG SET 会在运行时修改 Redis 配置' },
  { words: ['SCRIPT', 'FLUSH'], kind: 'config', message: 'SCRIPT FLUSH 会清除服务端 Lua 脚本缓存' },
  { words: ['FUNCTION', 'FLUSH'], kind: 'config', message: 'FUNCTION FLUSH 会删除服务端所有函数库' },
]

const PRIORITY: Record<RedisDangerKind, number> = { flush: 0, blocking: 1, destructive: 2, config: 3 }

/** 取一行命令的前两个参数（已去掉引号并转大写），足够匹配两段式命令。 */
function commandWords(line: string): string[] {
  const words: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  let match: RegExpExecArray | null
  while (words.length < 2 && (match = pattern.exec(line))) {
    words.push((match[1] ?? match[2] ?? match[3] ?? '').toUpperCase())
  }
  return words
}

function matchLine(line: string): RedisDangerMatch | undefined {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return undefined
  const words = commandWords(trimmed)
  for (const rule of RULES) {
    if (rule.words.every((word, index) => words[index] === word)) {
      return { command: rule.words.join(' '), kind: rule.kind, message: rule.message }
    }
  }
  return undefined
}

/** 多行命令逐行检查，命中多条时按危险程度返回最需要确认的一条。 */
export function analyzeRedisCommand(text: string): RedisDangerMatch | undefined {
  if (!text) return undefined
  let found: RedisDangerMatch | undefined
  for (const line of text.split(/\r?\n/)) {
    const hit = matchLine(line)
    if (hit && (!found || PRIORITY[hit.kind] < PRIORITY[found.kind])) found = hit
  }
  return found
}

export const REDIS_DANGER_SUMMARY_LIMIT = 160

/** 生成确认弹窗内容：展示目标连接、DB 与截断后的命令摘要；非危险命令返回 undefined。 */
export function redisDangerPrompt(
  text: string,
  target: { connectionName?: string; database?: string },
): RedisDangerPrompt | undefined {
  const match = analyzeRedisCommand(text)
  if (!match) return undefined
  const compact = text.trim().replace(/\s+/g, ' ')
  const summary = compact.slice(0, REDIS_DANGER_SUMMARY_LIMIT) + (compact.length > REDIS_DANGER_SUMMARY_LIMIT ? '…' : '')
  const connection = target.connectionName?.trim() || 'Redis'
  const database = target.database?.trim() || '0'
  return {
    title: `确认执行 ${match.command}`,
    body: `目标：${connection} · DB ${database}；${match.message}；命令：${summary}`,
    confirmLabel: match.kind === 'flush' ? '确认清空' : '确认执行',
    danger: match.kind === 'flush' || match.kind === 'destructive',
  }
}