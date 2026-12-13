import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import type { Connection, ConnectionFolder } from '../../../shared/workbench.ts'
import { DRAG_EXCLUDE, EDGE_SCROLL_STEP, RowDragHold, arrangementForDrop, arrangementForDropMany, arrangementForFolderDrop, dropTargetAt, edgeScrollDirection, folderDropAllowed, insertionPlacement } from './connection-tree-model.ts'
import type { DragPlacement, DragRowRect, DragTarget } from './connection-tree-model.ts'

/** 注入到树行的拖拽能力（连接行与文件夹行共用）。 */
export type RowDragBinding = {
  dragging: boolean
  onRowPointerDown(event: ReactPointerEvent<HTMLElement>): void
}

/** 拖动源：连接或文件夹；文件夹拖动时整棵子树一起移动，连接多选时 ids 带整组。 */
export type DragSource = { kind: 'connection' | 'folder'; id: string; name: string; ids?: readonly string[] }

function sameSource(left: DragSource | undefined, right: DragSource): boolean {
  return !!left && left.kind === right.kind && left.id === right.id
}

/**
 * 拖动期间禁选，但 body 上的内联样式属于宿主：结束时要还原成拖动前的值，
 * 不能直接 `removeProperty` 把宿主自己写的 user-select 一起删掉。
 */
let savedBodySelect: { userSelect: string; userSelectPriority: string; webkit: string; webkitPriority: string } | null = null

function setBodyDragging(on: boolean): void {
  const b = document.body
  if (on) {
    if (!savedBodySelect) {
      savedBodySelect = {
        userSelect: b.style.getPropertyValue('user-select'),
        userSelectPriority: b.style.getPropertyPriority('user-select'),
        webkit: b.style.getPropertyValue('-webkit-user-select'),
        webkitPriority: b.style.getPropertyPriority('-webkit-user-select'),
      }
    }
    b.classList.add('db-tree-dragging')
    b.style.setProperty('user-select', 'none')
    b.style.setProperty('-webkit-user-select', 'none')
    return
  }
  b.classList.remove('db-tree-dragging')
  if (!savedBodySelect) return
  const restore = (name: string, value: string, priority: string) => {
    if (value) b.style.setProperty(name, value, priority)
    else b.style.removeProperty(name)
  }
  restore('user-select', savedBodySelect.userSelect, savedBodySelect.userSelectPriority)
  restore('-webkit-user-select', savedBodySelect.webkit, savedBodySelect.webkitPriority)
  savedBodySelect = null
}

export type DragCard = { name: string; x: number; y: number; count?: number }

type DragCommit = (next: { connections: Connection[]; folders: ConnectionFolder[] } | undefined, localIds?: readonly string[]) => Promise<boolean> | boolean | void

type DragOptions = {
  rootRef: RefObject<HTMLDivElement>
  connections: Connection[]
  folders: ConnectionFolder[]
  /** 已展开的文件夹 id；未命中即折叠，拖拽悬停折叠文件夹时延迟自动展开。 */
  expanded: ReadonlySet<string>
  /** 搜索态等场景禁用拖拽，避免过滤后的树命中语义失真。 */
  enabled: boolean
  commit: DragCommit
  expandFolder(id: string): void
}

const AUTO_EXPAND_DELAY = 600

/**
 * 按下即拖：只认 4px 位移，不设置任何长按计时器。
 * 结束路径统一走 finish：松手、Esc、pointercancel、window blur、卸载。
 */
