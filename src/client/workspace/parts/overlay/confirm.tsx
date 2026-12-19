import {createPortal} from 'react-dom'
import React,{createContext,useContext,useCallback,useEffect,useRef,useState} from 'react'
import {AlertTriangle} from 'lucide-react'
import {DialogFrame} from './dialog-frame.tsx'
import {Button} from '../controls/button.tsx'
const ConfirmationContext=createContext<HTMLElement|null>(null)
export function ConfirmationHost({children}:{children:React.ReactNode}) {
  const [host,setHost]=useState<HTMLDivElement|null>(null)
  return <ConfirmationContext.Provider value={host}>{children}<div ref={setHost}/></ConfirmationContext.Provider>
}
export type ConfirmOptions={title:string;body:React.ReactNode;confirmLabel?:string;danger?:boolean}
/** Confirmation belongs to the component lifecycle. A pending request cannot be submitted twice. */
export function useWorkbenchConfirm(){
  const host=useContext(ConfirmationContext)
  const [options,setOptions]=useState<ConfirmOptions>()
  const pending=useRef<{promise:Promise<boolean>;resolve(value:boolean):void}>()
  const finish=useCallback((value:boolean)=>{const request=pending.current;pending.current=undefined;setOptions(undefined);request?.resolve(value)},[])
  useEffect(()=>()=>{pending.current?.resolve(false);pending.current=undefined},[])
  const confirm=useCallback((next:ConfirmOptions)=>{
    if(pending.current)return Promise.resolve(false)
    let resolve!:(value:boolean)=>void
    const promise=new Promise<boolean>(done=>{resolve=done})
    pending.current={promise,resolve};setOptions(next);return promise
  },[])
  const confirmation=options?<DialogFrame title={options.title} size="confirm" icon={<AlertTriangle/>} iconTone={options.danger?'danger':'warn'} close={()=>finish(false)} footer={<><Button onClick={()=>finish(false)}>取消</Button><Button variant={options.danger?'danger':'primary'} onClick={()=>finish(true)}>{options.confirmLabel??'确认'}</Button></>}>{options.body}</DialogFrame>:null
  return {confirm,confirmation:host&&confirmation?createPortal(confirmation,host):confirmation,cancel:()=>finish(false)}
}
