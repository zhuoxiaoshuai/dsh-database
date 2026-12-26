import {EmptyState} from '../parts/feedback/empty-state.tsx'
import {WorkbenchTooltips} from '../parts/overlay/tooltip.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleAlert, Check, Database, Info, Plus, Power, Trash2, X } from 'lucide-react'
import { WorkbenchShell } from './workbench-shell.tsx'
import { openWorkbenchWindow, returnWorkbenchToDsh } from './browser-window.ts'
import { ConnectionForm, type DiscoveredPrefill } from '../connection/connection-form.tsx'
import { ImportSourceDialog } from '../connection/import-source-dialog.tsx'
import { connectionBridge } from '../../connection-bridge.ts'
import { mergeSnapshotConnections, blendLiveConnection } from '../../schema/refresh.ts'
import { coerceVisibleSchemas, unavailableBridge, type Connection, type ConnectionFolder, type ConnectionStateReceipt, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
import { canReuseSavedLogin } from '../../../shared/connection-input.ts'
import { shortVersion } from '../../../shared/connection-test-text.ts'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import { createWorkspaceSync, type WorkspaceSync } from './workspace-sync.ts'
import { ensureDatabaseStyle } from '../../style-runtime.ts'
import { copyText } from '../parts/feedback/clipboard.ts'
import { useWorkbenchTheme } from '../parts/theme/use-workbench-theme.ts'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import {Button} from '../parts/controls/button.tsx'
import { connectionMoveFromArrangement, removeConnectionFolder } from './connection-tree-model.ts'
import { mergeRecentDialects, parseRecentDialects, pushRecentDialect, RECENT_DIALECTS_KEY } from './recent-dialects.ts'
import {AiGrantWatcher} from '../../ai-grant-watcher.tsx'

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

/** 新建连接选择页「最近使用过的」的本地历史键：记录真正用过（连上/打开/新建）的方言。 */
const readStoredRecentDialects = () => {
  try { return parseRecentDialects(window.localStorage.getItem(RECENT_DIALECTS_KEY)) } catch { return [] }
}

export function DatabaseWorkspace({ conversationId, visible = true, preview = false, windowMode = false, onActive, onDialogChange, bridge: bridgeOverride }: Props): React.ReactElement {
  ensureDatabaseStyle()
  const [connections, setConnections] = useState<Connection[]>([])
  const connectionsRef = useRef(connections); connectionsRef.current = connections
  /** 真实使用顺序（最近在前）；只存方言，最多 8 条，跨会话保留。 */
  const [usedDialects, setUsedDialects] = useState<Connection['dialect'][]>(readStoredRecentDialects)
  const markDialectUsed = useCallback((dialect: Connection['dialect']) => {
    setUsedDialects(previous => {
      const next = pushRecentDialect(previous, dialect)
      if (next === previous) return previous
      try { window.localStorage.setItem(RECENT_DIALECTS_KEY, JSON.stringify(next)) } catch { /* 历史只影响排序，写不进去也照常工作 */ }
      return next
    })
  }, [])
  /** 新建连接选择页的“最近使用过的”：先按真实使用历史，再补连接列表倒序，去重取前 4。 */
  const recentDialects = useMemo(() => mergeRecentDialects(usedDialects, connections), [usedDialects, connections])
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
  const [form, setForm] = useState<{ editing?: Connection; folderId?: string; prefill?: DiscoveredPrefill }>()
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
  /** 已发出连接请求、宿主回执/快照还没回来的连接（id → operationId）：本地先按“连接中”渲染。 */
  const [starting, setStarting] = useState<Record<string, string>>({})
  const startingRef = useRef(new Map<string, string>())
  const markStarting = (id: string, operationId: string) => {
    if (startingRef.current.get(id) === operationId) return
    startingRef.current.set(id, operationId)
    if (alive.current) setStarting(Object.fromEntries(startingRef.current))
  }
  const clearStarting = (id: string, operationId?: string) => {
    if (operationId && startingRef.current.get(id) !== operationId) return
    if (!startingRef.current.delete(id)) return
    if (alive.current) setStarting(Object.fromEntries(startingRef.current))
  }
  const startingIds = useMemo(() => new Set(Object.keys(starting)), [starting])
  const activeRef = useRef(activeId); activeRef.current = activeId
  // 用户刚点了连接/断开时本地还没有 running 快照，靠 busy 也要提速轮询，否则首次连接只能等 4 秒那一拍。
  const hasOperationsRef = useRef(false)
  hasOperationsRef.current = busy.size > 0 || connections.some(row => row.lifecycle?.status === 'queued' || row.lifecycle?.status === 'running')
  const toastRef = useRef<(text: string, kind: ToastKind) => void>(() => {})
  const [toast, setToast] = useState<WorkspaceToast>()
  const theme = useWorkbenchTheme()
  const dark = theme.dark
  // 是否支持保存密码由 Host 快照回答（Windows DPAPI 才为 true）；快照到达前保持「未知」，
  // 不按浏览器 UA 猜测，避免把 Windows 专用能力带到别的平台或被伪造的 UA 绕过。
  const [passwordStorage, setPasswordStorage] = useState<boolean | undefined>(undefined)
  const alive = useRef(true)
  const bridge = useMemo(() => bridgeOverride ?? connectionBridge(conversationId, unavailableBridge, preview, windowMode), [bridgeOverride, conversationId, preview, windowMode])
  const showToast = useCallback((text: string, kind: ToastKind) => {
    if (!text.trim()) { setToast(undefined); return }
    setToast({ text, kind })
  }, [])
  toastRef.current = showToast
  /** 工作台级页签保存：整份替换，页签与连接无关。 */
  const saveWorkbenchTabs = useCallback(async (input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }) => {
    lastTabSaveAt.current = Date.now()
    if (!bridge.saveWorkbenchTabs) return false
    try {
      const reply = await bridge.saveWorkbenchTabs(input)
      // 服务端裁剪后的结果作为下一轮恢复值；当前页签状态仍以工作台为准。
      workbenchTabsRef.current = reply.tabs
      setWorkbenchTabs(reply.tabs)
      setWorkbenchActiveTabId(reply.activeTabId)
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : '无法保存查询页签。', 'error')
      return false
    }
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
  const applySnapshotRef = useRef(applySnapshot)
  applySnapshotRef.current = applySnapshot
  const applyReceiptRef = useRef(applyReceipt)
  applyReceiptRef.current = applyReceipt
  const syncRef = useRef<WorkspaceSync | null>(null)
  useEffect(() => {
    const sync = createWorkspaceSync({
      bridge,
      alive: () => alive.current,
      mutation: () => mutationRef.current,
      applySnapshot: (snapshot, mode, mutation) => applySnapshotRef.current(snapshot, mode, mutation),
      applyReceipt: (id, receipt) => applyReceiptRef.current(id, receipt),
      hasOperations: () => hasOperationsRef.current,
      onError: error => toastRef.current(error instanceof Error ? error.message : '无法读取保存的数据库连接。', 'error'),
    })
    syncRef.current = sync
    return () => { sync.stop(); syncRef.current = null }
  }, [bridge])
  useEffect(() => {
    const sync = syncRef.current
    if (!visible) { sync?.stop(); return }
    sync?.start()
    const onVisible = () => { if (!document.hidden) sync?.pollNow() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { document.removeEventListener('visibilitychange', onVisible); sync?.stop() }
  }, [visible])
  useEffect(() => { onDialogChange?.(!!form || !!deleteTargets || !!disconnectTarget || importOpen) }, [form, deleteTargets, disconnectTarget, importOpen, onDialogChange])
  useEffect(() => {
    if (visible) return
    // 工作台被切走/收起时关闭本地弹框状态，避免隐藏面板里残留的弹框在再次可见时凭空复活。
    setForm(undefined)
    setImportOpen(false)
    setDeleteTargets(undefined)
    setDisconnectTarget(undefined)
  }, [visible])
  useEffect(() => { onActive?.(visible ? activeId : undefined) }, [activeId, visible, onActive])

  const active = connections.find(row => row.id === activeId)
  /** 动作完成后只标脏，由唯一调度器决定下一次拉取；不再直接发 workspace 请求。 */
  const reload = () => { syncRef.current?.markDirty() }
  const open = async (connection: Connection) => {
    if (connection.lifecycle?.status === 'queued' || connection.lifecycle?.status === 'running' || busyRef.current.has(connection.id) || startingRef.current.has(connection.id)) return
    if (!connection.live || connection.health === 'degraded') {
      if (canReuseSavedLogin(connection) && connection.settings && bridge.startConnection) {
        if (!beginBusy(connection.id)) return
        const operationId = crypto.randomUUID()
        markStarting(connection.id, operationId)
        try {
          const started = await bridge.startConnection({ ...connection.settings, password: '', useSavedPassword: true, rememberPassword: true }, operationId, connection.id)
          if (started.failure) {
            clearStarting(connection.id, operationId)
            showToast(started.failure, 'error')
            syncRef.current?.follow(started.connectionId)
          } else {
            applyStarted(started)
            markDialectUsed(connection.dialect)
            if (started.connection?.live) clearStarting(connection.id, operationId)
            else syncRef.current?.follow(started.connectionId, () => clearStarting(connection.id, operationId))
          }
        } catch (error) {
          clearStarting(connection.id, operationId)
          if (alive.current) showToast(error instanceof Error ? error.message : '无法连接。', 'error')
          void reloadConnection(connection.id)
        } finally { endBusy(connection.id) }
        return
      }
      setForm({ editing: connection }); return
    }
    rememberActive(connection.id)
    markDialectUsed(connection.dialect)
  }
  const cancel = async (id: string) => {
    const operation = connections.find(row => row.id === id)?.lifecycle
    const pendingStart = startingRef.current.get(id)
    const operationId = operation?.operationId ?? pendingStart
    if (!operationId || !bridge.cancelConnection) return
    // 发起连接的请求还占着 busy 时也允许取消；此时 busy 归 open() 收尾，不在这里提前释放。
    const alreadyBusy = busyRef.current.has(id)
    if (!alreadyBusy && !beginBusy(id)) return
    beginMutation()
    try {
      const receipt = await bridge.cancelConnection(id, operationId)
      if (alive.current && receipt) {
        applyReceipt(id, receipt)
        const status = receipt.connection?.lifecycle?.status
        if (status && status !== 'queued' && status !== 'running') clearStarting(id, operationId)
      }
    }
    catch (error) { if (alive.current) showToast(error instanceof Error ? error.message : '无法取消连接。', 'error') }
    finally { if (!alreadyBusy) endBusy(id) }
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
    showToast(copied ? '已复制导入命令，可粘贴到连接表单的「导入命令」解析填入。' : '复制失败，请检查剪贴板权限。', copied ? 'ok' : 'error')
  }
  /** 旧宿主没有首次落位能力时，建好后再单行归位；新宿主已在创建时归位，这里只核对并同步状态，不再发 move。 */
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
      if (state.connection.folderId === folderId) { applyReceipt(connectionId, state); return }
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
  const connected = async (connection: Connection, folderId?: string, editing = false) => {
    beginMutation()
    const placed = folderId ? { ...connection, folderId } : connection
    setConnections(rows => rows.some(row => row.id === placed.id) ? rows.map(row => row.id === placed.id ? blendLiveConnection(row, placed) : row) : [...rows, placed])
    setForm(undefined)
    if (connection.passwordWarning) showToast(connection.passwordWarning, 'info')
    else {
      const version = shortVersion(connection.version)
      showToast(editing ? `已更新连接 ${connection.name}${version ? ` · ${version}` : ''}` : `已加入连接列表 · 已连接 ${connection.name}${version ? ` · ${version}` : ''}`, 'ok')
    }
    markDialectUsed(connection.dialect)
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
    markDialectUsed(connection.dialect)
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
    <AiGrantWatcher visible={visible}/>
    {toast && <div
      className={`db-toast db-workspace-toast db-toast-${toast.kind}`}
      role={toast.kind === 'error' ? 'alert' : 'status'}
    >
      {toastIcon}
      <span>{toast.text}</span>
      <button type="button" className="db-toast-close db-icon-button" aria-label="关闭提示" onClick={() => setToast(undefined)}><X size={14} /></button>
    </div>}
    {connections.length ? <WorkbenchShell bridge={bridge} connection={active || connections[0]} connections={connections} folders={folders} tabs={workbenchTabs} activeTabId={workbenchActiveTabId} onSaveTabs={saveWorkbenchTabs} onArrange={arrange} onOpenBrowser={openInBrowser} onReturnDsh={returnToDsh} busyConnections={busy} startingConnections={startingIds} onPick={pick} onAdd={folderId => setForm({ folderId })} onEdit={id => {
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
    {form && <ConnectionForm bridge={bridge} editing={form.editing} folderId={form.editing ? undefined : form.folderId} prefill={form.prefill} passwordStorage={passwordStorage} recentDialects={recentDialects} onImport={() => { setForm(undefined); setImportOpen(true) }} onClose={() => setForm(undefined)} onConnected={connection => { void connected(connection, form.folderId, !!form.editing) }}     onStarted={started => {
      const folderId = form.editing ? undefined : form.folderId
      applyStarted(started)
      if (!started.failure) showToast(form.editing ? '已更新连接，正在重连…' : '已加入连接列表，正在连接…', 'ok')
      // 新宿主创建时已把新连接写入目标文件夹，此时无需任何本地改挂或二次 move。
      const needsPlacement = !!folderId && started.connection?.folderId !== folderId
      if (needsPlacement && started.connection) updateConnection({ ...started.connection, folderId })
      if (!started.connection) {
        if (!started.failure) markStarting(started.connectionId, started.operationId)
        syncRef.current?.follow(started.connectionId, () => {
          clearStarting(started.connectionId, started.operationId)
          if (folderId) void placeInFolder(started.connectionId, folderId).catch(error => showToast(error instanceof Error ? error.message : '无法读取连接状态。', 'error'))
        })
      }
      else if (needsPlacement) void placeInFolder(started.connectionId, folderId).catch(error => showToast(error instanceof Error ? error.message : '无法读取连接状态。', 'error'))
    }} />}
    {importOpen && <ImportSourceDialog bridge={bridge} onClose={() => setImportOpen(false)} onImported={() => { reload() }} onPrefill={prefill => { setImportOpen(false); setForm({ prefill }) }} />}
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
