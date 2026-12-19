import {SearchField} from '../parts/controls/search-field.tsx'
import {IconButton} from '../parts/controls/button.tsx'
import type {ResourceAction} from '../parts/controls/resource-actions.tsx'
import {DrawerBackdrop} from '../parts/layout/drawer-chrome.tsx'
import {ResourceList} from '../parts/layout/resource-list.tsx'
import React, { Children, useEffect, useId, useRef, useState } from 'react'
import { Plus, RefreshCw, X } from 'lucide-react'
import { PaneGutter } from '../shell/pane-gutter.tsx'
import { TreeBranch } from './tree-branch.tsx'
import { useDrawerFocus } from '../parts/overlay/use-drawer-focus.ts'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'
import { useTruncatedTitles } from './use-truncated-titles.ts'

/** Searchable tree plus the detail pane. The tree does not know which data source it is showing. */
export function SearchTreeSplit({ open, onOpenChange, openLabel, toggle, tree, available=true, detail }: {
  open: boolean
  onOpenChange(open: boolean): void
  openLabel: string
  toggle: React.ReactNode
  tree: React.ReactNode
  available?: boolean
  detail: React.ReactNode
}): React.ReactElement {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const {width}=usePanelSize(root)
  const [collapsed,setCollapsed]=useState(!available)
  const userToggled=useRef(false)
  // Initial offline chrome may collapse automatically. Readiness must reveal it,
  // while a deliberate user choice survives later health transitions.
  useEffect(()=>{if(available&&!userToggled.current)setCollapsed(false)},[available])
  useDrawerFocus(open && width>0 && width<640,panel,trigger,()=>onOpenChange(false))
  const wasOpen = useRef(false)
  const drawerId = useId()
  useEffect(() => {
    if (open) root.current?.querySelector<HTMLInputElement>('.db-search-tree input')?.focus()
    else if (wasOpen.current) trigger.current?.focus()
    wasOpen.current = open
  }, [open])
  return <div ref={root} className={`db-search-tree-split${open ? ' is-open' : ''}${collapsed ? ' is-desktop-collapsed' : ''}`} onKeyDown={event => { if (open && event.key === 'Escape') { event.preventDefault(); onOpenChange(false) } }}>
    {open && <DrawerBackdrop className="db-search-tree-backdrop" label={openLabel.replace('打开','关闭')} close={()=>onOpenChange(false)}/>}
    <button type="button" className="db-object-list-toggle db-text-button" aria-label={collapsed?openLabel:openLabel.replace('打开','收起')} aria-expanded={!collapsed} onClick={()=>{userToggled.current=true;setCollapsed(!collapsed)}}>{collapsed?'展开列表':'收起列表'}</button>
    <div ref={panel} tabIndex={-1} className="db-search-tree-slot" id={drawerId}>{tree}</div>
    <div className="db-search-tree-detail">
      <button ref={trigger} type="button" className="db-search-tree-toggle db-btn" aria-label={openLabel} aria-expanded={open} aria-controls={drawerId} onClick={() => onOpenChange(true)}>{toggle}</button>
      {detail}
    </div>
  </div>
}

export function SearchTree({ label, title, onClose, closeLabel='关闭列表', createAction, search, searchPlaceholder, resetSearchValue = '', refreshLabel = '刷新', onSearch, onSubmitSearch, onRefresh, busy, disabled,
  error, empty, filter, children, footer, width, onResize }: {
  label: string
  title: React.ReactNode
  onClose?():void
  closeLabel?:string
  createAction?:ResourceAction
  search: string
  searchPlaceholder?: string
  resetSearchValue?: string
  refreshLabel?: string
  onSearch(value: string): void
  onSubmitSearch(): void
  onRefresh(): void
  busy?: boolean
  disabled?: boolean
  error?: string
  empty?: React.ReactNode
  /** 第二行筛选槽位（位于搜索栏下方），不传则不占行。 */
  filter?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  width?: number
  onResize?: React.PointerEventHandler<HTMLDivElement>
}): React.ReactElement {
  const bodyRef = useRef<HTMLDivElement>(null)
  useTruncatedTitles(bodyRef)
  return <ResourceList title={label} className="db-search-tree" style={width === undefined ? undefined : { '--db-search-tree-width': `${width}px` } as React.CSSProperties}
    header={<div className="db-search-tree-head">
    <div className="db-sidebar-toolbar">
      <SearchField label={label} title={typeof title==='string'?title:undefined} placeholder={searchPlaceholder||label} value={search} onChange={onSearch} onSubmit={onSubmitSearch} resetValue={resetSearchValue} clearLabel="重置匹配"/>
      <button className="db-icon-button" type="button" aria-label={refreshLabel} disabled={busy || disabled} onClick={onRefresh}><RefreshCw size={14} className={busy ? 'db-spin' : undefined} /></button>
      {createAction&&createAction.visible!==false&&<IconButton label={createAction.label} disabled={createAction.disabled||!!createAction.disabledReason||createAction.busy} title={createAction.disabledReason||createAction.label} onClick={createAction.onClick}>{createAction.icon||<Plus size={14}/>}</IconButton>}
      {onClose&&<IconButton className="db-search-tree-close" label={closeLabel} onClick={onClose}><X size={13}/></IconButton>}
    </div>
    {filter && <div className="db-sidebar-filter-row">{filter}</div>}
    </div>} bodyClassName="db-search-tree-body db-conn-tree" bodyRef={bodyRef} error={error} loading={busy} loadingContent={null}
    empty={!Children.count(children)} emptyContent={empty} paging={footer} pagingClassName="db-search-tree-foot"
    extra={onResize && <PaneGutter axis="x" onResize={onResize} />}>
    {Children.count(children) ? children : busy ? empty : null}
  </ResourceList>
}

/** Connection-tree row inside a search shell. `depth` is kept for callers; indent comes from nested branches. */
export function SearchTreeNode({ text, title, depth = 0, selected = false, icon, trailing, subline, pick, onSelect, folder = false, defaultOpen = false, open: controlledOpen, onOpen, onToggle, children }: {
  text: string
  title?: string
  depth?: number
  selected?: boolean
  icon?: React.ReactNode
  /** 行首多选槽（透传给 TreeBranch；不传时保留占位空槽）。 */
  pick?: React.ReactNode
  /** 行内附加内容（如状态徽章），渲染在名称之后 */
  trailing?: React.ReactNode
  /** 第二行内容（如状态与积压徽章），与名称同在一个行框内换行显示 */
  subline?: React.ReactNode
  onSelect?(): void
  folder?: boolean
  defaultOpen?: boolean
  /** 受控展开态；不传时由组件内部维护（初始值 defaultOpen）。 */
  open?: boolean
  onOpen?(): void
  onToggle?(open: boolean): void
  children?: React.ReactNode
}): React.ReactElement {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen
  void depth
  const toggle = () => {
    const next = !open
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onToggle?.(next)
    if (next) onOpen?.()
  }
  return <TreeBranch
    expanded={folder && open}
    selected={selected}
    pick={pick}
    showTwist={folder}
    twistLabel={open ? `折叠 ${text}` : `展开 ${text}`}
    onToggle={toggle}
    onSelect={() => onSelect?.()}
    row={<>
      <span className="db-tree-mark">{icon}</span>
      <button type="button" className="db-tree-label" data-title={title ?? text} onClick={event => { event.stopPropagation(); onSelect?.() }}>{text}</button>
      {trailing}
      {subline != null && <span className="db-tree-subline">{subline}</span>}
    </>}
  >
    {folder ? children : undefined}
  </TreeBranch>
}
