import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Ellipsis, FileCheck, FolderInput, FolderPlus, ListChecks, Pencil, Plug, Plus, Toolbox, Trash2 } from 'lucide-react'
import { SolidFolder, SolidFolderOpen } from '../tree/solid-icons.tsx'
import { TreeBranch } from '../tree/tree-branch.tsx'
import { TreePick } from '../tree/tree-pick.tsx'
import type {MenuAnchor} from '../parts/overlay/floating-surface.tsx'
import {MenuSurface} from '../parts/overlay/menu.tsx'
import {TreeMenu, TreeMenuSeparator} from '../tree/tree-menu.tsx'
import { FormatCheckDialog } from './format-check-dialog.tsx'
import { SelectionCheckbox } from '../parts/controls/selection-checkbox.tsx'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import {FormField} from '../parts/controls/form-field.tsx'
import {Button} from '../parts/controls/button.tsx'
import {collectTreeIds, normalizeTreeSelection, toggleIds, toggleTreeSelection, treeSelectionStates, type SelectionTreeNode} from '../../selection-model.ts'
import {CONNECTION_FOLDER_NAME_LIMIT, folderAncestorIds} from '../../../shared/connection-folders.ts'
import type {Connection, ConnectionFolder} from '../../../shared/workbench.ts'
import {arrangementForDrop, arrangementForDropMany, buildConnectionOutline, createConnectionFolder, folderChoices, nextFolderName, outlineDraftIndex, removeConnectionFolder, renameConnectionFolder, DRAG_INSERT_HEIGHT, type OutlineNode} from './connection-tree-model.ts'
import {useRowDrag, type RowDragBinding} from './connection-tree-drag.ts'
import {ConnectionTreeToolbar} from './connection-tree-toolbar.tsx'
import {ConnectionTreeDraft, type FolderDraft} from './connection-tree-draft.tsx'
import {CONNECTION_TREE_CAPABILITIES, TreeCapabilitiesProvider, useTreeCapabilities} from '../tree/tree-capabilities.tsx'
import {useTruncatedTitles} from '../tree/use-truncated-titles.ts'
import {HighlightText} from '../tree/highlight-text.tsx'

type FolderDialog =
  | { mode: 'rename'; folderId: string }
  | { mode: 'delete'; folderId: string }

/** 批量删除选择：连接与文件夹分开列出，文件夹删除时子项上移一级。 */
export type ConnectionTreeSelection = { connections: string[]; folders: string[] }

const CHOICE_BASE_PADDING = 8
const CHOICE_INDENT = 14
/** 插入线相对行首的起始缩进，与 `.db-tree-row` 的 padding-left 对齐。 */
const DROP_LINE_BASE = 4
const DROP_LINE_INDENT = 12
const connectionPickKey = (id: string) => `connection:${id}`
const folderPickKey = (id: string) => `folder:${id}`
/** 连接树选择域：只包含当前 outline 中的文件夹与连接（搜索过滤后即当前可见域）。 */
function outlineSelectionTree(nodes: readonly OutlineNode[]): SelectionTreeNode[] {
  return nodes.map(node => node.kind === 'folder'
    ? { id: folderPickKey(node.folder.id), children: outlineSelectionTree(node.children) }
    : { id: connectionPickKey(node.connection.id) })
}
function sameSelection(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of left) if (!right.has(id)) return false
  return true
}

