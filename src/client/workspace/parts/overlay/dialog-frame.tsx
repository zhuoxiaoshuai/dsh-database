import React, {useId,useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {X} from 'lucide-react'
import {useDialog,useBackdropDismiss} from './dialog.ts'
import {isRendered} from './pointer-scope.ts'
import {dialogLayer} from './dialog-layer.tsx'
import {useWorkbenchTheme} from '../theme/use-workbench-theme.ts'
import {IconButton} from '../controls/button.tsx'
export function DialogFrame({title,ariaLabel,close,busy=false,children,footer,context,band,lead,badge,titleExtra,icon,iconTone='warn',size='form',className='',closeLabel='关闭',onSubmit,onInvalidCapture}: {
  title:string;ariaLabel?:string;close():void;busy?:boolean;children:React.ReactNode;footer?:React.ReactNode;context?:React.ReactNode;
  /** 标题下、正文滚动区之外的通栏内容（连接表单导入命令带）；切步骤时保持固定高度不随正文滚动 */
  band?:React.ReactNode;
  /** 标题前的返回/导航控件，与标题同一行，不额外占高 */
  lead?:React.ReactNode;
  /** 可选 32×32 图标槽，仅确认 / 危险 / 警告类弹窗使用 */
  icon?:React.ReactNode;iconTone?:'warn'|'danger';
  /** 标题后的类型徽章，与标题同一行，不额外占高 */
  badge?:React.ReactNode;
  /** 徽章旁的标题级操作（如连接说明 `?`），不占独立行 */
  titleExtra?:React.ReactNode;
  size?:'confirm'|'form'|'wide'|'xwide';className?:string;closeLabel?:string;onSubmit?:React.FormEventHandler<HTMLFormElement>;onInvalidCapture?:React.FormEventHandler<HTMLFormElement>;
}) {
  const ref=useRef<HTMLElement>(null),id=useId()
  // 弹框要跳出侧栏/工作台的尺寸约束：原位只留隐藏锚点（取所属工作台主题），正文 portal 到视口级层。
  // 层容器必须在首帧就定下来：换 portal 容器会让 React 重建子树，弹框的焦点/键盘归属会跟着丢。
  const [host]=useState(()=>typeof document==='undefined'?null:dialogLayer())
  const anchor=useRef<HTMLSpanElement>(null)
  const [owner,setOwner]=useState<HTMLElement|null>(null)
  /**
   * 遮罩与弹框阶段盒都取所属工作台矩形：
   * 弹框宽度相对 stage 计算（owner 宽 - 24），不会压到宿主左侧会话，也不会把点击/焦点抢出插件那一栏。
   */
  const [scope,setScope]=useState<{left:number;top:number;width:number;height:number}|null>(null)
  /** 所属工作台不显示（宿主收起侧栏/切走页签）时不渲染：否则遮罩会留在一个看不见的页签上挡住宿主。 */
  const [shown,setShown]=useState(false)
  useLayoutEffect(()=>{
    const node=anchor.current?.closest<HTMLElement>('.db-workbench')??null
    setOwner(node)
    // 没有工作台归属（独立渲染）时按整页处理，行为与改动前一致。
    if(!node){setShown(true);return}
    const measure=()=>{
      if(!isRendered(node)){setShown(false);return}
      const box=node.getBoundingClientRect()
      if(!box.width||!box.height){setShown(false);return}
      const next={left:Math.round(box.left),top:Math.round(box.top),width:Math.round(box.width),height:Math.round(box.height)}
      setShown(true)
      setScope(current=>current&&current.left===next.left&&current.top===next.top&&current.width===next.width&&current.height===next.height?current:next)
    }
    measure()
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure)
    observer?.observe(node)
    window.addEventListener('resize',measure)
    window.addEventListener('scroll',measure,true)
    return()=>{observer?.disconnect();window.removeEventListener('resize',measure);window.removeEventListener('scroll',measure,true)}
  },[])
  const theme=useWorkbenchTheme(owner)
  const dismiss=()=>{if(!busy)close()}
  useDialog(ref,dismiss,shown,undefined,owner);const backdrop=useBackdropDismiss(dismiss)
  const heading=<header className="db-dialog-heading">{lead}{icon&&<span className={`db-dialog-icon${iconTone==='danger'?' is-danger':''}`} aria-hidden="true">{icon}</span>}<div><h2 title={title}>{title}{badge&&<span className="db-dialog-badge" title={typeof badge==='string'?badge:undefined}>{badge}</span>}{titleExtra&&<span className="db-dialog-title-extra">{titleExtra}</span>}</h2>{context&&<div className="db-dialog-context" title={typeof context==='string'?context:undefined}>{context}</div>}</div><IconButton label={closeLabel} disabled={busy} onClick={dismiss}><X size={16}/></IconButton></header>
  const body=<>{heading}{band&&<div className="db-dialog-band">{band}</div>}<div className="db-dialog-body">{children}</div>{footer&&<footer className="db-dialog-footer">{footer}</footer>}</>
  const attributes={className:`db-dialog db-dialog-${size} ${className}`,role:'dialog','aria-modal':true as const,'aria-label':ariaLabel??title,'data-db-dialog-id':id,tabIndex:-1}
  const content=onSubmit?<form {...attributes} ref={ref as React.RefObject<HTMLFormElement>} onSubmit={onSubmit} onInvalidCapture={onInvalidCapture}>{body}</form>:<div {...attributes} ref={ref as React.RefObject<HTMLDivElement>}>{body}</div>
  // 主题 token 只声明在 .db-workbench 上，portal 到 body 后必须用内联变量带过去。
  const overlay=<div className="db-overlay db-modal" style={theme.style} {...theme.attributes}>
    <div className="db-modal-backdrop" style={scope??undefined} {...backdrop}/>
    <div className="db-modal-stage" style={scope??undefined}>{content}</div>
  </div>
  return <><span ref={anchor} hidden aria-hidden="true"/>{shown&&host?createPortal(overlay,host):null}</>
}
