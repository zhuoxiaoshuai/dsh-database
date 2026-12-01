import React from 'react'
export type ResourceTone='idle'|'ok'|'warn'|'error'|'info'
/** The source chooses the meaning; the shared component owns its visual weight. */
export function ResourceStatus({tone='idle',children}:{tone?:ResourceTone;children:React.ReactNode}) {
 return <span className={`db-resource-badge is-${tone}`}>{children}</span>
}
