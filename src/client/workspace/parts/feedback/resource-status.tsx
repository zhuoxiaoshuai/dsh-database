import React from 'react'
export type ResourceTone='idle'|'ok'|'warn'|'error'|'info'
/** The source chooses the meaning; the shared component owns its visual weight. */
export function ResourceStatus({tone='idle',title,children}:{tone?:ResourceTone;title?:string;children:React.ReactNode}) {
 return <span className={`db-resource-badge is-${tone}`} title={title}>{children}</span>
}
