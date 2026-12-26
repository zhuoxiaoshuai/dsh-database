import {useOverlayEvents,workbenchBoundary} from './overlay-events.ts'
export {workbenchBoundary} from './overlay-events.ts'
import {isRendered} from './pointer-scope.ts'
import {useLayoutEffect, useRef, useState, type RefObject} from 'react'
import {useWorkbenchTheme} from '../theme/use-workbench-theme.ts'

export type MenuAnchor = {element: HTMLElement | null; x?: number; y?: number}
export function useFloatingSurface({open, anchor, surface, close, width = 260, point, focus = false, exclusive = false, fit = false, align = 'end', swallowDismissClick = false, includeAnchor = true, gap = 4, placement = 'auto', offsetX = 0}: {
  open: boolean; anchor: RefObject<HTMLElement | null>; surface: RefObject<HTMLElement | null>; close(restore?: boolean): void;
  width?: number; point?: {x:number;y:number}; focus?: boolean; exclusive?: boolean; fit?: boolean; align?: 'start' | 'end';
  /** 点浮层外关闭时，是否拦掉这次 click 不传给下层元素（选择器浮层需要，普通菜单保持原行为）。 */
  swallowDismissClick?: boolean;
  /** 锚点自身是否算「浮层内」。右键菜单的锚点是正文容器，点在正文里必须关闭，故传 false。 */
  includeAnchor?: boolean;
  /** 浮层与锚点/行之间的间距；默认 4，保持既有菜单/选择器行为。 */
  gap?: number;
  /** 显式指定展开方向；默认 auto 沿用「下方优先、不足上翻」。 */
  placement?: 'auto' | 'top' | 'bottom';
  /** 在 align 计算结果上追加的水平微调（px）。 */
  offsetX?: number;
}) {
  const latest = useRef(close); latest.current = close
  useOverlayEvents({open,anchor,surface,close,exclusive,swallowDismissClick,includeAnchor})
  const theme = useWorkbenchTheme(anchor.current)
  const [position,setPosition] = useState<{left:number;top:number;width?:number;maxWidth?:number;maxHeight:number}>(fit?{left:0,top:0,maxWidth:width,maxHeight:300}:{left:0,top:0,width,maxHeight:300})
  useLayoutEffect(() => {
    if (!open) return
    const owner = workbenchBoundary(anchor.current)
    const place = () => {
      const trigger = anchor.current
      if (!surface.current) {latest.current(false); return}
      // 点坐标菜单（页签右键）没有锚点元素，不能按「锚点已脱离」处理，否则打开即被关掉。
      if (!point && (!trigger?.isConnected || !isRendered(trigger))) {latest.current(false); return}
      const bounds = owner?.getBoundingClientRect()
      const left = Math.max(0,bounds?.left ?? 0)+8, right = Math.min(window.innerWidth,bounds?.right ?? window.innerWidth)-8
      const top = Math.max(0,bounds?.top ?? 0)+8, bottom = Math.min(window.innerHeight,bounds?.bottom ?? window.innerHeight)-8
      const rect = trigger?.getBoundingClientRect(), actualWidth = Math.max(0,Math.min(width,right-left))
      const desired = Math.min(surface.current.scrollHeight,Math.max(0,bottom-top))
      // fit 面板宽度由内容决定，右对齐必须按实测宽度算：用 width=260 反推会让贴边的锚点把面板推到左侧。
      const surfaceWidth = fit ? (surface.current?.getBoundingClientRect().width ?? 0) : 0
      const anchorWidth = fit ? (surfaceWidth || actualWidth) : actualWidth
      const x = point?.x ?? (align === 'start' ? (rect?.left ?? left) : (rect?.right ?? right)-anchorWidth) + offsetX
      let actualTop: number, maxHeight: number
      if (point) {
        actualTop = Math.max(top,Math.min(point.y+desired>bottom ? bottom-desired : point.y,Math.max(top,bottom-desired)))
        maxHeight = Math.max(0,bottom-actualTop)
      } else if (rect) {
        // 下拉默认在触发控件下方展开；下方实在不够才上翻，且面板底边不越过触发控件。
        // 触发控件所在行（如工具栏）的 padding 不能被面板压住：行底落在间隙内时从行底继续下移。
        let startTop = rect.bottom + gap
        const row = trigger?.parentElement?.getBoundingClientRect()
        if (row && row.bottom > rect.bottom && row.bottom <= startTop + 3) startTop = row.bottom + 2
        const below = Math.max(0,bottom-startTop)
        const above = Math.max(0,rect.top-gap-top)
        const opensDown = placement === 'bottom' || (placement === 'auto' && (below >= Math.min(desired,72) || above <= below))
        if (opensDown) {
          actualTop = Math.max(top,startTop)
          maxHeight = Math.min(desired,below)
        } else {
          maxHeight = Math.min(desired,above)
          // 显式向上展开时按实际渲染高定位底边：滚动高度可能把 ::after 尖角/溢出算进去，导致悬空多出几像素。
          const placeHeight = placement === 'top' ? Math.min(maxHeight,surface.current.getBoundingClientRect().height) : maxHeight
          actualTop = Math.max(top,rect.top-gap-placeHeight)
        }
      }
      // 必须在 setPosition 之外量宽：updater 由 React 在**后续渲染**里执行（basicStateReducer），
      // 那时浮层可能已经关闭并卸载（surface.current 为 null），在 updater 里读 ref 会抛
      // TypeError 并连带卸载整个工作台（真机：输错值→Esc 后整条命令条消失）。
      setPosition(previous => {
        // fit 面板按内容定宽，必须按实测宽度夹住右缘，贴边锚点才不会伸出工作台
        const fitWidth = Math.max(0,Math.min(surfaceWidth || actualWidth,right-left))
        // 定位量全部取整：锚点矩形与指针坐标都可能是小数，浮层文字会跟着落到半像素。
        const next: typeof previous = fit
          ? {left:Math.round(Math.max(left,Math.min(x,right-fitWidth))),top:Math.round(actualTop),maxWidth:Math.round(Math.max(0,right-left)),maxHeight:Math.round(maxHeight)}
          : {left:Math.round(Math.max(left,Math.min(x,right-actualWidth))),top:Math.round(actualTop),width:Math.round(actualWidth),maxHeight:Math.round(maxHeight)}
        return Object.keys(next).every(key=>next[key as keyof typeof next]===previous[key as keyof typeof next]) ? previous : next
      })
    }
    place()
    // 浮层打开只把焦点交给容器（role=menu/dialog，tabIndex=-1），不再预选内部按钮：
    // 自动聚焦第一项会让菜单项一打开就带 :focus-visible 高亮，这正是要去掉的焦点触发。
    if (focus) surface.current?.focus({preventScroll:true})
    const scroll = (event:Event) => {
      if (surface.current?.contains(event.target as Node)) return
      if (point) latest.current(false); else place()
    }
    const observer = new ResizeObserver(place)
    if (owner) observer.observe(owner)
    if (surface.current) observer.observe(surface.current)
    // 浮层高度已被 maxHeight 夹住时，异步候选/筛选结果只改内容不改外框尺寸，ResizeObserver 不会触发；
    // 监听浮层内容变化重算高度，否则选择器会在「加载中」一行高度处卡死。
    const contentObserver = new MutationObserver(() => place())
    if (surface.current) contentObserver.observe(surface.current,{subtree:true,childList:true,characterData:true})
    // 面板被宿主收起/切走时锚点往往只是不可见（不是脱离），同样要收起浮层：浮层挂在 body 上，
    // 不跟着面板一起消失，会留在宿主界面中间。
    const mutations=new MutationObserver(()=>{if(point)return;if(!anchor.current||!isRendered(anchor.current))latest.current(false)})
    if(owner)mutations.observe(owner,{subtree:true,attributes:true,attributeFilter:['hidden','aria-hidden','class'],childList:true})
    window.addEventListener('resize',place); window.addEventListener('scroll',scroll,true)
    return () => {
      observer.disconnect();mutations.disconnect();contentObserver.disconnect()
      window.removeEventListener('resize',place); window.removeEventListener('scroll',scroll,true)
    }
  },[open,width,point?.x,point?.y,focus,exclusive,fit,align,gap,placement,offsetX])
  return {theme,position}
}
