import {EmptyState} from '../parts/feedback/empty-state.tsx'
import {WorkbenchTooltips} from '../parts/overlay/tooltip.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleAlert, Check, Database, Info, Plus, Power, Trash2, X } from 'lucide-react'
import { WorkbenchShell } from './workbench-shell.tsx'
import { openWorkbenchWindow, returnWorkbenchToDsh } from './browser-window.ts'
import { ConnectionForm } from '../connection/connection-form.tsx'
import { NavicatImportDialog } from '../connection/navicat-import.tsx'
import { connectionBridge } from '../../connection-bridge.ts'
import { mergeSnapshotConnections, blendLiveConnection } from '../../schema/refresh.ts'
import { coerceVisibleSchemas, unavailableBridge, type Connection, type ConnectionFolder, type ConnectionStateReceipt, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import { canReuseSavedLogin } from '../../../shared/connection-input.ts'
import { ensureDatabaseStyle } from '../../style-runtime.ts'
import { copyText } from '../parts/feedback/clipboard.ts'
import { useWorkbenchTheme } from '../parts/theme/use-workbench-theme.ts'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import {Button} from '../parts/controls/button.tsx'
import { connectionMoveFromArrangement, removeConnectionFolder } from './connection-tree-model.ts'

function ensureStyle(): void {
  // 样式注入已抽到 style-runtime，对话里的结果卡片也会调用同一份。
  ensureDatabaseStyle()
}

type ToastKind = 'error' | 'ok' | 'info'
type WorkspaceToast = { text: string; kind: ToastKind }

type Props = {
  conversationId: string
  visible?: boolean
  preview?: boolean
  /** 独立窗口页：工具栏显示「收回 DSH」而不是「在浏览器打开」。 */
  windowMode?: boolean
  onActive?(connectionId?: string): void
  onDialogChange?(open: boolean): void
  /** 侧边栏宿主传入的关闭面；弹出独立窗口后保留页签（收回可秒切），当前不再调用。 */
  onCloseSelf?(): void
  /** 测试接缝：传入时替代内部 connectionBridge；不传时行为与原来完全一致。 */
  bridge?: WorkspaceBridge
}

function ConfirmDialog({
  label, title, body, closeLabel, confirmLabel, confirmIcon, busy, danger = true, onCancel, onConfirm,
}: {
  label: string
  title: string
  body: string
  closeLabel: string
  confirmLabel: string
  confirmIcon: React.ReactNode
  busy: boolean
  danger?: boolean
  onCancel(): void
  onConfirm(): void
}): React.ReactElement {
  return <DialogFrame title={title} ariaLabel={label} closeLabel={closeLabel} size="confirm" close={onCancel} busy={busy} footer={<><Button disabled={busy} onClick={onCancel}>取消</Button><Button variant={danger ? 'danger' : 'primary'} disabled={busy} onClick={onConfirm}>{confirmIcon}{confirmLabel}</Button></>}><p>{body}</p></DialogFrame>
}

/** 批量删除确认框的三态文案：仅连接 / 仅文件夹 / 混合。 */
function deleteCopy(targets: { connections: Connection[]; folders: ConnectionFolder[] }): { title: string; body: string; confirmLabel: string } {
  const connections = targets.connections.length
  const folders = targets.folders.length
  const folderNote = '文件夹会被删除，其中的连接与子文件夹移到上一级，连接本身不会被删除。'
  if (!folders) {
    return {
      title: connections === 1 ? `删除“${targets.connections[0].name}”？` : `删除选中的 ${connections} 个连接？`,
      body: '只删除保存的连接配置。',
      confirmLabel: connections === 1 ? '删除连接' : `删除 ${connections} 条连接`,
    }
  }
  if (!connections) {
    return {
      title: folders === 1 ? `删除文件夹“${targets.folders[0].name}”？` : `删除选中的 ${folders} 个文件夹？`,
      body: folderNote,
      confirmLabel: folders === 1 ? '删除文件夹' : `删除 ${folders} 个文件夹`,
    }
  }
  return {
    title: `删除选中的 ${connections} 个连接与 ${folders} 个文件夹？`,
    body: `连接配置会被删除；${folderNote}`,
    confirmLabel: `删除 ${connections + folders} 项`,
  }
}

export function DatabaseWorkspace({ conversationId, visible = true, preview = false, windowMode = false, onActive, onDialogChange, bridge: bridgeOverride }: Props): React.ReactElement {
  ensureStyle()
  const [connections, setConnections] = useState<Connection[]>([])
  const connectionsRef = useRef(connections); connectionsRef.current = connections
  /** 新建连接选择页的“最近使用过的”：按连接列表倒序去重，最多 4 个类型。 */
  const recentDialects = useMemo(() => {
    const seen = new Set<Connection['dialect']>()
    const list: Connection['dialect'][] = []
    for (const row of [...connections].reverse()) {
      if (seen.has(row.dialect)) continue
      seen.add(row.dialect)
      list.push(row.dialect)
      if (list.length >= 4) break
    }
    return list
  }, [connections])
  const workbenchSaves = useRef(new Map<string, { revision: number; state: { confirmed?: ConnectionWorkbench; pending?: Promise<void> } }>())
  const workbenchRevision = useRef(0)
  const [folders, setFolders] = useState<ConnectionFolder[]>([])
  const [activeId, setActiveId] = useState<string>()
  /** 工作台级查询页签；undefined 表示布局快照还没到。 */
  const [workbenchTabs, setWorkbenchTabs] = useState<PersistedWorkbenchTab[]>()
  const workbenchTabsRef = useRef<PersistedWorkbenchTab[]>()
  /** 最近一次本地发起保存的时刻：用于区分「别的窗口改了」和「本地还没存」的竞态。 */
  const lastTabSaveAt = useRef(0)
  const [workbenchActiveTabId, setWorkbenchActiveTabId] = useState<string>()
  /** folderId：从这个文件夹里发起新建连接（建好后自动归位）。 */
  const [form, setForm] = useState<{ editing?: Connection; folderId?: string }>()
  const [importOpen, setImportOpen] = useState(false)
  /** 批量删除目标：连接与文件夹可同时存在。 */
  const [deleteTargets, setDeleteTargets] = useState<{ connections: Connection[]; folders: ConnectionFolder[] }>()
  const [disconnectTarget, setDisconnectTarget] = useState<Connection>()
  const revisionRef = useRef(0)
  const structureRevisionRef = useRef(0)
  const mutationRef = useRef(0)
  const advanceRevision = useCallback((revision?: number) => {
    if (typeof revision === 'number' && Number.isSafeInteger(revision)) revisionRef.current = Math.max(revisionRef.current, revision)
  }, [])
  const advanceStructureRevision = useCallback((revision?: number) => {
    if (typeof revision === 'number' && Number.isSafeInteger(revision)) structureRevisionRef.current = Math.max(structureRevisionRef.current, revision)
  }, [])
  const beginMutation = useCallback(() => { mutationRef.current++ }, [])
  /** 连续空快照计数：一次异常轮询不允许把整棵树（含目录缓存）卸载重建。 */
  const emptySnapshots = useRef(0)
  const [busy, setBusy] = useState<Set<string>>(() => new Set())
  const busyRef = useRef(new Set<string>())
  const beginBusy = (id: string) => { if (busyRef.current.has(id)) return false; busyRef.current.add(id); setBusy(new Set(busyRef.current)); return true }
  const endBusy = (id: string) => { busyRef.current.delete(id); if (alive.current) setBusy(new Set(busyRef.current)) }
  const activeRef = useRef(activeId); activeRef.current = activeId
  // 用户刚点了连接/断开时本地还没有 running 快照，靠 busy 也要提速轮询，否则首次连接只能等 4 秒那一拍。
  const hasOperations = busy.size > 0 || connections.some(row => row.lifecycle?.status === 'queued' || row.lifecycle?.status === 'running')
  const pollInflight = useRef(false)
  const [toast, setToast] = useState<WorkspaceToast>()
  const theme = useWorkbenchTheme()
  const dark = theme.dark
  const [passwordStorage, setPasswordStorage] = useState(() => typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent))
  const alive = useRef(true)
  const seeded = useRef(false)
  const bridge = useMemo(() => bridgeOverride ?? connectionBridge(conversationId, unavailableBridge, preview, windowMode), [bridgeOverride, conversationId, preview, windowMode])
  const showToast = useCallback((text: string, kind: ToastKind) => {
    if (!text.trim()) { setToast(undefined); return }
    setToast({ text, kind })
  }, [])
  /** 工作台级页签保存：整份替换，页签与连接无关。 */
  const saveWorkbenchTabs = useCallback((input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }) => {
    lastTabSaveAt.current = Date.now()
    void bridge.saveWorkbenchTabs?.(input).then(reply => {
      // 服务端裁剪后的结果作为下一轮恢复值；当前页签状态仍以工作台为准。
      workbenchTabsRef.current = reply.tabs
      setWorkbenchTabs(reply.tabs)
      setWorkbenchActiveTabId(reply.activeTabId)
    }).catch(error => showToast(error instanceof Error ? error.message : '无法保存查询页签。', 'error'))
  }, [bridge, showToast])
  const rememberActive = useCallback((id?: string) => {
    setActiveId(id)
    void bridge.activate?.(id).catch(error => {
      showToast(error instanceof Error ? error.message : '无法保存当前连接。', 'error')
    })
  }, [bridge, showToast])
  useEffect(() => () => { alive.current = false }, [])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(undefined), 5000)
    return () => window.clearTimeout(timer)
  }, [toast])
  const applySnapshot = useCallback((snapshot: { connections?: Connection[]; folders?: ConnectionFolder[]; passwordStorage?: boolean; lastActiveId?: string; revision?: number; structureRevision?: number; tabs?: PersistedWorkbenchTab[]; activeTabId?: string }, mode: 'full' | 'merge', requestMutation = mutationRef.current) => {
    if (requestMutation !== mutationRef.current) return
    if (typeof snapshot.revision === 'number' && snapshot.revision < revisionRef.current) return
    if (typeof snapshot.structureRevision === 'number' && snapshot.structureRevision < structureRevisionRef.current) return
    const listed = (Array.isArray(snapshot.connections) ? snapshot.connections : []).map(row => {
      if (!workbenchSaves.current.has(row.id)) return row
      const local = connectionsRef.current.find(item => item.id === row.id)
      return local ? { ...row, workbench: local.workbench } : row
    })
    setPasswordStorage(snapshot.passwordStorage !== false)
    advanceRevision(snapshot.revision)
    advanceStructureRevision(snapshot.structureRevision)
    setFolders(Array.isArray(snapshot.folders) ? snapshot.folders : [])
    setConnections(previous => {
      if (mode === 'full') { emptySnapshots.current = 0; return listed }
      const merged = mergeSnapshotConnections(previous, listed, emptySnapshots.current)
      emptySnapshots.current = merged.emptyStreak
      return merged.connections
    })
    setActiveId(previous => {
      const aliveId = previous && listed.some(row => row.id === previous)
      if (mode === 'merge' && aliveId) return previous
      if (snapshot.lastActiveId && listed.some(row => row.id === snapshot.lastActiveId)) return snapshot.lastActiveId
      return aliveId ? previous : listed[0]?.id
    })
    seeded.current = true
    // 工作台级查询页签：与连接无关，来自布局快照。
    // 合并快照可能比本地 500ms 待存内容更旧：只有本地刚存过（静默期已过）且服务端确实不同时才接受，
    // 这样既不闪回，也能跟上一个窗口的改动。
    const nextTabs = Array.isArray(snapshot.tabs) ? snapshot.tabs : []
    const tabsChanged = JSON.stringify(nextTabs) !== JSON.stringify(workbenchTabsRef.current || [])
    const quiet = Date.now() - lastTabSaveAt.current > 1500
    if (mode === 'full' || workbenchTabsRef.current === undefined || (tabsChanged && quiet)) {
      workbenchTabsRef.current = nextTabs
      setWorkbenchTabs(nextTabs)
      setWorkbenchActiveTabId(typeof snapshot.activeTabId === 'string' ? snapshot.activeTabId : undefined)
    }
  }, [advanceRevision, advanceStructureRevision])
  const updateConnection = useCallback((connection: Connection) => {
    setConnections(previous => previous.some(row => row.id === connection.id)
      ? previous.map(row => row.id === connection.id ? blendLiveConnection(row, connection) : row)
      : [...previous, connection])
    setActiveId(previous => previous || connection.id)
  }, [])
  const applyStarted = useCallback((started: { connection?: Connection; revision?: number; structureRevision?: number }) => {
    beginMutation()
    advanceRevision(started.revision)
    advanceStructureRevision(started.structureRevision)
    if (started.connection) updateConnection(started.connection)
  }, [advanceRevision, advanceStructureRevision, beginMutation, updateConnection])
  const applyReceipt = useCallback((id: string, receipt: ConnectionStateReceipt, removeMissing = false) => {
    advanceRevision(receipt.revision)
    advanceStructureRevision(receipt.structureRevision)
    if (receipt.connection) updateConnection(receipt.connection)
    else if (removeMissing) setConnections(previous => previous.filter(row => row.id !== id))
  }, [advanceRevision, advanceStructureRevision, updateConnection])
  const applyMoveReceipt = useCallback((id: string, receipt: ConnectionStateReceipt, beforeId?: string | null) => {
    applyReceipt(id, receipt)
    setConnections(previous => {
      const moved = receipt.connection
      if (!moved) return previous
      const rest = previous.filter(row => row.id !== id)
      const anchor = beforeId ? rest.findIndex(row => row.id === beforeId) : rest.length
      const next = [...rest]
      next.splice(anchor < 0 ? rest.length : anchor, 0, moved)
      return next
    })
  }, [applyReceipt])
  const reloadConnection = useCallback(async (id: string) => {
    const requestMutation = mutationRef.current
    try {
      const receipt = bridge.connectionState
        ? await bridge.connectionState(id)
        : await (async () => {
          const snapshot = await bridge.listWorkspace?.()
          return snapshot ? { connection:snapshot.connections.find(row => row.id === id), revision:snapshot.revision, structureRevision:snapshot.structureRevision } : undefined
        })()
      if (alive.current && requestMutation === mutationRef.current && receipt) applyReceipt(id, receipt, true)
    } catch { /* the next scoped poll retries without resetting the tree */ }
  }, [applyReceipt, bridge])
  /**
   * 连接操作落地很快（Redis 常在 300ms 内），但连接列表只靠轮询刷新。
   * 用户自己发起后在此快速跟几次，避免「宿主已经连上、界面还在转圈」的体感延迟。
   */
  const followConnection = useCallback(async (id: string): Promise<void> => {
    if (!bridge.listWorkspace) return
    const deadline = Date.now() + 8000
    while (alive.current && Date.now() < deadline) {
      const requestMutation = mutationRef.current
      let receipt: ConnectionStateReceipt
      try {
        receipt = bridge.connectionState
          ? await bridge.connectionState(id)
          : await (async () => {
            const snapshot = await bridge.listWorkspace!()
            return { connection:snapshot.connections.find(item => item.id === id), revision:snapshot.revision }
          })()
      } catch { return }
      if (!alive.current) return
      const row = receipt.connection
      if (requestMutation === mutationRef.current) applyReceipt(id, receipt)
      const status = row?.lifecycle?.status
      if (row?.live || status === 'succeeded' || status === 'failed' || status === 'cancelled') return
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }, [applyReceipt, bridge])
  useEffect(() => {
    if (!visible || seeded.current) return
    let current = true
    const load = async () => {
      if (!bridge.listWorkspace) return
      let last: unknown
      const requestMutation = mutationRef.current
      for (let attempt = 0; attempt < 8 && current; attempt++) {
        try {
          const snapshot = await bridge.listWorkspace()
          if (!current) return
          applySnapshot(snapshot, 'full', requestMutation)
          return
        } catch (error) {
          last = error
          await new Promise(resolve => setTimeout(resolve, 250))
        }
      }
      if (current) showToast(last instanceof Error ? last.message : '无法读取保存的数据库连接。', 'error')
    }
    void load()
    return () => { current = false }
  }, [applySnapshot, bridge, showToast, visible])
  useEffect(() => {
    if (!visible || !bridge.listWorkspace) return
    let current = true
    const poll = async () => {
      if (document.hidden || pollInflight.current) return
      pollInflight.current = true
      const requestMutation = mutationRef.current
      try {
        const snapshot = await bridge.listWorkspace!()
        if (!current) return
        if (typeof snapshot.revision === 'number' && snapshot.revision === revisionRef.current) return
        applySnapshot(snapshot, 'merge', requestMutation)
      } catch { /* keep current UI; next poll retries */ }
      finally { pollInflight.current = false }
    }
    const timer = window.setInterval(() => { void poll() }, hasOperations ? 400 : 4000)
    const onVisible = () => { if (!document.hidden) void poll() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { current = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [applySnapshot, bridge, visible, hasOperations])
  useEffect(() => { onDialogChange?.(!!form || !!deleteTargets || !!disconnectTarget || importOpen) }, [form, deleteTargets, disconnectTarget, importOpen, onDialogChange])
  useEffect(() => { onActive?.(visible ? activeId : undefined) }, [activeId, visible, onActive])

  const active = connections.find(row => row.id === activeId)
  const reload = async () => {
    const requestMutation = mutationRef.current
    const snapshot = await bridge.listWorkspace?.()
    if (alive.current && snapshot) applySnapshot(snapshot, 'merge', requestMutation)
  }
  const open = async (connection: Connection) => {
    if (connection.lifecycle?.status === 'queued' || connection.lifecycle?.status === 'running' || busyRef.current.has(connection.id)) return
    if (!connection.live || connection.health === 'degraded') {
      if (canReuseSavedLogin(connection) && connection.settings && bridge.startConnection) {
        if (!beginBusy(connection.id)) return
        try {
          const started = await bridge.startConnection({ ...connection.settings, password: '', useSavedPassword: true, rememberPassword: true }, crypto.randomUUID(), connection.id)
          if (started.failure) showToast(started.failure, 'error')
          else applyStarted(started)
          await followConnection(started.connectionId)
        } catch (error) { if (alive.current) showToast(error instanceof Error ? error.message : '无法连接。', 'error') }
        finally { endBusy(connection.id) }
        return
      }
      setForm({ editing: connection }); return
    }
    rememberActive(connection.id)
  }
  const cancel = async (id: string) => {
    const operation = connections.find(row => row.id === id)?.lifecycle
    if (!operation || !bridge.cancelConnection || !beginBusy(id)) return
    beginMutation()
    try {
      const receipt = await bridge.cancelConnection(id, operation.operationId)
      if (alive.current && receipt) applyReceipt(id, receipt)
    }
    catch (error) { if (alive.current) showToast(error instanceof Error ? error.message : '无法取消连接。', 'error') }
    finally { endBusy(id) }
  }
  const recovery = async (id:string,resume:boolean) => {
    const action=resume?bridge.resumeRecovery:bridge.stopRecovery
    if(!action||!beginBusy(id))return
    beginMutation()
    try {
      const receipt = await action(id)
      if (alive.current && receipt) applyReceipt(id, receipt)
    }
    catch(error){if(alive.current)showToast(error instanceof Error?error.message:'无法更改自动恢复。','error')}
    finally {endBusy(id)}
  }
  const disconnectShared = async () => {
    if (!disconnectTarget || !bridge.disconnectConnection || busyRef.current.has(disconnectTarget.id) || !beginBusy(disconnectTarget.id)) return
    const target = disconnectTarget
    setToast(undefined); setToast(undefined)
    beginMutation()
    try {
      const receipt = await bridge.disconnectConnection(target.id)
      if (!alive.current) return
      if (receipt) applyReceipt(target.id, receipt)
      setDisconnectTarget(undefined)
      showToast(`已断开共享登录 ${disconnectTarget.name}，所有对话都需要重新登录后才能查询。`, 'ok')
    } catch (error) { if (alive.current) showToast(error instanceof Error ? error.message : '无法断开连接。', 'error') }
    finally { endBusy(target.id) }
  }
  const remove = async () => {
    const targets = deleteTargets
    if (!targets || (!targets.connections.length && !targets.folders.length)) return
    if (targets.connections.length && !bridge.removeConnection) { showToast('当前版本不支持删除连接。', 'error'); return }
    if (targets.connections.some(target => busyRef.current.has(target.id))) return
    for (const target of targets.connections) {
      if (!await allowNavigation({ connectionId: target.id }, 'delete-connection')) return
    }
    setToast(undefined)
    const removed = new Set<string>()
    for (const target of targets.connections) { beginBusy(target.id); beginMutation() }
    try {
      // 先删文件夹（其中的连接与子文件夹上移到上一级），再顺序删连接。
      // 反序会让 organize 携带已删连接的 folderId，服务端严格校验会整批拒绝。
      if (targets.folders.length) {
        let next = { connections, folders }
        for (const folder of targets.folders) next = removeConnectionFolder(next.connections, next.folders, folder.id)
        if (!await arrange(next.connections, next.folders)) return
      }
      for (const target of targets.connections) {
        const receipt = await bridge.removeConnection!(target.id)
        removed.add(target.id)
        if (alive.current && receipt) applyReceipt(target.id, receipt, true)
      }
      if (!alive.current) return
      setDeleteTargets(undefined)
      if (activeRef.current && removed.has(activeRef.current)) rememberActive(connections.find(row => !removed.has(row.id))?.id)
    } catch (error) { if (alive.current) showToast(error instanceof Error ? error.message : '无法删除连接。', 'error') }
    finally { for (const target of targets.connections) endBusy(target.id) }
  }
  const copy = async (command: string) => {
    setToast(undefined)
    const copied = await copyText(command)
    if (!alive.current) return
    showToast(copied ? '已复制连接命令，可粘贴到连接表单的「连接命令或连接串」解析填入。' : '复制失败，请检查剪贴板权限。', copied ? 'ok' : 'error')
  }
  /** 新建表单不带 folderId，建好后只提交这一行的归位变化。 */
  const placeInFolder = async (connectionId: string, folderId?: string) => {
    if (!folderId || !bridge.moveConnection || !folders.some(folder => folder.id === folderId)) return
    try {
      const state = bridge.connectionState
        ? await bridge.connectionState(connectionId)
        : await (async () => {
          const snapshot = await bridge.listWorkspace?.()
          return snapshot ? { connection:snapshot.connections.find(row => row.id === connectionId), revision:snapshot.revision, structureRevision:snapshot.structureRevision } : undefined
        })()
      if (!alive.current || !state?.connection) return
      if (typeof state.structureRevision !== 'number' || !Number.isSafeInteger(state.structureRevision)) throw new Error('连接树版本缺失，请刷新后重试。')
      advanceStructureRevision(state.structureRevision)
      const moved = await bridge.moveConnection({ id: connectionId, revision: structureRevisionRef.current, beforeId: null, folderId })
      if (!alive.current) return
      applyMoveReceipt(connectionId, moved, null)
    } catch (error) {
      if (alive.current) {
        void reloadConnection(connectionId)
        showToast(error instanceof Error ? error.message : '无法把连接放入文件夹。', 'error')
      }
    }
  }
  const connected = async (connection: Connection, folderId?: string) => {
    beginMutation()
    const placed = folderId ? { ...connection, folderId } : connection
    setConnections(rows => rows.some(row => row.id === placed.id) ? rows.map(row => row.id === placed.id ? blendLiveConnection(row, placed) : row) : [...rows, placed])
    setForm(undefined)
    if (connection.passwordWarning) showToast(connection.passwordWarning, 'info')
    else showToast(`已连接 ${connection.name} · ${connection.version}`, 'ok')
    await placeInFolder(connection.id, folderId)
  }
  const patchWorkbench = useCallback((id: string, patch: ConnectionWorkbench) => {
    const next: ConnectionWorkbench = { ...patch }
    if (patch.visibleSchemas !== undefined) next.visibleSchemas = coerceVisibleSchemas(patch.visibleSchemas)
    const revision = ++workbenchRevision.current
    const prior = workbenchSaves.current.get(id)
    const state = prior?.state || { confirmed: connectionsRef.current.find(row => row.id === id)?.workbench }
    const save = async () => {
      let saved: ConnectionWorkbench
      try { saved = await bridge.saveWorkbench!(id, next) }
      catch (error) {
        if (workbenchSaves.current.get(id)?.revision !== revision) return
        workbenchSaves.current.delete(id)
        if (!alive.current) return
        setConnections(rows => rows.map(row => row.id === id ? { ...row, workbench: state.confirmed } : row))
        showToast(error instanceof Error ? error.message : '无法保存工作台设置。', 'error')
        return
      }
      state.confirmed = { ...state.confirmed, ...saved }
      if (workbenchSaves.current.get(id)?.revision !== revision || !alive.current) return
      workbenchSaves.current.delete(id)
      setConnections(rows => rows.map(row => row.id === id ? { ...row, workbench: state.confirmed } : row))
    }
    const pending = (state.pending || Promise.resolve()).then(save, save)
    state.pending = pending
    workbenchSaves.current.set(id, { revision, state })
    beginMutation()
    setConnections(rows => rows.map(row => {
      if (row.id !== id) return row
      const workbench = { ...row.workbench, ...next }
      return { ...row, workbench }
    }))
    if (!bridge.saveWorkbench) { workbenchSaves.current.delete(id); return }
    void pending
  }, [bridge, showToast, beginMutation])
  /** 整理文件夹/排序：先乐观更新，再按服务端快照校准；失败回滚并提示。 */
  const arrange = async (nextConnections: Connection[], nextFolders: ConnectionFolder[], localIds?: readonly string[]): Promise<boolean> => {
    if (localIds?.length === 1) {
      if (!bridge.moveConnection) { showToast('当前版本不支持单连接移动。', 'error'); return false }
      const id = localIds[0]
      const input = connectionMoveFromArrangement(connections, nextConnections, id, structureRevisionRef.current)
      if (!input) return false
      const moved = nextConnections.find(row => row.id === id)!
      beginMutation()
      setConnections(rows => rows.map(row => row.id === id ? moved : row))
      try {
        const receipt = await bridge.moveConnection(input)
        if (!alive.current) return true
        applyMoveReceipt(id, receipt, input.beforeId)
        return true
      } catch (error) {
        if (!alive.current) return true
        showToast(error instanceof Error ? error.message : '移动连接失败。', 'error')
        void reloadConnection(id)
        return false
      }
    }
    if (!bridge.organizeWorkspace) { showToast('当前版本不支持整理文件夹。', 'error'); return false }
    const previousConnections = connections
    const previousFolders = folders
    beginMutation()
    setConnections(nextConnections)
    setFolders(nextFolders)
    try {
      const snapshot = await bridge.organizeWorkspace({
        folders: nextFolders,
        connections: nextConnections.map(row => ({ id: row.id, ...(row.folderId ? { folderId: row.folderId } : {}) })),
      })
      if (!alive.current) return true
      applySnapshot(snapshot, 'merge')
      return true
    } catch (error) {
      if (!alive.current) return true
      setConnections(previousConnections)
      setFolders(previousFolders)
      showToast(error instanceof Error ? error.message : '整理连接失败。', 'error')
      void reload()
      return false
    }
  }
  const pick = async (id: string) => {
    const connection = connections.find(row => row.id === id)
    if (!connection) return false
    // Switching retains drafts and running work.
    rememberActive(connection.id)
    return true
  }
  const toastIcon = toast?.kind === 'error' ? <CircleAlert size={16} /> : toast?.kind === 'ok' ? <Check size={15} /> : <Info size={15} />
  const reportUnavailable = (text: string, connectionId?: string) => {
    showToast(text, 'error')
    if (connectionId) void reloadConnection(connectionId)
  }
  // 「在浏览器打开」：同源新页签（浏览器版 DSH）或宿主拉起系统浏览器（Desktop），
  // 打开的是宿主伺服的完整工作台，与侧边栏共享同一个连接服务；确认后关闭侧边栏页签完成「搬家」。
  const openInBrowser = preview || windowMode ? undefined : () => {
    void (async () => {
      try {
        await openWorkbenchWindow(conversationId)
      } catch (error) {
        showToast(error instanceof Error ? error.message : '无法打开浏览器工作台。', 'error')
      }
      // 弹出后保留侧栏页签：收回时 revealIfOpened 直接切回，省一次整页重建。
    })()
  }
  // 「收回 DSH」：窗口页把工作台搬回侧边栏；系统浏览器通常不允许脚本关闭标签页，
  // 关不掉时留在页面上提示用户手动关闭。
  const returnToDsh = windowMode ? () => {
    void (async () => {
      try {
        await returnWorkbenchToDsh(conversationId)
        showToast('已收回 DSH，可以关闭此标签页。', 'ok')
      } catch (error) {
        showToast(error instanceof Error ? error.message : '无法收回 DSH。', 'error')
      }
    })()
  } : undefined

  return <div className={`db-workbench ${dark ? 'db-dark' : ''}`} {...theme.attributes} data-conversation={conversationId} style={{ ...theme.style, height: '100%', containerType: 'inline-size' }}>
    <WorkbenchTooltips/>
    {toast && <div
      className={`db-toast db-workspace-toast db-toast-${toast.kind}`}
      role={toast.kind === 'error' ? 'alert' : 'status'}
    >
      {toastIcon}
      <span>{toast.text}</span>
      <button type="button" className="db-toast-close db-icon-button" aria-label="关闭提示" onClick={() => setToast(undefined)}><X size={14} /></button>
    </div>}
    {connections.length ? <WorkbenchShell bridge={bridge} connection={active || connections[0]} connections={connections} folders={folders} tabs={workbenchTabs} activeTabId={workbenchActiveTabId} onSaveTabs={saveWorkbenchTabs} onArrange={arrange} onOpenBrowser={openInBrowser} onReturnDsh={returnToDsh} busyConnections={busy} onPick={pick} onAdd={folderId => setForm({ folderId })} onEdit={id => {
      const target = connections.find(row => row.id === id) || active || connections[0]
      if (target) setForm({ editing: target })
    }} onCopy={command => { void copy(command) }} onConnect={id => {
      const target = connections.find(row => row.id === id)
      if (target) void open(target)
    }} onRecovery={(id,resume)=>{void recovery(id,resume)}} onCancelConnect={id => { void cancel(id) }} onDisconnect={id => {
      const target = connections.find(row => row.id === id)
      if (target && (target.live || target.desiredState === 'online')) setDisconnectTarget(target)
    }} onDelete={id => {
      const target = connections.find(row => row.id === id)
      if (target) setDeleteTargets({ connections: [target], folders: [] })
    }} onDeleteMany={selection => {
      const connectionIds = new Set(selection.connections)
      const folderIds = new Set(selection.folders)
      const targets = { connections: connections.filter(row => connectionIds.has(row.id)), folders: folders.filter(folder => folderIds.has(folder.id)) }
      if (targets.connections.length || targets.folders.length) setDeleteTargets(targets)
    }} onVisibleSchemas={async (id, visibleSchemas) => {
      if (!bridge.saveVisibleSchemas) throw new Error('当前版本不支持保存过滤设置。')
      beginMutation()
      const receipt = await bridge.saveVisibleSchemas(id, visibleSchemas)
      if (alive.current) applyReceipt(id, receipt)
    }} onUnavailable={reportUnavailable} onWorkbench={(id, patch) => patchWorkbench(id, patch)} />
      : <EmptyState align="center" title="选择或添加数据库连接" icon={<Database size={24}/>} action={<button className="db-primary" onClick={()=>setForm({})}><Plus size={15}/>添加连接</button>}>连接登录在工作区共享，可在不同对话中使用。</EmptyState>}
    {form && <ConnectionForm bridge={bridge} editing={form.editing} passwordStorage={passwordStorage} recentDialects={recentDialects} onImport={() => { setForm(undefined); setImportOpen(true) }} onClose={() => setForm(undefined)} onConnected={connection => { void connected(connection, form.folderId) }}     onStarted={started => {
      const folderId = form.folderId
      applyStarted(started)
      if (folderId && started.connection) updateConnection({ ...started.connection, folderId })
      void (started.connection ? Promise.resolve() : followConnection(started.connectionId))
        .then(() => folderId ? placeInFolder(started.connectionId, folderId) : undefined)
        .catch(error => showToast(error instanceof Error ? error.message : '无法读取连接状态。', 'error'))
    }} />}
    {importOpen && <NavicatImportDialog bridge={bridge} onClose={() => setImportOpen(false)} onImported={() => { void reload().catch(error => showToast(error instanceof Error ? error.message : '无法读取连接状态。', 'error')) }} />}
    {disconnectTarget && <ConfirmDialog
      label="断开共享连接"
      title={`断开“${disconnectTarget.name}”的共享登录？`}
      body="这会关闭工作区里所有对话正在使用的这次登录。"
      closeLabel="取消断开"
      confirmLabel="断开共享连接"
      confirmIcon={<Power size={14} />}
      busy={busy.has(disconnectTarget.id)}
      onCancel={() => setDisconnectTarget(undefined)}
      onConfirm={() => void disconnectShared()}
    />}
    {deleteTargets && (deleteTargets.connections.length > 0 || deleteTargets.folders.length > 0) ? <ConfirmDialog
      label="删除选中项"
      title={deleteCopy(deleteTargets).title}
      body={deleteCopy(deleteTargets).body}
      closeLabel="取消删除"
      confirmLabel={deleteCopy(deleteTargets).confirmLabel}
      confirmIcon={<Trash2 size={14} />}
      busy={deleteTargets.connections.some(target => busy.has(target.id))}
      onCancel={() => setDeleteTargets(undefined)}
      onConfirm={() => void remove()}
    /> : undefined}
  </div>
}
