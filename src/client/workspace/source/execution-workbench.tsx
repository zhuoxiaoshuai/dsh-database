import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PaneGutter } from '../shell/pane-gutter.tsx'
import { useDragResize } from '../parts/hooks/use-drag-resize.ts'
import { DockSplitContext } from '../../dock-split-context.ts'
import { clampSplitRatio, ratioAfterDrag, splitGridRows, stealEditorPixels, SQL_PANE_GUTTER, SQL_SPLIT_RATIO_DEFAULT } from '../../sql-pane-layout.ts'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'

/** 设计稿默认编辑区高度：主稿 252，窄档 / 紧凑视图 186。 */
const EDITOR_HEIGHT_WIDE = 252
const EDITOR_HEIGHT_NARROW = 186
const NARROW_LAYOUT_QUERY = '(max-width: 1024px)'

/** The editor and result renderer belong to the source; split, resize and collapse belong here. */
export function ExecutionWorkbench({ className = '', toolbar, editor, result, resultHint, resultOpen: controlledResultOpen,
  onResultOpenChange, resultKey, editorOpen: controlledEditorOpen, onEditorOpenChange, editorRatio: controlledRatio, onRatioChange, rootRef,
}: {
  className?: string
  rootRef?: React.Ref<HTMLDivElement>
  toolbar?: React.ReactNode
  editor: React.ReactNode | ((visible: boolean) => React.ReactNode)
  result: React.ReactNode
  /** 结果收起时恢复条上的可发现提示（如「8 行」），避免用户以为结果丢失。 */
  resultHint?: React.ReactNode
  resultKey?: string
  resultOpen?: boolean
  onResultOpenChange?(open: boolean): void
  editorOpen?: boolean
  onEditorOpenChange?(open: boolean): void
  editorRatio?: number
  onRatioChange?(ratio: number): void
}): React.ReactElement {
  const splitRef = useRef<HTMLDivElement>(null)
  const size = usePanelSize(splitRef)
  const compact = size.width > 0 && (size.width < 480 || size.height < 420)
  const [compactView, setCompactView] = useState<'editor'|'result'>('editor')
  const [localResultOpen, setLocalResultOpen] = useState(true)
  const [localEditorOpen, setLocalEditorOpen] = useState(true)
  const [localRatio, setLocalRatio] = useState(SQL_SPLIT_RATIO_DEFAULT)
  const [splitHeight, setSplitHeight] = useState(0)
  const resultOpen = controlledResultOpen ?? localResultOpen
  const editorOpen = controlledEditorOpen ?? localEditorOpen
  const ratio = controlledRatio ?? localRatio
  const setResultOpen = (next: boolean) => { onResultOpenChange?.(next); if (controlledResultOpen === undefined) setLocalResultOpen(next) }
  const seenResult = useRef<string>()
  useEffect(() => {
    if (!resultKey || resultKey === seenResult.current) return
    seenResult.current = resultKey
    setResultOpen(true)
    setCompactView('result')
  }, [resultKey])
  const previousResultOpen = useRef(resultOpen)
  useEffect(() => { if (resultOpen && !previousResultOpen.current) setCompactView('result'); previousResultOpen.current = resultOpen }, [resultOpen])
  const setEditorOpen = (next: boolean) => { onEditorOpenChange?.(next); if (controlledEditorOpen === undefined) setLocalEditorOpen(next) }
  const setRatio = (next: number) => {
    const available = Math.max(0, (splitRef.current?.clientHeight || splitHeight) - SQL_PANE_GUTTER)
    const clamped = clampSplitRatio(next, available)
    onRatioChange?.(clamped)
    if (controlledRatio === undefined) setLocalRatio(clamped)
  }
  // 双击分隔条回到设计默认高度（E §10 I2），与首次量到高度后的默认换算共用一套口径。
  const resetSplit = () => {
    const available = (splitRef.current?.clientHeight || splitHeight) - SQL_PANE_GUTTER
    if (available <= 0) return
    const target = window.matchMedia(NARROW_LAYOUT_QUERY).matches ? EDITOR_HEIGHT_NARROW : EDITOR_HEIGHT_WIDE
    if (available > target) setRatio(target / available)
  }
  const stealOrigin = useRef(0)
  const stealEditor = useCallback((pixels: number) => {
    if (!editorOpen || !resultOpen) return 0
    const height = splitRef.current?.clientHeight || splitHeight
    const { ratio: next, stolen } = stealEditorPixels(stealOrigin.current, height, pixels)
    if (stolen) setRatio(next)
    return stolen
  }, [editorOpen, resultOpen, splitHeight])
  const beginSteal = useCallback(() => { stealOrigin.current = ratio }, [ratio])
  const onHandle = useDragResize((start, next) => setRatio(ratioAfterDrag(ratio, next.clientY - start.clientY, splitRef.current?.clientHeight || splitHeight)))
  useEffect(() => {
    const node = splitRef.current
    if (!node) return
    const measure = () => setSplitHeight(node.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const collapseResult = useCallback(() => { if (!editorOpen) setEditorOpen(true); setResultOpen(false) }, [editorOpen, resultOpen])
  // 首次量到分栏高度后，把默认比例换算成设计稿的像素高度；之后用户拖拽不再改写。
  const defaultRatioApplied = useRef(false)
  useEffect(() => {
    if (defaultRatioApplied.current || compact || !splitHeight) return
    defaultRatioApplied.current = true
    resetSplit()
  }, [splitHeight, compact])
  // 收起结果收敛到结果头右侧（GA-06），分隔条不再提供同名按钮，避免两个入口。
  const dockSplit = useMemo(() => ({ beginSteal, stealEditor, collapseResult }), [beginSteal, stealEditor, collapseResult])
  return <DockSplitContext.Provider value={dockSplit}>
    <div ref={rootRef} className={`${className}${resultOpen ? ' is-result-open' : ' is-result-collapsed'}${editorOpen ? '' : ' is-editor-collapsed'}${compact ? ` is-compact-view showing-${compactView}` : ''}`}>
      {compact && <div className="db-execution-view-switch" role="tablist" aria-label="编辑与结果"><button type="button" role="tab" aria-selected={compactView==='editor'} onClick={()=>{setEditorOpen(true);setCompactView('editor')}}>编辑</button><button type="button" role="tab" aria-selected={compactView==='result'} onClick={()=>{setResultOpen(true);setCompactView('result')}}>结果</button></div>}
      {editorOpen && toolbar}
      <div className="db-sql-split" ref={splitRef} style={{ gridTemplateRows: compact ? (compactView === 'editor' ? `${EDITOR_HEIGHT_NARROW}px` : 'minmax(0,1fr)') : splitGridRows(editorOpen, resultOpen, ratio, splitHeight) }}>
        <div className="db-sql-editor-row" style={editorOpen ? undefined : { display: 'none' }}>{typeof editor === 'function' ? editor(editorOpen) : editor}</div>
        {/* 编辑器收起无入口（setEditorOpen(false) 不存在），不再渲染带按钮的 14px 收起条。 */}
        {editorOpen && resultOpen && <PaneGutter axis="y" onResize={onHandle} onReset={resetSplit} />}
        {resultOpen && <div className="db-sql-result"><div className="db-sql-result-body">{result}</div></div>}
        {!resultOpen && <PaneGutter axis="y" collapsed hint={resultHint} onExpand={() => setResultOpen(true)} />}
      </div>
    </div>
  </DockSplitContext.Provider>
}