/** 「我的连接」树：多级文件夹、指针拖拽排序/归类、文件夹增删改。 */
type ConnectionTreeListProps = {
  connections: Connection[]
  folders: ConnectionFolder[]
  activeId: string
  search: string
  /** 名称不命中、但已加载子级命中的连接；搜索时保留它们在树里 */
  searchKeepIds?: ReadonlySet<string>
  /** 结果区顶部提示条（命中数 / 搜索全部 / 进度） */
  searchNotice?: React.ReactNode
  searchControl?: React.ReactNode
  /** 新建连接；folderId 表示在该文件夹内新建（落位由工作区完成）。 */
  onAddConnection(folderId?: string): void
  /** 刷新当前连接目录（设计 main-v2 #L608 side-head 的「刷新目录」）。 */
  onRefreshCatalog?(): void
  /** 收起左栏（折叠入口从分隔条移到标题行）。 */
  onCollapse?(): void
  /** 在系统浏览器新页签打开独立工作台；不传则不显示入口。 */
  onOpenBrowser?(): void
  /** 窗口页的「收回 DSH」；不传则显示正常的弹出入口。 */
  onReturnDsh?(): void
  onArrange(nextConnections: Connection[], nextFolders: ConnectionFolder[], localIds?: readonly string[]): Promise<boolean | void> | boolean | void
  /** 批量删除选中项；确认与落盘由工作区负责。 */
  onDeleteMany?(selection: ConnectionTreeSelection): void
  /** 一键展开只到「连接」这一层（文件夹全展开），连接子树由双击单独控制。 */
  onCollapseAll?(): void
  /** 页签定位请求：展开目标连接所在的祖先文件夹（nonce 变化即重新展开）。 */
  reveal?: { connectionId: string; nonce: number }
  renderConnection(connection: Connection, drag: RowDragBinding & { onMove(): void }, depth: number, picked: boolean, togglePick: () => void): React.ReactNode
}

/** 连接树根部注入一次能力开关，行组件经 Context 读取。 */
export function ConnectionTreeList(props: ConnectionTreeListProps): React.ReactElement {
  return <TreeCapabilitiesProvider value={CONNECTION_TREE_CAPABILITIES}>
    <ConnectionTreeListBody {...props} />
  </TreeCapabilitiesProvider>
}

