import type { RedisValue } from '../../shared/redis-result.ts'
import { displayBytes } from '../../shared/redis-bytes.ts'

export type RedisStructuredResult =
  | { kind: 'info'; sections: { title: string; entries: { key: string; value: string }[] }[] }
  | { kind: 'table'; columns: { key: string; label: string }[]; rows: Record<string, string>[] }

function commandParts(command: string | undefined): { name: string; sub?: string } | undefined {
  if (!command) return undefined
  const tokens = command.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return undefined
  return { name: tokens[0].toUpperCase(), sub: tokens[1]?.toUpperCase() }
}

function valueText(value: RedisValue | undefined): string | undefined {
  if (!value) return undefined
  if (value.type === 'string' || value.type === 'integer' || value.type === 'error') return value.value
  if (value.type === 'binary') return displayBytes(value.value)
  return undefined
}

function cellText(value: RedisValue | undefined): string {
  if (!value) return ''
  if (value.type === 'nil' || value.type === 'truncated') return ''
  if (value.type === 'string' || value.type === 'integer' || value.type === 'error') return value.value
  if (value.type === 'binary') return displayBytes(value.value)
  if (value.type === 'array' || value.type === 'set') return value.value.map(cellText).join(' ')
  if (value.type === 'map') return value.value.map(([key, item]) => `${cellText(key)}:${cellText(item)}`).join(' ')
  return ''
}

export function parseRedisInfo(text: string): RedisStructuredResult | undefined {
  const sections: { title: string; entries: { key: string; value: string }[] }[] = []
  let current: { title: string; entries: { key: string; value: string }[] } | undefined
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      const title = line.replace(/^#+\s*/, '').trim()
      if (!title) continue
      current = { title, entries: [] }
      sections.push(current)
      continue
    }
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    if (!current) { current = { title: 'INFO', entries: [] }; sections.push(current) }
    current.entries.push({ key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() })
  }
  const kept = sections.filter(section => section.entries.length > 0)
  return kept.length ? { kind: 'info', sections: kept } : undefined
}

function parseSlowlog(value: RedisValue): RedisStructuredResult | undefined {
  if ((value.type !== 'array' && value.type !== 'set') || !Array.isArray(value.value)) return undefined
  const rows: Record<string, string>[] = []
  let withClient = false
  for (const entry of value.value) {
    if ((entry.type !== 'array' && entry.type !== 'set') || !Array.isArray(entry.value) || entry.value.length < 4) return undefined
    const fields = entry.value
    const id = cellText(fields[0])
    const timestamp = cellText(fields[1])
    const duration = cellText(fields[2])
    const args = fields[3]
    const command = args && (args.type === 'array' || args.type === 'set')
      ? args.value.map(cellText).join(' ')
      : cellText(args)
    if (!id) return undefined
    const client = fields[4] ? cellText(fields[4]) : ''
    if (fields[4]) withClient = true
    rows.push({ id, time: formatTimestamp(timestamp), duration: `${duration} μs`, command, ...(withClient ? { client } : {}) })
  }
  const columns = [
    { key: 'id', label: 'ID' },
    { key: 'time', label: '时间' },
    { key: 'duration', label: '耗时' },
    { key: 'command', label: '命令' },
    ...(withClient ? [{ key: 'client', label: '客户端' }] : []),
  ]
  return rows.length ? { kind: 'table', columns, rows } : undefined
}

function formatTimestamp(raw: string): string {
  const seconds = Number(raw)
  if (!Number.isFinite(seconds) || seconds <= 0) return raw
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function parseClientList(text: string): RedisStructuredResult | undefined {
  const rows: Record<string, string>[] = []
  const keys: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const pairs = [...line.matchAll(/([A-Za-z_]+)=([^\s]*)/g)]
    if (!pairs.length) return undefined
    const row: Record<string, string> = {}
    for (const match of pairs) {
      const key = match[1]
      if (!keys.includes(key)) keys.push(key)
      row[key] = match[2]
    }
    rows.push(row)
  }
  if (!rows.length) return undefined
  return { kind: 'table', columns: keys.map(key => ({ key, label: key })), rows }
}

function parseClusterNodes(text: string): RedisStructuredResult | undefined {
  const rows: Record<string, string>[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const fields = line.trim().split(/\s+/)
    if (fields.length < 8) return undefined
    rows.push({ id: fields[0], address: fields[1], flags: fields[2], master: fields[3] === '-' ? '' : fields[3], slots: fields.slice(8).join(' ') })
  }
  if (!rows.length) return undefined
  return {
    kind: 'table',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'address', label: '地址' },
      { key: 'flags', label: '标志' },
      { key: 'master', label: '主节点' },
      { key: 'slots', label: '槽位' },
    ],
    rows,
  }
}

function parseClusterSlots(value: RedisValue): RedisStructuredResult | undefined {
  if ((value.type !== 'array' && value.type !== 'set') || !Array.isArray(value.value)) return undefined
  const rows: Record<string, string>[] = []
  for (const slot of value.value) {
    if ((slot.type !== 'array' && slot.type !== 'set') || !Array.isArray(slot.value) || slot.value.length < 3) return undefined
    const start = cellText(slot.value[0])
    const end = cellText(slot.value[1])
    const master = slot.value[2]
    if (!start || !end || !master || (master.type !== 'array' && master.type !== 'set') || !Array.isArray(master.value)) return undefined
    const masterAddress = `${cellText(master.value[0])}:${cellText(master.value[1])}`
    const replicas = slot.value.slice(3).filter(item => (item.type === 'array' || item.type === 'set') && Array.isArray(item.value))
      .map(item => `${cellText((item as { value: RedisValue[] }).value[0])}:${cellText((item as { value: RedisValue[] }).value[1])}`).join(', ')
    rows.push({ start, end, master: masterAddress, replicas })
  }
  if (!rows.length) return undefined
  return {
    kind: 'table',
    columns: [
      { key: 'start', label: '起始槽' },
      { key: 'end', label: '结束槽' },
      { key: 'master', label: '主节点' },
      { key: 'replicas', label: '从节点' },
    ],
    rows,
  }
}

/** 仅把确认匹配的命令结果转成结构化视图；不符合预期结构返回 undefined，由调用方回退原样渲染。 */
export function parseRedisStructured(command: string | undefined, value: RedisValue | undefined): RedisStructuredResult | undefined {
  const parts = commandParts(command)
  if (!parts || !value) return undefined
  const text = valueText(value)
  if (parts.name === 'INFO' && text !== undefined) return parseRedisInfo(text)
  if (parts.name === 'SLOWLOG' && parts.sub === 'GET') return parseSlowlog(value)
  if (parts.name === 'CLIENT' && parts.sub === 'LIST' && text !== undefined) return parseClientList(text)
  if (parts.name === 'CLUSTER' && parts.sub === 'NODES' && text !== undefined) return parseClusterNodes(text)
  if (parts.name === 'CLUSTER' && parts.sub === 'SLOTS') return parseClusterSlots(value)
  return undefined
}

/** 截断、取消、未知或失败结果不作结构化解析，交给调用方原样展示或报错。 */
export function parseRedisCommandResult(result: { result?: RedisValue; truncated?: boolean; executionStatus?: string } | undefined, command?: string): RedisStructuredResult | undefined {
  if (!result || result.truncated === true) return undefined
  if (result.executionStatus === 'failed' || result.executionStatus === 'unknown' || result.executionStatus === 'cancelled') return undefined
  return parseRedisStructured(command, result.result)
}