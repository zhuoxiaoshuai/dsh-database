import React from 'react'

/**
 * 在标签里高亮命中的片段：包含匹配、忽略大小写。
 * 未传查询或没有命中时原样返回，不产生额外 DOM。
 */
export function HighlightText({text, query}:{text:string;query?:string}): React.ReactElement {
  const needle = (query || '').trim()
  if (!needle) return <>{text}</>
  const target = needle.toLocaleLowerCase()
  const source = text.toLocaleLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0
  while (cursor < source.length) {
    const index = source.indexOf(target, cursor)
    if (index < 0) break
    if (index > cursor) parts.push(text.slice(cursor, index))
    parts.push(<mark key={index} className="db-tree-hit">{text.slice(index, index + target.length)}</mark>)
    cursor = index + target.length
  }
  if (!parts.length) return <>{text}</>
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}
