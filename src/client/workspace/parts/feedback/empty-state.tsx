import React from 'react'
export function EmptyState({children,action,loading=false,title,icon,align='start'}:{children:React.ReactNode;action?:React.ReactNode;loading?:boolean;title?:React.ReactNode;icon?:React.ReactNode;align?:'start'|'center'}){
  return <div className={`db-empty-state${align==='center'?' is-centered':''}`} role={loading?'status':undefined} aria-busy={loading||undefined}>{icon&&<span className="db-empty-state-icon" aria-hidden="true">{icon}</span>}{title&&<strong>{title}</strong>}<span>{children}</span>{action}</div>
}
