import React,{useLayoutEffect,useRef,useState} from 'react'
import {Ellipsis,LoaderCircle} from 'lucide-react'
import {Button} from './button.tsx'
import {FitLabel} from './fit-label.tsx'
import {MenuSurface} from '../overlay/menu.tsx'
import type {MenuAnchor} from '../overlay/floating-surface.tsx'
export type ResourceAction={id:string;label:string;title?:string;icon?:React.ReactNode;style?:React.CSSProperties;onClick():void;visible?:boolean;disabled?:boolean;disabledReason?:string;busy?:boolean;priority?:'primary'|'overflow';emphasis?:'primary';danger?:boolean;fit?:boolean}
export function ResourceActions({items,label='更多操作'}:{items:readonly ResourceAction[];label?:string}){
 const [anchor,setAnchor]=useState<MenuAnchor>()
 const root=useRef<HTMLDivElement>(null)
 const [width,setWidth]=useState(0)
 useLayoutEffect(()=>{
  const parent=root.current?.parentElement
  if(!parent)return
  const measure=()=>setWidth(parent.clientWidth)
  measure()
  const observer=new ResizeObserver(measure)
  observer.observe(parent)
  return ()=>observer.disconnect()
 },[])
 const visible=items.filter(item=>item.visible!==false)
 const primary=visible.find(item=>item.priority==='primary'&&!item.danger)?.id
 const candidates=visible.filter(item=>item.priority!=='overflow'&&!item.danger)
 // Measure the containing toolbar area, never individual buttons: opening the menu
 // must not change the breakpoint and repeatedly move focused controls.
 const limit=width>0&&width<400?1:width>0&&width<640?2:3
 const direct=candidates.filter(item=>item.id===primary).concat(candidates.filter(item=>item.id!==primary)).slice(0,limit)
 const overflow=visible.filter(item=>!direct.includes(item))
 const render=(item:ResourceAction,menu=false)=>{const emphasized=item.emphasis==='primary'||(!menu&&item.id===primary);return <Button key={item.id} role={menu?'menuitem':undefined} className={menu&&item.emphasis==='primary'?'db-menu-primary':''} variant={item.danger?'danger':!menu&&emphasized?'primary':'text'} disabled={item.disabled||!!item.disabledReason} busy={item.busy} style={item.style} title={menu?item.title||item.disabledReason:item.title||item.disabledReason||item.label} aria-description={item.disabledReason} onClick={()=>{setAnchor(undefined);item.onClick()}}>{item.busy?<LoaderCircle size={14} className="db-spin"/>:item.icon}{item.fit?<FitLabel text={item.label}/>:item.label}</Button>}
 // 溢出入口只保留 aria-label：可见气泡只会复述「更多…操作」，悬停时还会盖住下方元信息行。
 return <div ref={root} className="db-resource-actions">{direct.map(item=>render(item))}{overflow.length>0&&<button type="button" className="db-icon-button" aria-label={label} aria-haspopup="menu" aria-expanded={!!anchor} onClick={event=>setAnchor({element:event.currentTarget})}><Ellipsis size={16}/></button>}{anchor&&<MenuSurface anchor={anchor} close={()=>setAnchor(undefined)} label={label}>{overflow.map(item=>render(item,true))}</MenuSurface>}</div>
}
