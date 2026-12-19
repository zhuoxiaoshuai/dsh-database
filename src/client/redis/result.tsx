import React from 'react'
import type { RedisValue } from '../../shared/redis-result.ts'
import { RedisValueView } from './value.tsx'
import { parseRedisCommandResult, type RedisStructuredResult } from './result-model.ts'

function infoHitRate(data: Extract<RedisStructuredResult, { kind: 'info' }>): string | undefined {
  const map = new Map(data.sections.flatMap(section => section.entries.map(entry => [entry.key, entry.value] as const)))
  const hits = Number(map.get('keyspace_hits'))
  const misses = Number(map.get('keyspace_misses'))
  if (!Number.isFinite(hits) || !Number.isFinite(misses) || hits + misses <= 0) return undefined
  return `${((hits / (hits + misses)) * 100).toFixed(1)}%`
}

function RedisStructuredView({ data }: { data: RedisStructuredResult }): React.ReactElement {
  if (data.kind === 'info') {
    const hitRate = infoHitRate(data)
    return <div className="db-redis-structured db-redis-info-view">
      {hitRate && <p className="db-muted">命中率 {hitRate}（按本次 INFO 返回的 keyspace_hits / keyspace_misses 计算）</p>}
      {data.sections.map(section => <section key={section.title} className="db-redis-info-section">
        <h4>{section.title}</h4>
        <dl>{section.entries.map(entry => <div key={entry.key}><dt>{entry.key}</dt><dd>{entry.value}</dd></div>)}</dl>
      </section>)}
    </div>
  }
  return <div className="db-redis-structured db-redis-table-scroll">
    <table className="db-redis-structured-table">
      <thead><tr>{data.columns.map(column => <th key={column.key}>{column.label}</th>)}</tr></thead>
      <tbody>{data.rows.map((row, index) => <tr key={index}>{data.columns.map(column => <td key={column.key}>{row[column.key] ?? ''}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

export function RedisResultView({ result, command }: { result?: { result?: RedisValue; truncated?: boolean; elapsedMs?: number; executionStatus?: string }; command?: string; onUse?: (text: string) => void }): React.ReactElement {
  if (!result) return <p className="db-muted db-query-result-empty">执行命令后在此显示结果。</p>
  if (result.executionStatus === 'unknown') return <p role="alert" className="db-error">命令结果未知，请核验；不会自动重试。</p>
  if (result.executionStatus === 'cancelled') return <p role="status" className="db-muted">命令已取消，未派发。</p>
  if (result.executionStatus === 'failed' && !result.result) return <p role="alert" className="db-error">命令执行失败，请查看执行记录。</p>
  const structured = parseRedisCommandResult(result, command)
  return <div className="db-redis-reply-body" role="status">
    {structured ? <RedisStructuredView data={structured} /> : <RedisValueView data={result.result} />}
    {result.truncated === true && <p className="db-muted">结果超过显示上限，已截断。</p>}
    {result.elapsedMs !== undefined && <p className="db-muted">{String(result.elapsedMs)} ms</p>}
  </div>
}