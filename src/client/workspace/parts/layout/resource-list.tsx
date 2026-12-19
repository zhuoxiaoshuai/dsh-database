import {ResourceActions,type ResourceAction} from '../controls/resource-actions.tsx'
import React from 'react'
import {ResourceError} from '../feedback/resource-error.tsx'
import {EmptyState} from '../feedback/empty-state.tsx'
export {ResourceError} from '../feedback/resource-error.tsx'
export function ResourceHeading({title, summary, summaryTitle, actionItems, actionLabel, icon, level='object', trailing, leading}: {title: React.ReactNode; summary?: React.ReactNode; summaryTitle?: string; actionLabel?:string; actionItems?:readonly ResourceAction[];level?:'object'|'section';icon?:React.ReactNode;trailing?:React.ReactNode;leading?:React.ReactNode}) {
  const Title=level==='section'?'h4':'h3'
  const fullTitle = typeof title === 'string' ? title : undefined
  const fullSummary = typeof summary === 'string' ? summary : undefined
  // 摘要被容器查询隐藏时自身 title 不可达，改用标题行与标题上的 title 兜底
  const titleHover = summaryTitle ? (fullTitle ? `${fullTitle}\n${summaryTitle}` : summaryTitle) : fullTitle
  return <header className={`db-resource-heading${level==='section'?' is-section':''}${icon?' has-icon':''}`} title={summaryTitle}>{leading}{icon&&<span className="db-resource-heading-icon" aria-hidden="true">{icon}</span>}<div className="db-resource-title"><Title title={titleHover} tabIndex={summaryTitle ? 0 : undefined}>{title}</Title>{summary && <span className="db-resource-summary" title={fullSummary}>{summary}</span>}</div>{trailing}{actionItems ? <ResourceActions items={actionItems} label={actionLabel}/> : null}</header>
}
export function ResourceMetadata({items,orientation='inline'}: {orientation?:'inline'|'stacked';items: {label: string; value: React.ReactNode}[]}) {
  return <dl className={`db-resource-metadata${orientation==='stacked'?' is-stacked':''}`}>{items.map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
}
/** Shared list state and chrome; sources own search inputs, rows and paging protocols. */
export function ResourceList({title, actionItems, filters, loading, error, empty, paging, children, className='db-resource-list', header, bodyClassName, bodyRef, pagingClassName='db-resource-pagination', style, extra, emptyContent='没有数据。', loadingContent='正在加载…'}: {
  title: string; actionItems?:readonly ResourceAction[]; filters?:React.ReactNode; loading?: boolean; error?: string; empty?: boolean; paging?: React.ReactNode; children: React.ReactNode;
  className?:string;header?:React.ReactNode;bodyClassName?:string;bodyRef?:React.Ref<HTMLDivElement>;pagingClassName?:string;style?:React.CSSProperties;extra?:React.ReactNode;emptyContent?:React.ReactNode;loadingContent?:React.ReactNode
}) {
  const body=<>{error && <ResourceError message={error}/>} {loading && loadingContent && <EmptyState loading>{loadingContent}</EmptyState>}{!loading && !error && empty && <EmptyState>{emptyContent}</EmptyState>}{children}</>
  return <section className={className} aria-label={title} style={style}>
    {header || <><ResourceHeading title={title} actionItems={actionItems}/>{filters}</>}
    {bodyClassName?<div className={bodyClassName} ref={bodyRef} aria-busy={loading || undefined}>{body}</div>:body}
    {paging && <footer className={pagingClassName}>{paging}</footer>}{extra}
  </section>
}
