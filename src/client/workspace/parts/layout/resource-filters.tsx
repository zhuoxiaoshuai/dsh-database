import React from 'react'

/** A filter and its label always wrap as one unit. Sources retain input semantics. */
export function ResourceFilter({label,children}:{label:string;children:React.ReactNode}) {
 return <label className="db-resource-filter"><span>{label}</span>{children}</label>
}
export function ResourceFilters({children,onSubmit,label='筛选'}:{children:React.ReactNode;onSubmit?:React.FormEventHandler<HTMLFormElement>;label?:string}) {
 return onSubmit?<form className="db-resource-filters" aria-label={label} onSubmit={onSubmit}>{children}</form>:<div className="db-resource-filters" role="group" aria-label={label}>{children}</div>
}