export function useRowDrag({ rootRef, connections, folders, expanded, enabled, commit, expandFolder }: DragOptions): {
  binding(source: DragSource): RowDragBinding
  draggingId?: string
  /** 整组拖动时包含的全部行 id；单行拖动只有源行。 */
  draggingIds?: ReadonlySet<string>
  target?: DragTarget
  placement?: DragPlacement
  card?: DragCard
  cardRef: RefObject<HTMLDivElement>
  consumeClick(): boolean
} {
  const [dragging, setDragging] = useState<DragSource>()
  const [drop, setDrop] = useState<{ target: DragTarget; placement: DragPlacement }>()
  const [card, setCard] = useState<DragCard>()
  const cardRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef<DragSource>()
  const lastPointRef = useRef({ x: 0, y: 0 })
  const suppressRef = useRef(false)
  const cleanupRef = useRef<(() => void) | null>(null)
  const autoExpandRef = useRef<{ timer: number; folderId: string } | null>(null)
  const edgeRef = useRef<-1 | 0 | 1>(0)
  const rafRef = useRef<number>()
  const applyPointRef = useRef<(x: number, y: number) => void>(() => undefined)
  const depsRef = useRef({ connections, folders, expanded, enabled, commit, expandFolder })
  depsRef.current = { connections, folders, expanded, enabled, commit, expandFolder }

  const measure = useCallback((): DragRowRect[] => {
    const root = rootRef.current
    if (!root) return []
    const rootTop = root.getBoundingClientRect().top - root.scrollTop
    const rows: DragRowRect[] = []
    for (const wrapper of root.querySelectorAll<HTMLElement>('[data-tree-kind]')) {
      if (wrapper.classList.contains('is-drag-source')) continue
      const kind = wrapper.dataset.treeKind
      const id = wrapper.dataset.treeId
      if (!id || (kind !== 'connection' && kind !== 'folder')) continue
      const row = wrapper.querySelector<HTMLElement>(':scope > .db-tree-conn > .db-tree-row, :scope > .db-tree-folder > .db-tree-row')
      if (!row || row.getClientRects().length === 0) continue
      const rect = row.getBoundingClientRect()
      rows.push({ kind, id, depth: Number(wrapper.dataset.treeDepth) || 0, top: rect.top - rootTop, height: rect.height })
    }
    return rows.sort((left, right) => left.top - right.top)
  }, [rootRef])

  const track = useCallback((x: number, y: number) => {
    const source = draggingRef.current
    const root = rootRef.current
    if (!source || !root) { edgeRef.current = 0; return }
    const cardEl = cardRef.current
    // 指针坐标取整：拖拽卡片里的文字同样不能落在半像素。
    if (cardEl) cardEl.style.transform = `translate(${Math.round(x) + 14}px, ${Math.round(y) + 14}px)`
    const rect = root.getBoundingClientRect()
    edgeRef.current = edgeScrollDirection(rect.top, rect.bottom, y)
    const rows = measure()
    const target = dropTargetAt(rows, source, y - rect.top + root.scrollTop)
    const placement = target && (source.kind === 'connection' || folderDropAllowed(depsRef.current.folders, source.id, target))
      ? insertionPlacement(rows, target)
      : undefined
    setDrop(target && placement ? { target, placement } : undefined)
    if (target && placement && target.kind === 'folder' && !depsRef.current.expanded.has(target.id)) {
      if (autoExpandRef.current?.folderId !== target.id) {
        if (autoExpandRef.current) window.clearTimeout(autoExpandRef.current.timer)
        const folderId = target.id
        const timer = window.setTimeout(() => {
          autoExpandRef.current = null
          depsRef.current.expandFolder(folderId)
          // 等 React 提交展开后的布局，再按同一个指针位置重算插线。
          window.setTimeout(() => {
            const point = lastPointRef.current
            applyPointRef.current(point.x, point.y)
          }, 0)
        }, AUTO_EXPAND_DELAY)
        autoExpandRef.current = { timer, folderId }
      }
    } else if (autoExpandRef.current) {
      window.clearTimeout(autoExpandRef.current.timer)
      autoExpandRef.current = null
    }
  }, [measure, rootRef])
  applyPointRef.current = track

  const stopEdgeScroll = useCallback(() => {
    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = undefined
    }
    edgeRef.current = 0
  }, [])

  /**
   * 指针停在边缘时按帧滚动容器；只有真正滚动了才重算落点，
   * 因此落点判定与排序结果仍是原来那套纯函数。
   */
  const stepEdgeScroll = useCallback(() => {
    rafRef.current = undefined
    const root = rootRef.current
    if (!draggingRef.current || !root) return
    const direction = edgeRef.current
    if (direction) {
      const before = root.scrollTop
      root.scrollTop = before + direction * EDGE_SCROLL_STEP
      if (root.scrollTop !== before) track(lastPointRef.current.x, lastPointRef.current.y)
    }
    rafRef.current = window.requestAnimationFrame(stepEdgeScroll)
  }, [rootRef, track])

  const clearAutoExpand = useCallback(() => {
    if (!autoExpandRef.current) return
    window.clearTimeout(autoExpandRef.current.timer)
    autoExpandRef.current = null
  }, [])

  const finish = useCallback((cancelled: boolean) => {
    const source = draggingRef.current
    const root = rootRef.current
    if (!source) return
    const raw = !cancelled && root
      ? dropTargetAt(measure(), source, lastPointRef.current.y - root.getBoundingClientRect().top + root.scrollTop)
      : undefined
    const target = raw && (source.kind === 'connection' || folderDropAllowed(depsRef.current.folders, source.id, raw)) ? raw : undefined
    clearAutoExpand()
    stopEdgeScroll()
    draggingRef.current = undefined
    setDragging(undefined)
    setDrop(undefined)
    setCard(undefined)
    cleanupRef.current?.()
    cleanupRef.current = null
    setBodyDragging(false)
    suppressRef.current = true
    window.setTimeout(() => { suppressRef.current = false }, 0)
    if (cancelled || !target) return
    const { connections: current, folders: currentFolders, commit: arrange, expandFolder: expand } = depsRef.current
    if (target.kind === 'folder') expand(target.id)
    void arrange(source.kind === 'folder'
      ? arrangementForFolderDrop(current, currentFolders, source.id, target)
      : source.ids && source.ids.length > 1
        ? arrangementForDropMany(current, currentFolders, source.ids, target)
        : arrangementForDrop(current, currentFolders, source.id, target),
      source.kind === 'connection' && !(source.ids && source.ids.length > 1) ? [source.id] : undefined)
  }, [clearAutoExpand, measure, rootRef, stopEdgeScroll])

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, source: DragSource) => {
    if (!depsRef.current.enabled || event.button !== 0) return
    if (event.target instanceof Element && event.target.closest(DRAG_EXCLUDE)) return
    cleanupRef.current?.()
    const hold = new RowDragHold()
    if (!hold.begin(event)) return
    let active = false
    draggingRef.current = source
    lastPointRef.current = { x: event.clientX, y: event.clientY }
    const pointOf = (native: PointerEvent) => ({ x: native.clientX, y: native.clientY })
    const move = (native: PointerEvent) => {
      const point = pointOf(native)
      if (!active) {
        if (hold.moved(point.x, point.y) !== 'dragging') return
        active = true
        lastPointRef.current = point
        setBodyDragging(true)
        setDragging(source)
        setCard({ name: source.name, x: point.x, y: point.y, ...(source.ids && source.ids.length > 1 ? { count: source.ids.length } : {}) })
        rafRef.current = window.requestAnimationFrame(stepEdgeScroll)
        return
      }
      lastPointRef.current = point
      track(point.x, point.y)
    }
    const stop = (cancelled: boolean) => {
      if (active) finish(cancelled)
      else {
        draggingRef.current = undefined
        detach()
      }
    }
    const up = (native: PointerEvent) => {
      lastPointRef.current = pointOf(native)
      stop(false)
    }
    const cancel = () => stop(true)
    const key = (native: KeyboardEvent) => {
      if (native.key !== 'Escape') return
      native.preventDefault()
      stop(true)
    }
    const blur = () => stop(true)
    function detach() {
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
      cleanupRef.current = null
      hold.end()
    }
    cleanupRef.current = detach
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', blur)
  }, [finish, stepEdgeScroll, track])

  // 源行隐藏后的布局才是命中基准：拿起状态落 DOM 后再算一次。
  useLayoutEffect(() => {
    if (!dragging) return
    const cardEl = cardRef.current
    if (cardEl) cardEl.style.transform = `translate(${Math.round(lastPointRef.current.x) + 14}px, ${Math.round(lastPointRef.current.y) + 14}px)`
    track(lastPointRef.current.x, lastPointRef.current.y)
  }, [dragging, track])

  useEffect(() => () => {
    cleanupRef.current?.()
    clearAutoExpand()
    stopEdgeScroll()
    setBodyDragging(false)
  }, [clearAutoExpand, stopEdgeScroll])

  const consumeClick = useCallback(() => {
    if (!suppressRef.current) return false
    suppressRef.current = false
    return true
  }, [])

  const binding = useCallback((source: DragSource): RowDragBinding => ({
    dragging: sameSource(dragging, source) || (!!dragging?.ids && dragging.ids.includes(source.id)),
    onRowPointerDown: event => begin(event, source),
  }), [begin, dragging])

  const draggingIds = dragging?.ids && dragging.ids.length > 1 ? new Set(dragging.ids) : undefined
  return { binding, draggingId: dragging?.id, draggingIds, target: drop?.target, placement: drop?.placement, card, cardRef, consumeClick }
}
