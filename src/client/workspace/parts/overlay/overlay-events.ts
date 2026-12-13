import {useLayoutEffect,useRef,type RefObject} from 'react'
import {dismissClickInside} from './pointer-scope.ts'
const groups=new WeakMap<Element,Set<()=>void>>()
const owners=new WeakMap<Element,Element>()
export function workbenchBoundary(anchor:Element|null){
  for(let node=anchor;node;node=node.parentElement){const owner=owners.get(node);if(owner)return owner}
  return anchor?.closest('.db-workbench:not(.db-popover-layer):not(.db-grid-menu-layer):not(.db-search-select-menu)')??null
}
/**
 * 拦掉「关闭浮层的那次点击」，不让它落到下层元素上。
 * 关闭发生在 pointerdown，紧随其后的 click 仍会派发到指针下的元素，点浮层外关菜单会顺手按下下方按钮。
 * 在 window 捕获阶段拦掉这次 click；若手势没有产生 click（拖走/取消），定时器负责摘除，避免吃掉下一次点击。
 */
function swallowDismissClick(){
  let timer=0
  const cleanup=()=>{window.removeEventListener('click',swallow,true);window.clearTimeout(timer)}
  const swallow=(event:MouseEvent)=>{event.preventDefault();event.stopPropagation();cleanup()}
  window.addEventListener('click',swallow,true)
  timer=window.setTimeout(cleanup,500)
}
export function useOverlayEvents({open,anchor,surface,close,exclusive=false,includeAnchor=true,swallowDismissClick:swallowClick=false}: {open:boolean;anchor:RefObject<HTMLElement|null>;surface:RefObject<HTMLElement|null>;close(restore?:boolean):void;exclusive?:boolean;includeAnchor?:boolean;swallowDismissClick?:boolean}){
  const latest=useRef(close);latest.current=close
  useLayoutEffect(()=>{
    if(!open)return
    const owner=workbenchBoundary(anchor.current),dismiss=()=>latest.current(false)
    const popup=surface.current
    if(owner&&popup)owners.set(popup,owner)
    if(exclusive&&owner){const siblings=groups.get(owner)??new Set<()=>void>();for(const sibling of siblings)sibling();siblings.add(dismiss);groups.set(owner,siblings)}
    const outside=(event:PointerEvent)=>{
      const target=event.target as Node
      if(surface.current?.contains(target)||(includeAnchor&&anchor.current?.contains(target)))return
      // swallow 只在插件内生效：宿主区域的那次点击必须原样落到宿主元素上。
      const inside=dismissClickInside(owner,target)
      latest.current(false)
      if(swallowClick&&inside)swallowDismissClick()
    }
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&(surface.current?.contains(document.activeElement)||anchor.current?.contains(document.activeElement))){event.preventDefault();event.stopPropagation();latest.current(true)}}
    window.addEventListener('pointerdown',outside);window.addEventListener('keydown',key)
    return()=>{if(popup)owners.delete(popup);if(owner)groups.get(owner)?.delete(dismiss);window.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',key)}
  },[open,exclusive,includeAnchor,swallowClick])
}
