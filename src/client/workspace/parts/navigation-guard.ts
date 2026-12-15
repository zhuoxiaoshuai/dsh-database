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
  for (const [id,guard] of guards.entries()) {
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