function ConnectionTreeListBody({
  connections, folders, activeId, search, searchKeepIds, searchNotice, searchControl, onAddConnection, onRefreshCatalog, onCollapse, onOpenBrowser, onReturnDsh, onArrange, onDeleteMany, onCollapseAll, reveal, renderConnection,
}: ConnectionTreeListProps): React.ReactElement {
  const capabilities = useTreeCapabilities()
  // 默认全折叠：只记录「已展开」的文件夹，新增文件夹天然是折叠态。
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  // 统一选择集：只存规范化后的真实节点（连接 + 文件夹），父级状态由子树派生。
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  // 多选默认关闭：行首复选框只在底栏开关开启后出现，退出时清空已选。
  const [pickMode, setPickMode] = useState(false)
  const pickAnchor = useRef<string>()
  const [toolsOpen, setToolsOpen] = useState(false)
  const [formatDialogOpen, setFormatDialogOpen] = useState(false)
  const toolsButtonRef = useRef<HTMLButtonElement>(null)
  const [folderMenu, setFolderMenu] = useState<(MenuAnchor & {id: string}) & {mode?: 'full' | 'create'}>()
  const [folderDialog, setFolderDialog] = useState<FolderDialog>()
  const [draft, setDraft] = useState<FolderDraft>()
  const [moveTarget, setMoveTarget] = useState<{ ids: string[]; folderId?: string }>()
  const [arranging, setArranging] = useState(false)
  const [movingIds, setMovingIds] = useState<Set<string>>(() => new Set())
  const rootRef = useRef<HTMLDivElement>(null)
  useTruncatedTitles(rootRef)
  const trimmedSearch = search.trim()
  const outline = useMemo(() => buildConnectionOutline(connections, folders, { search: trimmedSearch, keepId: activeId, keepIds: searchKeepIds }), [connections, folders, trimmedSearch, activeId, searchKeepIds])
  const selectionRoots = useMemo(() => outlineSelectionTree(outline), [outline])
  const effectiveSelected = useMemo(() => normalizeTreeSelection(selected, selectionRoots), [selected, selectionRoots])
  const selectionStates = useMemo(() => treeSelectionStates(effectiveSelected, selectionRoots), [effectiveSelected, selectionRoots])
  const allKeys = useMemo(() => collectTreeIds(selectionRoots), [selectionRoots])
  const picked = useMemo(() => new Set(connections.filter(connection => effectiveSelected.has(connectionPickKey(connection.id))).map(connection => connection.id)), [connections, effectiveSelected])
  const pickedFolders = useMemo(() => new Set(folders.filter(folder => effectiveSelected.has(folderPickKey(folder.id))).map(folder => folder.id)), [folders, effectiveSelected])
  // Shift 范围选择按「当前可见」的连接顺序；折叠的文件夹子树不参与。
  const visibleOrder = useMemo(() => {
    const ids: string[] = []
    const walk = (nodes: OutlineNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'folder') {
          if (!trimmedSearch && !expanded.has(node.folder.id)) continue
          walk(node.children)
        } else ids.push(node.connection.id)
      }
    }
    walk(outline)
    return ids
  }, [outline, expanded, trimmedSearch])
  // 整组拖拽与批量操作都按连接数组顺序，保证落点顺序与视觉一致。
  const pickedOrder = useMemo(() => connections.filter(connection => picked.has(connection.id)).map(connection => connection.id), [connections, picked])
  const pickCount = effectiveSelected.size
  // 节点集合随目录/搜索范围变化后，清掉陈旧 ID 并按子树重新派生祖先归属。
  useEffect(() => {
    setSelected(current => {
      const next = normalizeTreeSelection(current, selectionRoots)
      return sameSelection(current, next) ? current : next
    })
  }, [selectionRoots])
  // 文件夹被删/被移动后清掉悬空的展开记录。
  useEffect(() => {
    const known = new Set(folders.map(folder => folder.id))
    setExpanded(current => [...current].every(id => known.has(id)) ? current : new Set([...current].filter(id => known.has(id))))
  }, [folders])
  useEffect(() => {
    setSelected(new Set())
    pickAnchor.current = undefined
  }, [trimmedSearch])
  const previousActive = React.useRef(activeId)
  useEffect(() => {
    if (previousActive.current === activeId) return
    previousActive.current = activeId
    const folderId = connections.find(row => row.id === activeId)?.folderId
    if (!folderId) return
    const ancestors = [...folderAncestorIds(folders, folderId), folderId]
    setExpanded(current => {
      if (ancestors.every(id => current.has(id))) return current
      const next = new Set(current)
      for (const id of ancestors) next.add(id)
      return next
    })
  }, [activeId, connections, folders])
  const toggleFolder = (id: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  // 定位请求与浏览连接切换分开：目标已是当前连接但文件夹被折叠时也能重新露出。
  // effect 只跟随 nonce 触发一次，后续连接/文件夹刷新不会再把用户折叠的文件夹重新展开。
  const revealConnectionId = reveal?.connectionId
  const revealNonce = reveal?.nonce
  const revealDataRef = useRef({ connections, folders })
  revealDataRef.current = { connections, folders }
  useEffect(() => {
    if (!revealConnectionId) return
    const { connections: currentConnections, folders: currentFolders } = revealDataRef.current
    const folderId = currentConnections.find(row => row.id === revealConnectionId)?.folderId
    if (!folderId) return
    const ancestors = [...folderAncestorIds(currentFolders, folderId), folderId]
    setExpanded(current => {
      if (ancestors.every(id => current.has(id))) return current
      const next = new Set(current)
      for (const id of ancestors) next.add(id)
      return next
    })
  }, [revealConnectionId, revealNonce])
  const expandFolder = useCallback((id: string) => setExpanded(current => {
    if (current.has(id)) return current
    const next = new Set(current)
    next.add(id)
    return next
  }), [])
  const commit = useCallback(async (next: { connections: Connection[]; folders: ConnectionFolder[] } | undefined, localIds?: readonly string[]) => {
    if (!next) return true
    const local = localIds?.length === 1 && next.folders === folders
    if (local) {
      const id = localIds[0]
      if (movingIds.has(id)) return false
      setMovingIds(current => new Set(current).add(id))
      try { return (await onArrange(next.connections, next.folders, localIds)) !== false }
      catch { return false }
      finally { setMovingIds(current => { const updated = new Set(current); updated.delete(id); return updated }) }
    }
    setArranging(true)
    try { return (await onArrange(next.connections, next.folders)) !== false }
    catch { return false }
    finally { setArranging(false) }
  }, [onArrange, folders, movingIds])
  const drag = useRowDrag({
    rootRef,
    connections,
    folders,
    expanded,
    enabled: capabilities.drag && !trimmedSearch && !arranging,
    commit,
    expandFolder,
  })
  const beginCreate = (parentId?: string) => {
    setFolderMenu(undefined)
    setFolderDialog(undefined)
    if (parentId) expandFolder(parentId)
    setDraft({ parentId, value: nextFolderName(folders, parentId) })
  }
  const beginCreateConnection = (parentId?: string) => {
    setFolderMenu(undefined)
    if (parentId) expandFolder(parentId)
    onAddConnection(parentId)
  }
  const updateSelection = useCallback((mutate: (base: Set<string>) => Set<string>) => {
    setSelected(current => mutate(normalizeTreeSelection(current, selectionRoots)))
  }, [selectionRoots])
  const togglePickNode = useCallback((key: string) => {
    updateSelection(base => toggleTreeSelection(base, selectionRoots, key))
  }, [updateSelection, selectionRoots])
  const togglePick = (id: string) => togglePickNode(connectionPickKey(id))
  const togglePickFolder = (id: string) => togglePickNode(folderPickKey(id))
  /** 全选当前可见域：连接与文件夹一起算（全部子树选中时祖先文件夹自动计入）。 */
  const pickEverything = () => updateSelection(() => new Set(allKeys))
  const clearPicks = () => {
    setSelected(new Set())
    pickAnchor.current = undefined
  }
  const exitPickMode = () => {
    setPickMode(false)
    clearPicks()
  }
  const togglePickMode = () => {
    if (pickMode) exitPickMode()
    else setPickMode(true)
  }
  const allPicked = allKeys.length > 0 && effectiveSelected.size === allKeys.length
  const somePicked = effectiveSelected.size > 0
  /** 一键展开只到「连接」这一层；折叠时文件夹与连接子树一起收起。 */
  const expandAll = () => setExpanded(new Set(folders.map(folder => folder.id)))
  const collapseAll = () => {
    setExpanded(new Set())
    onCollapseAll?.()
  }
  const everythingExpanded = folders.length > 0 && folders.every(folder => expanded.has(folder.id))
  /** 草稿提交：先清草稿再乐观落盘，同一批渲染内由真实文件夹行接管，避免闪跳。 */
  const submitDraft = async (value: string) => {
    const current = draft
    if (!current) return
    const trimmed = value.trim()
    if (!trimmed) { setDraft(undefined); return }
    let created: ReturnType<typeof createConnectionFolder>
    try { created = createConnectionFolder(folders, current.parentId, trimmed) }
    catch (error) {
      setDraft({ ...current, value, error: error instanceof Error ? error.message : '文件夹名称不合法' })
      return
    }
    setDraft(undefined)
    // 新建后展开自己，避免「建好却看不见内容」。
    setExpanded(value => {
      if (value.has(created.folder.id)) return value
      const next = new Set(value)
      next.add(created.folder.id)
      return next
    })
    const ok = await commit({ connections, folders: created.folders })
    if (!ok) setDraft({ ...current, value, error: '保存失败，请重试' })
  }
  const renderNodes = (nodes: OutlineNode[], parentId: string | undefined, depth: number): React.ReactNode => {
    const draftIndex = draft && (draft.parentId || '') === (parentId || '') ? outlineDraftIndex(nodes) : -1
    const draftRow = draftIndex >= 0 && draft
      ? <ConnectionTreeDraft key="draft" draft={draft} depth={depth} onCommit={next => { void submitDraft(next) }} onCancel={() => setDraft(undefined)} />
      : null
    const items: React.ReactNode[] = []
    nodes.forEach((node, index) => {
      if (index === draftIndex) items.push(draftRow)
      if (node.kind === 'folder') {
        const { folder } = node
        const expandable = node.children.length > 0
        const open = expandable && (!!trimmedSearch || expanded.has(folder.id))
        const dropInto = drag.target?.kind === 'folder' && drag.target.id === folder.id && (drag.target.position || 'into') === 'into'
        const folderDrag = drag.binding({ kind: 'folder', id: folder.id, name: folder.name })
        const folderState = selectionStates.get(folderPickKey(folder.id)) ?? 'unchecked'
        const folderPicked = folderState === 'checked'
        const folderIndeterminate = folderState === 'mixed'
        items.push(<div
          key={`folder:${folder.id}`}
          className={`db-tree-folder-row${dropInto ? ' is-drop-into' : ''}${folderDrag.dragging ? ' is-drag-source' : ''}${folderPicked ? ' is-picked' : ''}`}
          data-tree-kind="folder"
          data-tree-id={folder.id}
          data-tree-depth={depth}
          onPointerDown={event => {
            // 只有按在文件夹自身行上才起拖，避免子树里连接行的按下冒泡成文件夹拖拽。
            const ownRow = event.currentTarget.querySelector(':scope > .db-tree-branch > .db-tree-row')
            if ((event.target as Element).closest('.db-tree-row') !== ownRow) return
            folderDrag.onRowPointerDown(event)
          }}
        >
          <TreeBranch
            className="db-tree-folder"
            expanded={open}
            showTwist={expandable}
            twistLabel={open ? `折叠 ${folder.name}` : `展开 ${folder.name}`}
            onToggle={() => { if (expandable) toggleFolder(folder.id) }}
            onSelect={() => { if (expandable) toggleFolder(folder.id) }}
            // 文件夹行单击即切换展开，双击不再叠加一次默认 toggle。
            onDoubleClick={event => event.preventDefault()}
            onContextMenu={event => { event.preventDefault(); setFolderMenu({ id: folder.id, element: event.currentTarget as HTMLElement }) }}
            pick={<TreePick checked={folderPicked} indeterminate={folderIndeterminate} label={`${folderPicked ? '取消选择' : '选择'} ${folder.name}`} onToggle={() => togglePickFolder(folder.id)} />}
            row={<>
              <span className="db-tree-mark">{open ? <SolidFolderOpen size={14} className="db-tree-icon" /> : <SolidFolder size={14} className="db-tree-icon" />}</span>
              <span className="db-tree-label" data-title={folder.name}><HighlightText text={folder.name} query={trimmedSearch}/></span>
              {!open && <span className="db-tree-meta db-tree-meta-folder" title={`含 ${node.count} 个连接（递归合计，不含子文件夹）`}>{node.count}</span>}
              {capabilities.hoverActions && <div className="db-tree-folder-actions" onDoubleClick={event => event.stopPropagation()}>
                <button type="button" className="db-icon-button db-tree-folder-add" aria-label={`在 ${folder.name} 中新建`} title="新建子项" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setFolderMenu({ id: folder.id, element: event.currentTarget, mode: 'create' }) }}><Plus size={14} /></button>
                <button type="button" className="db-icon-button" aria-label={`${folder.name} 文件夹操作`} title="更多" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setFolderMenu({ id: folder.id, element: event.currentTarget }) }}><Ellipsis size={14} /></button>
              </div>}
            </>}
          >
            {renderNodes(node.children, folder.id, depth + 1)}
          </TreeBranch>
          {folderMenu?.id === folder.id && <TreeMenu anchor={folderMenu} label={`${folder.name} 文件夹操作`} close={() => setFolderMenu(undefined)}>
            <button type="button" role="menuitem" onClick={() => beginCreateConnection(folder.id)}><Plug size={14} />新建子连接</button>
            <button type="button" role="menuitem" onClick={() => beginCreate(folder.id)}><FolderPlus size={14} />新建子文件夹</button>
            {folderMenu.mode !== 'create' && <>
              <TreeMenuSeparator />
              <button type="button" role="menuitem" onClick={() => { setFolderMenu(undefined); setFolderDialog({ mode: 'rename', folderId: folder.id }) }}><Pencil size={14} />重命名</button>
              <TreeMenuSeparator />
              <button type="button" role="menuitem" className="db-stop" onClick={() => { setFolderMenu(undefined); setFolderDialog({ mode: 'delete', folderId: folder.id }) }}><Trash2 size={14} />删除文件夹</button>
            </>}
          </TreeMenu>}
        </div>)
        return
      }
      const inGroup = picked.size > 1 && picked.has(node.connection.id)
      items.push(<React.Fragment key={`conn:${node.connection.id}`}>{renderConnection(node.connection, {
        ...drag.binding({ kind: 'connection', id: node.connection.id, name: node.connection.name, ...(inGroup ? { ids: pickedOrder } : {}) }),
        onMove: () => { if (!movingIds.has(node.connection.id)) setMoveTarget({ ids: inGroup ? pickedOrder : [node.connection.id], folderId: node.connection.folderId }) },
      }, depth, picked.has(node.connection.id), () => togglePick(node.connection.id))}</React.Fragment>)
    })
    if (draftIndex === nodes.length) items.push(draftRow)
    return items
  }
  const dialogFolder = folderDialog ? folders.find(folder => folder.id === folderDialog.folderId) : undefined
  return <>
    <div style={{display:'flex',flexDirection:'column',flex:1,minHeight:0}}>
      <ConnectionTreeToolbar
        count={connections.length}
        searchControl={searchControl}
        expandedAll={everythingExpanded}
        onExpandAll={expandAll}
        onCollapseAll={collapseAll}
        onRefreshCatalog={onRefreshCatalog}
        onCollapse={onCollapse}
        onOpenBrowser={onOpenBrowser}
        onReturnDsh={onReturnDsh}
      />
      {searchNotice}
      {pickMode && <div className="db-tree-selection" role="toolbar" aria-label="批量操作">
        <label className="db-tree-selection-pick">
          <SelectionCheckbox
            checked={allPicked}
            indeterminate={somePicked && !allPicked}
            disabled={!allKeys.length}
            aria-label="全选"
            title="全选"
            onPointerDown={event => event.stopPropagation()}
            onChange={() => (allPicked ? clearPicks() : pickEverything())}
          />全选
        </label>
        <span className="db-tree-selection-count">已选 <b>{pickCount}</b> 项</span>
        {onDeleteMany && <button type="button" disabled={arranging || pickCount === 0} className="db-stop" onClick={() => {
          if (pickCount === 0) return
          const selection = { connections: [...pickedOrder], folders: folders.filter(folder => pickedFolders.has(folder.id)).map(folder => folder.id) }
          exitPickMode()
          onDeleteMany(selection)
        }}><Trash2 size={13} />删除</button>}
        <button type="button" onClick={exitPickMode}>取消</button>
      </div>}
      <div
        ref={rootRef}
        className={`db-object-tree db-conn-tree${pickMode ? ' is-picking' : ''}${drag.draggingId ? ' is-dragging' : ''}`}
        style={{minHeight:0,scrollbarGutter:'stable'}}
        data-drop-kind={drag.target?.kind}
        data-drop-id={drag.target && 'id' in drag.target ? drag.target.id : undefined}
        data-drop-position={drag.target && 'position' in drag.target ? drag.target.position : undefined}
        onMouseDown={event => { if (event.detail > 1) event.preventDefault() }}
        onClickCapture={event => {
          if (drag.consumeClick()) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          const target = event.target instanceof Element ? event.target : null
          // 复选框自己管选中：既不参与行选中/展开，也不清掉已有的多选集。
          if (target?.closest('[data-tree-pick]')) return
          const row = target?.closest<HTMLElement>('[data-tree-kind="connection"]')
          const id = row?.dataset.treeId
          const additive = pickMode && (event.ctrlKey || event.metaKey)
          const range = pickMode && event.shiftKey
          if (!id) {
            if (effectiveSelected.size) clearPicks()
            return
          }
          if (!additive && !range) {
            if (effectiveSelected.size) clearPicks()
            pickAnchor.current = id
            return
          }
          // 修饰键选中不激活连接：在捕获阶段拦掉行自身的点击。
          event.preventDefault()
          event.stopPropagation()
          if (range) {
            const from = visibleOrder.indexOf(pickAnchor.current || '')
            const to = visibleOrder.indexOf(id)
            if (from >= 0 && to >= 0) {
              const [start, end] = from <= to ? [from, to] : [to, from]
              const keys = visibleOrder.slice(start, end + 1).map(connectionPickKey)
              updateSelection(base => normalizeTreeSelection(toggleIds(base, keys, true), selectionRoots))
              return
            }
          }
          togglePickNode(connectionPickKey(id))
          pickAnchor.current = id
        }}
      >
        {renderNodes(outline, undefined, 0)}
        {drag.placement && <div
          className="db-tree-insert"
          data-tree-drop-line
          style={{ top: drag.placement.top - DRAG_INSERT_HEIGHT / 2, left: DROP_LINE_BASE + drag.placement.depth * DROP_LINE_INDENT }}
        ><span className="db-tree-insert-line" /></div>}
        {drag.draggingId && <div className="db-tree-root-drop" data-tree-root-drop>拖到此处移到根目录末尾</div>}
      </div>
      <div className="db-tree-footer" role="toolbar" aria-label="连接树操作">
        <button type="button" className={`db-tree-footer-btn is-multi-toggle${pickMode ? ' is-active' : ''}`} aria-label="多选" aria-pressed={pickMode} title={pickMode ? (pickCount ? `退出多选（已选 ${pickCount} 项）` : '退出多选') : '开启多选'} onClick={togglePickMode}><ListChecks size={13} strokeWidth={2} aria-hidden="true"/></button>
        <span className="db-tree-footer-sep" aria-hidden="true" />
        <button ref={toolsButtonRef} type="button" className={`db-tree-footer-btn is-tools-toggle${toolsOpen ? ' is-active' : ''}`} aria-label="小工具" aria-haspopup="menu" aria-expanded={toolsOpen} title="小工具" onClick={() => setToolsOpen(open => !open)}><Toolbox size={13} strokeWidth={2} aria-hidden="true"/></button>
        <div className="db-tree-footer-dock" role="group" aria-label="新建">
          <button type="button" className="db-tree-footer-dock-btn is-primary" aria-label="新建文件夹" title="新建文件夹（添加到根目录末尾）" onClick={() => beginCreate()}><Plus size={13} strokeWidth={2} aria-hidden="true"/><span>文件夹</span></button>
          <button type="button" className="db-tree-footer-dock-btn" aria-label="新建连接" title="新建连接（添加到根目录末尾）" onClick={() => beginCreateConnection()}><Plug size={13} strokeWidth={2} aria-hidden="true"/><span>连接</span></button>
        </div>
      </div>
    </div>
    {toolsOpen && <MenuSurface
      anchor={{ element: toolsButtonRef.current }}
      close={() => setToolsOpen(false)}
      label="小工具"
      className="db-connection-tools-menu"
      align="start"
      gap={18}
      placement="top"
      offsetX={-30}
    >
      <div className="db-connection-tools-head">小工具</div>
      <button type="button" className="db-connection-tools-item" onClick={() => { setToolsOpen(false); setFormatDialogOpen(true) }}>
        <span className="db-connection-tools-icon"><FileCheck size={14} strokeWidth={2} aria-hidden="true" /></span>
        <span className="db-connection-tools-copy"><strong>格式校验</strong><small>JSON · YAML · XML 等 5 种</small></span>
        <ChevronRight className="db-connection-tools-chevron" size={12} strokeWidth={2} aria-hidden="true" />
      </button>
    </MenuSurface>}
    {formatDialogOpen && <FormatCheckDialog close={() => { setFormatDialogOpen(false); requestAnimationFrame(() => toolsButtonRef.current?.focus({ preventScroll: true })) }} />}
    {drag.card && <div ref={drag.cardRef} className="db-tree-drag-card" data-drag-card>{drag.card.name}{drag.card.count ? <span className="db-tree-drag-count">{drag.card.count}</span> : null}</div>}
    {folderDialog && folderDialog.mode === 'rename' && <FolderNameDialog
      title={`重命名“${dialogFolder?.name || ''}”`}
      initial={dialogFolder?.name || ''}
      busy={arranging}
      close={() => setFolderDialog(undefined)}
      submit={name => {
        if (!dialogFolder) return
        setFolderDialog(undefined)
        try { void commit({ connections, folders: renameConnectionFolder(folders, dialogFolder.id, name) }) }
        catch { /* 名称非法时保持原结构 */ }
      }}
    />}
    {folderDialog?.mode === 'delete' && dialogFolder && <DialogFrame
      title={`删除文件夹“${dialogFolder.name}”？`}
      size="confirm"
      busy={arranging}
      close={() => setFolderDialog(undefined)}
      footer={<><Button onClick={() => setFolderDialog(undefined)}>取消</Button><Button variant="danger" disabled={arranging} onClick={() => { setFolderDialog(undefined); void commit(removeConnectionFolder(connections, folders, dialogFolder.id)) }}><Trash2 size={14} />删除文件夹</Button></>}
    ><p>其中的连接和子文件夹会移到上一级，连接本身不会被删除。</p></DialogFrame>}
    {moveTarget && <MoveToFolderDialog
      folders={folders}
      current={moveTarget.folderId}
      busy={arranging || moveTarget.ids.length === 1 && movingIds.has(moveTarget.ids[0])}
      close={() => setMoveTarget(undefined)}
      submit={folderId => {
        const target = moveTarget
        setMoveTarget(undefined)
        if ((folderId || '') === (target.folderId || '')) return
        const destination = folderId ? { kind: 'folder' as const, id: folderId } : { kind: 'root' as const }
        const next = target.ids.length > 1
          ? arrangementForDropMany(connections, folders, target.ids, destination)
          : arrangementForDrop(connections, folders, target.ids[0], destination)
        void commit(next, target.ids.length === 1 ? target.ids : undefined)
        setSelected(new Set())
      }}
    />}
  </>
}

