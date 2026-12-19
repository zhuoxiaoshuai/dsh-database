import {useRef} from 'react'
import {Search,X} from 'lucide-react'
import {IconButton} from './button.tsx'
/** Input, clear action and Enter semantics are shared; retrieval stays with the owner. */
export function SearchField({label,value,onChange,onSubmit,placeholder='搜索',resetValue='',clearLabel='清空搜索',title}:{label:string;value:string;onChange(value:string):void;onSubmit?():void;placeholder?:string;resetValue?:string;clearLabel?:string;title?:string}) {
 const input = useRef<HTMLInputElement>(null)
 return <div className="db-catalog-search"><Search size={15}/><input ref={input} title={title} aria-label={label} placeholder={placeholder} value={value} onChange={event=>onChange(event.target.value)} onKeyDown={event=>{
   if(event.key==='Enter'){onSubmit?.();return}
   // Esc 只在左树实例（.db-object-sidebar）接管：清空并交还焦点给树，其它页面的 Esc 语义不动。
   if(event.key!=='Escape'||!value||value===resetValue)return
   const host=event.currentTarget.closest<HTMLElement>('.db-object-sidebar')
   if(!host)return
   event.preventDefault()
   event.stopPropagation()
   onChange(resetValue)
   host.focus()
 }}/>{value&&value!==resetValue&&<IconButton label={clearLabel} onClick={()=>{onChange(resetValue);input.current?.focus()}}><X size={12}/></IconButton>}</div>
}
