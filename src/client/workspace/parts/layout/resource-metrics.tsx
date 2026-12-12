import React from 'react'
/** hint：卡片的悬浮说明。指标值只负责数字，为什么是 -、是 ≥、是不适用，由 hint 解释。 */
export type ResourceMetric={id:string;label:string;value:React.ReactNode;emphasis?:boolean;warning?:boolean;hint?:string}
export function ResourceMetrics({items}:{items:readonly ResourceMetric[]}){
 return <dl className="db-resource-metrics">{items.map(item=><div key={item.id} className={`db-resource-metric${item.emphasis?' is-hero':''}${item.warning?' is-warn':''}`} title={item.hint}><dt className="db-resource-metric-label">{item.label}</dt><dd className="db-resource-metric-value">{item.value}</dd></div>)}</dl>
}