function FolderNameDialog({ title, initial, busy, close, submit }: {
  title: string
  initial: string
  busy: boolean
  close(): void
  submit(name: string): void
}) {
  const [name, setName] = useState(initial)
  const trimmed = name.trim()
  const error = !trimmed ? '文件夹名称不能为空' : trimmed.length > CONNECTION_FOLDER_NAME_LIMIT ? `不能超过 ${CONNECTION_FOLDER_NAME_LIMIT} 个字符` : undefined
  return <DialogFrame
    title={title}
    size="form"
    close={close}
    busy={busy}
    onSubmit={event => { event.preventDefault(); if (!error) submit(trimmed) }}
    footer={<><Button onClick={close}>取消</Button><Button variant="primary" busy={busy} disabled={!!error} onClick={() => submit(trimmed)}>保存</Button></>}
  ><FormField label="文件夹名称" error={error} help={`已输入 ${trimmed.length} / ${CONNECTION_FOLDER_NAME_LIMIT} 个字符`}><input value={name} maxLength={CONNECTION_FOLDER_NAME_LIMIT} autoFocus onChange={event => setName(event.target.value)} /></FormField></DialogFrame>
}

function MoveToFolderDialog({ folders, current, busy, close, submit }: {
  folders: ConnectionFolder[]
  current?: string
  busy: boolean
  close(): void
  submit(folderId?: string): void
}) {
  const [selected, setSelected] = useState(current || '')
  const choices = useMemo(() => folderChoices(folders), [folders])
  return <DialogFrame
    title="移动到文件夹"
    size="form"
    close={close}
    busy={busy}
    footer={<><Button onClick={close}>取消</Button><Button variant="primary" busy={busy} onClick={() => submit(selected || undefined)}><FolderInput size={14} />移动</Button></>}
  ><div className="db-folder-choice-list" role="radiogroup" aria-label="目标文件夹">
      {choices.map(choice => <label key={choice.id || 'root'} className="db-folder-choice" data-depth={choice.depth} style={{ paddingLeft: CHOICE_BASE_PADDING + choice.depth * CHOICE_INDENT }}>
        <input type="radio" name="db-folder-choice" checked={selected === (choice.id || '')} onChange={() => setSelected(choice.id || '')} />
        <span>{choice.name}</span>
      </label>)}
    </div></DialogFrame>
}
