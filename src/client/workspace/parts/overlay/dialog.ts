import { useEffect, useRef, type MouseEvent, type RefObject } from 'react'
import { isRendered } from './pointer-scope.ts'

/** Close only when press and release both hit the dimmed backdrop, not a text-select drag that ends outside the dialog. */
export function shouldDismissBackdrop(pointerDownOnBackdrop: boolean, target: EventTarget | null, backdrop: EventTarget | null): boolean {
  return pointerDownOnBackdrop && !!backdrop && target === backdrop
}

export function useBackdropDismiss(close: () => void) {
  const started = useRef(false)
  const latestClose = useRef(close)
  latestClose.current = close
  return {
    onMouseDown(event: MouseEvent<HTMLElement>) {
      started.current = event.target === event.currentTarget
    },
    onClick(event: MouseEvent<HTMLElement>) {
      const hit = shouldDismissBackdrop(started.current, event.target, event.currentTarget)
      started.current = false
      if (hit) latestClose.current()
    },
  }
}

/**
 * 全局模态栈：抽屉、对话框、portal 出去的弹框共用一份。
 * 弹框会挂到 body 下的 `.db-dialog-layer`，若按最近的 `.db-workbench` 分栈，
 * 对话框与打开它的抽屉会落在两个互不相识的栈里，Esc 会一次关掉两层。
 * 栈按打开顺序排列，Esc/Tab 只由栈顶（最上层）接管。
 *
 * 作用域只到所属工作台：焦点落到宿主区域时让位，Esc 只在焦点仍在工作台内时接管，
 * 插件是宿主里的一栏，不拥有整个页面的键盘。
 */
const stack: HTMLElement[] = []
/** Modal keyboard ownership is shared document-wide; only the topmost layer handles Escape/Tab. */
export function useDialog(ref: RefObject<HTMLElement | null>, close: () => void, active = true, returnFocus?: RefObject<HTMLElement | null>, ownerOverride?: HTMLElement | null) {
  const latestClose = useRef(close); latestClose.current = close
  useEffect(() => {
    const node=ref.current
    if(!node||!active)return
    stack.push(node)
    const previous=document.activeElement as HTMLElement|null
    // portal 出来的弹框在 DOM 上不位于真实工作台内部，必须由调用方显式传 owner；其余入口按最近的面板回退。
    const owner=ownerOverride !== undefined ? ownerOverride : node.closest<HTMLElement>('.db-workbench:not(.db-dialog-layer):not(.db-popover-layer):not(.db-grid-menu-layer):not(.db-search-select-menu)')
    const owned=()=>[node,...Array.from(document.querySelectorAll<HTMLElement>('[data-db-parent-dialog]')).filter(el=>el.dataset.dbParentDialog===node.dataset.dbDialogId)]
    const controls=()=>owned().flatMap(el=>Array.from(el.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]'))).filter(el=>el.getClientRects().length&&!el.closest('[aria-hidden="true"],[inert]'))
    const initial=()=>node.querySelector<HTMLElement>('[data-autofocus]')??controls()[0]??node
    ;(initial()).focus({preventScroll:true})
    const holdsFocus=()=>owned().some(el=>el.contains(document.activeElement))
    const keyboard=(event:KeyboardEvent)=>{
      if(stack.filter(item=>isRendered(item)).at(-1)!==node)return
      // 焦点在宿主里时不接管：Esc/Tab 属于用户正在操作的那一栏。
      if(!holdsFocus()&&!(owner&&owner.contains(document.activeElement)))return
      if(event.key==='Escape'){
        if(owned().slice(1).some(el=>el.contains(document.activeElement)))return
        event.preventDefault();event.stopPropagation();latestClose.current()
      }
      if(event.key!=='Tab')return
      const items=controls(),first=items[0],last=items.at(-1)
      if(!first){event.preventDefault();node.focus();return}
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===node)){event.preventDefault();last?.focus({preventScroll:true})}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus({preventScroll:true})}
    }
    const focus=(event:FocusEvent)=>{
      if(stack.filter(item=>isRendered(item)).at(-1)!==node)return
      const target=event.target as Node
      if(owned().some(el=>el.contains(target)))return
      // 焦点移到工作台之外（宿主自己的控件）时放行，不再抢回弹框。
      if(owner&&!owner.contains(target))return
      ;(initial()).focus({preventScroll:true})
    }
    document.addEventListener('keydown',keyboard);document.addEventListener('focusin',focus)
    return()=>{
      document.removeEventListener('keydown',keyboard);document.removeEventListener('focusin',focus)
      const index=stack.indexOf(node);if(index>=0)stack.splice(index,1)
      const destination=returnFocus?.current??previous
      if(destination?.isConnected&&destination!==document.body)destination.focus({preventScroll:true})
      else{
        // 打开者已随菜单/弹层卸载时，把焦点交还给仍在栈顶的下层弹框，避免焦点掉到 body 使 Esc 失权。
        const top=stack.filter(item=>isRendered(item)).at(-1)
        if(top){const next=top.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]')??top;next.focus({preventScroll:true})}
      }
    }
  },[ref,active,ownerOverride])
}
