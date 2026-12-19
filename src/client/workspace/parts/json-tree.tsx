import React from 'react'
import { JSON_CHILD_LIMIT, JSON_NODE_LIMIT } from './json-structure.ts'

const HINT = { margin: 0, padding: '2px 0 2px 12px', color: 'var(--db-muted)', fontSize: 12 } as const

/** 结构化预览：原生 details/summary 折叠，不用额外状态，展开层级不随重渲染丢失。 */
export function JsonStructure({ value }: { value: unknown }): React.ReactElement {
  const budget = { left: JSON_NODE_LIMIT }
  return <div className="db-cell-detail db-json-structure" role="tree" aria-label="结构化内容">
    <JsonBranch value={value} depth={0} budget={budget} />
    {budget.left <= 0 && <p style={HINT}>内容较大，仅显示前 {JSON_NODE_LIMIT} 个节点。</p>}
  </div>
}

function JsonBranch({ name, value, depth, budget }: { name?: string; value: unknown; depth: number; budget: { left: number } }): React.ReactElement | null {
  if (budget.left-- <= 0) return null
  const entries = value && typeof value === 'object' ? Object.entries(value as Record<string, unknown>) : undefined
  if (!entries) return <JsonLeaf name={name} value={value} />
  const array = Array.isArray(value)
  const shown = entries.slice(0, JSON_CHILD_LIMIT)
  return <details open={depth < 2} style={{ paddingLeft: depth ? 12 : 0 }}>
    <summary style={{ cursor: 'pointer' }}>
      {name !== undefined && <span style={{ color: 'var(--db-accent)' }}>{name || '""'}</span>}
      {name !== undefined && ': '}
      <span style={{ color: 'var(--db-muted)' }}>{array ? `[${entries.length}]` : `{${entries.length}}`}</span>
    </summary>
    {shown.map(([key, child]) => <JsonBranch key={key} name={key} value={child} depth={depth + 1} budget={budget} />)}
    {entries.length > shown.length && <p style={HINT}>还有 {entries.length - shown.length} 项未显示。</p>}
  </details>
}

function JsonLeaf({ name, value }: { name?: string; value: unknown }): React.ReactElement {
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value)
  return <div style={{ paddingLeft: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {name !== undefined && <><span style={{ color: 'var(--db-accent)' }}>{name || '""'}</span>: </>}
    <span style={{ color: typeof value === 'string' ? 'var(--db-text)' : 'var(--db-muted)' }}>{text}</span>
  </div>
}
