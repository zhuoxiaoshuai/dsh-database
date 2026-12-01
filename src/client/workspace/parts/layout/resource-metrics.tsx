import React from 'react'
export type ResourceMetric={id:string;label:string;value:React.ReactNode;emphasis?:boolean;warning?:boolean}
export function ResourceMetrics({items}:{items:readonly ResourceMetric[]}){
 return <dl className="db-resource-metrics">{items.map(item=><div key={item.id} className={`db-resource-metric${item.emphasis?' is-hero':''}${item.warning?' is-warn':''}`}><dt className="db-resource-metric-label">{item.label}</dt><dd className="db-resource-metric-value">{item.value}</dd></div>)}</dl>
}
