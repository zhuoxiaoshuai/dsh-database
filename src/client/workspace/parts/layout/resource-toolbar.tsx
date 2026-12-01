import React from 'react'
import {ResourceActions,type ResourceAction} from '../controls/resource-actions.tsx'

/** Shared toolbar geometry; controls are source-specific, actions follow one policy. */
export function ResourceToolbar({children,actions,actionsLabel='操作',tools,label='操作'}:{children?:React.ReactNode;actions?:readonly ResourceAction[];actionsLabel?:string;tools?:React.ReactNode;label?:string}) {
 return <div className="db-resource-toolbar" role="group" aria-label={label}>
  {children&&<div className="db-resource-toolbar-controls">{children}</div>}
  {tools&&<div className="db-resource-toolbar-tools">{tools}</div>}
  {actions&&<ResourceActions items={actions} label={actionsLabel}/>}
 </div>
}
