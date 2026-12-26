import {useEffect} from 'react'
export type NavigationScope = {connectionId:string;pageId?:string}
export type NavigationReason = 'switch-connection'|'close-page'|'delete-connection'|'close-workspace'
type Guard = () => boolean | Promise<boolean>
const guards = new Map<string, {guard:Guard;connectionId?:string}>()
export function registerNavigationGuard(id: string, guard: Guard, connectionId?:string) {
  guards.set(id,{guard,connectionId})
  return () => {if (guards.get(id)?.guard === guard) guards.delete(id)}
}
export async function allowNavigation(target?: NavigationScope, reason:NavigationReason=target?'delete-connection':'close-workspace'): Promise<boolean> {
  if(reason==='switch-connection')return true
  // 快照当前登记：等待某个 guard（例如确认弹窗）期间组件重渲染可能替换 guard，
  // 不能把替换后重新登记的同页 guard 再执行一遍，否则第二次调用会被当成重复请求直接拒绝。
  const entries = [...guards.entries()]
  for (const [id,guard] of entries) {
    if(target && target.connectionId!==guard.connectionId)continue
    if(reason==='close-page' && target?.pageId!==id)continue
    if (!await guard.guard()) return false
  }
  return true
}
export function useNavigationGuard(id: string, dirty: boolean, confirm: Guard, connectionId?:string) {
  useEffect(() => dirty ? registerNavigationGuard(id,confirm,connectionId) : undefined,[id,dirty,confirm,connectionId])
  useEffect(() => {
    if (!dirty) return
    const unload = (e: BeforeUnloadEvent) => {e.preventDefault(); e.returnValue = ''}
    window.addEventListener('beforeunload',unload); return () => window.removeEventListener('beforeunload',unload)
  },[dirty])
}
