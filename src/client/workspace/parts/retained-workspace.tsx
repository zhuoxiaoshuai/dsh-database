import React, {createContext, useContext, useEffect, useId, useMemo, useReducer, useRef} from 'react'

const RESULT_BYTES = 32 * 1024 * 1024
type Usage = {bytes:number; pending:boolean; dirty:boolean}
type Pane = {node?:React.ReactNode; connectionId:string; touched:number; usage:Map<string,Usage>; memory:Map<string,unknown>; changed():void}
const PaneContext = createContext<{pane:Pane; visible:boolean}|undefined>(undefined)
export function useWorkspaceVisible():boolean {return useContext(PaneContext)?.visible ?? true}
export function useForgetWorkspaceMemory() {
  const memory = useContext(PaneContext)?.pane.memory
  return (key: string) => memory?.delete(key)
}
export function useWorkspaceMemory<T>(key:string):{value:T|undefined;save(value:T):void} {
  const context=useContext(PaneContext)
  return {value:context?.pane.memory.get(key) as T|undefined,save:value=>context?.pane.memory.set(key,value)}
}
/** Report display payload only. Drafts and running work pin their owning pane independently. */
export function useWorkspaceUsage(value:unknown,pending=false,dirty=false):void {
  const context=useContext(PaneContext),id=useId()
  const bytes=useMemo(()=>{try{return new TextEncoder().encode(JSON.stringify(value)).byteLength}catch{return 0}},[value])
  useEffect(()=>{
    if(!context)return
    const pane=context.pane,previous=pane.usage.get(id)
    if(!previous||previous.bytes!==bytes||previous.pending!==pending||previous.dirty!==dirty){pane.usage.set(id,{bytes,pending,dirty});pane.changed()}
  },[context?.pane,id,bytes,pending,dirty])
  useEffect(()=>()=>{context?.pane.usage.delete(id)},[context?.pane,id])
}

/** Existing workspaces keep ownership while their view is hidden; only idle results are evictable. */
export function RetainedWorkspaces({scope,connectionId,knownIds,mounted,children,render}:{scope:string;connectionId:string;knownIds:readonly string[];mounted?:readonly string[];children:React.ReactNode;render?(scope:string,node:React.ReactNode):React.ReactNode}) {
  const records=useRef(new Map<string,Pane>()),alive=useRef(true),[,update]=useReducer(value=>value+1,0)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  let current=records.current.get(scope)
  if(!current){current={connectionId,touched:Date.now(),usage:new Map(),memory:new Map(),changed:()=>{queueMicrotask(()=>{if(alive.current)update()})}};records.current.set(scope,current)}
  current.node=children;current.touched=Date.now()
  // 常驻挂载：这些 key 即使不是当前 scope 也建面板，用来消费隐藏连接上的树动作；
  // 它们不参与可见性（visible 只认 scope），也不被下面的预算淘汰。
  const mountedKeys=mounted?new Set(mounted):undefined
  if(mountedKeys)for(const key of mountedKeys){
    if(key===scope)continue
    let pane=records.current.get(key)
    if(!pane){pane={connectionId:key,touched:Date.now(),usage:new Map(),memory:new Map(),changed:()=>{queueMicrotask(()=>{if(alive.current)update()})}};records.current.set(key,pane)}
    if(pane.node===undefined)pane.node=children
  }
  for(const [key,pane]of records.current)if(key!==scope&&!knownIds.includes(pane.connectionId))records.current.delete(key)
  const panes=[...records.current]
  let bytes=panes.reduce((total,[,pane])=>total+[...pane.usage.values()].reduce((sum,item)=>sum+item.bytes,0),0)
  let mountedCount=panes.filter(([,pane])=>pane.node!==undefined).length
  for(const [key,pane]of panes.sort((a,b)=>a[1].touched-b[1].touched)){
    if(bytes<=RESULT_BYTES&&mountedCount<=20)break
    if(key===scope||mountedKeys?.has(key)||pane.node===undefined||[...pane.usage.values()].some(item=>item.pending||item.dirty))continue
    bytes-=[...pane.usage.values()].reduce((sum,item)=>sum+item.bytes,0);mountedCount--
    pane.node=undefined;pane.usage.clear()
  }
  return <>{[...records.current].filter(([,pane])=>pane.node!==undefined).map(([key,pane])=><RetainedPane key={key} pane={pane} visible={key===scope} node={render?render(key,pane.node):pane.node}/>)}</>
}
/** 单个连接 pane 的渲染错误边界：一个隐藏页签抛错不能带走整个工作台和其它连接。 */
class PaneErrorBoundaryImpl {
  static getDerivedStateFromError(error:Error){return {error}}
  state:{error?:Error}={}
  props:{children:React.ReactNode;resetKey?:string}
  constructor(props:{children:React.ReactNode;resetKey?:string}){this.props=props}
  setState(next:{error?:Error}){
    const updater=(this as unknown as {updater?:{enqueueSetState?(instance:unknown,state:unknown):void}}).updater
    if(updater?.enqueueSetState)updater.enqueueSetState(this,next)
    else this.state={...this.state,...next}
  }
  componentDidUpdate(previous:{resetKey?:string}){
    if(previous.resetKey!==this.props.resetKey&&this.state.error)this.setState({error:undefined})
  }
  render(){
    if(!this.state.error)return this.props.children
    return <div className="db-info-note" role="alert" style={{display:'flex',flexDirection:'column',alignItems:'flex-start',gap:8,padding:16}}>
      <div>此页签渲染出错：{this.state.error.message}</div>
      <button type="button" className="db-text-button" onClick={()=>this.setState({error:undefined})}>重新加载此页签</button>
    </div>
  }
}
// React 用 prototype.isReactComponent 识别类组件；不继承 React.Component 以兼容测试里的最小 React 替身。
;(PaneErrorBoundaryImpl.prototype as unknown as {isReactComponent?:object}).isReactComponent={}
export const PaneErrorBoundary=PaneErrorBoundaryImpl as unknown as React.ComponentClass<{children:React.ReactNode;resetKey?:string},{error?:Error}>
function RetainedPane({pane,visible,node}:{pane:Pane;visible:boolean;node:React.ReactNode}){
  const context=useMemo(()=>({pane,visible}),[pane,visible])
  return <PaneContext.Provider value={context}><div hidden={!visible} className="db-retained-workspace" style={{height:'100%',width:'100%',minHeight:0,minWidth:0,flex:1,display:visible?'flex':'none',flexDirection:'column',overflow:'hidden'}}><PaneErrorBoundary resetKey={`${pane.connectionId}:${visible?'visible':'hidden'}`}>{node}</PaneErrorBoundary></div></PaneContext.Provider>
}
