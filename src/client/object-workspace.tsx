import {ResourceHeading} from './workspace/parts/layout/resource-list.tsx'
import {TabBackButton} from './workspace/tab-back.tsx'
import {useTabMemory,useTabUsage,useTabVisible} from './workspace/tab-host.tsx'
import {MenuSurface} from './workspace/parts/overlay/menu.tsx'
import type {MenuAnchor} from './workspace/parts/overlay/floating-surface.tsx'
import {copyText} from './workspace/parts/feedback/clipboard.ts'
import {Check, ChevronLeft, ChevronRight, CircleSlash, Copy, LoaderCircle, Pencil, Quote, RefreshCw, RotateCcw, Table2, X} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { isBinaryCell, type DataGridHandle, type GridBatchEdit } from './data-grid.tsx'
import { UnknownGridNotice } from './sql/unknown-grid-notice.tsx'
import { QueryResultFrame } from './workspace/parts/layout/query-result-frame.tsx'
import { ObjectFilterBar, type ObjectFilterColumn } from './object-filter-bar.tsx'
import { filterableColumns, toBrowseFilters, type BrowseFilter, type ObjectFilterCondition } from '../shared/object-filters.ts'
import { QueryResultGrid } from './query-result-grid.tsx'
import { ResultRowDeleteButton } from './row-delete-button.tsx'
import { ConfirmWriteDialog } from './confirm-write-dialog.tsx'
import { executeDmlBatch, executeDmlOp } from './execute-dml.ts'
import { useGridSave } from './sql/use-grid-save.ts'
import { environmentLabel, isCatalogView, canManualWrite, normalizeEnvironment, supportsTableStats, type CatalogResult, type Connection, type Result, type WorkspaceBridge } from '../shared/workbench.ts'
import { resolvePrimaryKeys } from '../shared/primary-keys.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { DdlPreviewReceipt } from '../shared/maintenance-contract.ts'
import { structureExecuteOutcome } from '../shared/structure-outcome.ts'
import { SqlDumpDialog } from './sql-dump-dialog.tsx'
import { tableDefinitionReason, tableDefinitionText } from './table-definition.ts'
import { downloadBlob } from './workspace/parts/feedback/download.ts'
import { gridDraftOperations, commitCellChange, rowKey as gridRowKey, rowObject, selectedCellValue as gridSelectedCellValue } from './editable-grid-state.ts'
import { ResultExportButtons } from './results.tsx'
import { compileStructureDraft, createStructureDraft, structureChanges, type CompiledChange, type StructureDraft } from './table-structure-draft.ts'
import { StructureConstraintsPane, StructureDdlView, StructureFieldsPane, StructureIndexesPane, StructurePreviewPane, StructureSubmitDialog, TableCommentPane, type StructureOutcome, type StructureSub } from './table-structure-inline.tsx'
import { TableInformation } from './table-information.tsx'
import { CsvImportDialog } from './csv-import-dialog.tsx'
import { batchSizeFor, type CsvImportColumn } from './csv-import.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { clientWorkspaceDescriptor } from '../shared/data-sources/registry.ts'
import { type MaintenanceCapability } from '../shared/maintenance-capability.ts'
import { unavailableMaintenanceCapability } from '../shared/maintenance-capability.mjs'
import { isGeneratedColumn } from '../shared/column-write-policy.mjs'
import { DEFAULT_QUERY_PAGE_SIZE } from '../shared/limits.ts'
import { useNavigationGuard } from './workspace/parts/navigation-guard.ts'
import { useWorkbenchConfirm } from './workspace/parts/overlay/confirm.tsx'

/** 对象页的页签内记忆（子页签、面板尺寸）按「连接 + 库 + 表」分区：不同连接的同名表不能共用一份。 */
export const objectWorkspaceMemoryKey = (connectionId: string, schema: string, table: string) => 'object:' + JSON.stringify([connectionId, schema, table])

/** 对象页子页签：数据 / 字段 / 索引 / 约束 / 表注释 / 变更预览。表结构编辑在详情页内联完成。 */
export type ObjectSub = StructureSub

export function ObjectWorkspace({
  bridge, connection, schema, table, isView, sub, cache, active = true, onSub, onStatus, onDirty, navigationId, initialDetail,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  table: string
  isView: boolean
  sub: ObjectSub
  cache?: SchemaCache
  active?: boolean
  onSub(sub: ObjectSub): void
  onStatus(status: { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }): void
  onDirty?(dirty: boolean): void
  navigationId?: string
  /** 兼容旧页签：`ddl` 子页签映射到数据页时自动展开右侧建表语句。 */
  initialDetail?: 'detail' | 'ddl'
}) {
  const workspaceVisible=useTabVisible();active=active&&workspaceVisible
  const memory=useTabMemory<{identity:string}>(objectWorkspaceMemoryKey(connection.id, schema, table))
  const [conditions, setConditions] = useState<ObjectFilterCondition[]>([])
  const [sqlMode, setSqlMode] = useState(false)
  const [filterSqlDraft, setFilterSqlDraft] = useState('')
  const [applied, setApplied] = useState({ filters: [] as BrowseFilter[], filterSql: '', sortField: '', sortOrder: null as 'ASC' | 'DESC' | null, page: 1 })
  const [result, setResult] = useState<Result>()
  const [detail, setDetail] = useState<CatalogResult>()
  const catalogView = (cache?.tablesSnapshot(connection, schema) || []).some(item => item.name.toLowerCase() === table.toLowerCase() && (item.kind === 'view' || isCatalogView(item.record.kind)))
  const viewOnly = isView || catalogView || isCatalogView(detail?.kind)
  // 视图是否可写交给宿主/数据库判定（可更新视图允许编辑），这里只按环境判断权限。
  const writable = canManualWrite(connection.environment)
  // 表结构维护：仅 SQL、SIT/UAT 可写环境、非视图且数据源支持结构变更时可进入
  const canMaintainStructure = writable && !viewOnly && !!bridge.maintenance
    && clientWorkspaceDescriptor(connection.dialect).family === 'sql'
    && dialectCapabilities(connection.dialect).supportsStructureMaintenance !== false
  const canEditTableComment = canMaintainStructure && dialectCapabilities(connection.dialect).supportsTableComment !== false
  const [busy, setBusy] = useState(false)
  const [metaBusy, setMetaBusy] = useState(false)
  const [error, setError] = useState('')
  const [metaError, setMetaError] = useState('')
  const [hint, setHint] = useState('')
  const [fieldMenu,setFieldMenu]=useState<MenuAnchor&{name:string}>()
  const [maintenanceReason, setMaintenanceReason] = useState('')
  const [capabilityBusy, setCapabilityBusy] = useState(false)
  const [capability, setCapability] = useState<MaintenanceCapability>()
  const [structureEditing, setStructureEditing] = useState(false)
  const [structurePreparing, setStructurePreparing] = useState(false)
  const [structureDraft, setStructureDraft] = useState<StructureDraft>()
  const [structureActionError, setStructureActionError] = useState('')
  const [structureOutcome, setStructureOutcome] = useState<StructureOutcome>()
  const [structurePreview, setStructurePreview] = useState<{ receipt: DdlPreviewReceipt; changes: CompiledChange[] }>()
  const [structurePreviewBusy, setStructurePreviewBusy] = useState(false)
  const [structurePreviewError, setStructurePreviewError] = useState('')
  const [structureExecuting, setStructureExecuting] = useState(false)
    const [structureSubmitOpen, setStructureSubmitOpen] = useState(false)
  const structurePreviewId = useRef<string>()
  const structurePreviewSequence = useRef(0)
  const structureExecutingRef = useRef(false)
  const [tableCommentValue, setTableCommentValue] = useState('')
  const [tableCommentReason, setTableCommentReason] = useState('')
  const [tableCommentBusy, setTableCommentBusy] = useState(false)
  const tableCommentIdentity = useRef<string>()
  const tableCommentSequence = useRef(0)
  const [detailPanelOpen, setDetailPanelOpen] = useState(initialDetail === 'ddl')
  const [detailPanelTab, setDetailPanelTab] = useState<'detail' | 'ddl'>(initialDetail === 'ddl' ? 'ddl' : 'detail')
  const initialDetailRef = useRef(initialDetail)
  const [, bumpCache] = useState(0)
  const [definition, setDefinition] = useState<CatalogResult>()
  const [definitionBusy, setDefinitionBusy] = useState(false)
  const [definitionError, setDefinitionError] = useState('')
  const definitionIdentity = useRef<string>()
  const [csvOpen, setCsvOpen] = useState(false)
  const [dumpOpen, setDumpOpen] = useState(false)
  const capabilities = useMemo(() => dialectCapabilities(connection.dialect), [connection.dialect])

  const [changed, setChangedState] = useState<Record<string, Record<string, string | null>>>({})
  const [draftRows, setDraftRowsState] = useState<{ id: string; values: Record<string, string | null> }[]>([])
  // 页脚「保存」可能在单元格尚未失焦时点击：游标提交必须同步可读，不能等 React 下一次渲染。
  const changedRef = useRef(changed), draftRowsRef = useRef(draftRows)
  const setChanged = (next: Record<string, Record<string, string | null>>) => { changedRef.current = next; setChangedState(next) }
  const updateChanged = (updater: (current: typeof changed) => typeof changed) => setChanged(updater(changedRef.current))
  const setDraftRows = (next: typeof draftRows) => { draftRowsRef.current = next; setDraftRowsState(next) }
  const updateDraftRows = (updater: (current: typeof draftRows) => typeof draftRows) => setDraftRows(updater(draftRowsRef.current))
  const [selected, setSelected] = useState<{ row: number; col: number }>()
  const [editing, setEditing] = useState<{ row: number; col: number }>()
  // 编辑框里已改但还没提交的值：让页脚保存/撤销在输入过程中就可用，不必先点出单元格。
  const [editingDirty, setEditingDirty] = useState(false)
  const running = useRef<AbortController | null>(null)
  const requestSequence = useRef(0)
  // Visibility changes do not change the owner of a result or an in-flight read.
  const viewIdentity = JSON.stringify([connection.id, connection.generation, schema, table])
  const loadIdentity=JSON.stringify([connection.id,schema,table])
  useTabUsage(result,busy,Object.keys(changed).length>0||draftRows.length>0)
  const autoLoadIdentity = useRef<string|undefined>(memory.value?.identity)
  const viewRef = useRef(viewIdentity)
  const viewEpoch = useRef(0)
  const mounted = useRef(true)
  const resultEpoch = useRef(-1)
  const resultIdentity = useRef<string>()
  const resultVersion = useRef(0)
  const capabilityEpoch = useRef(0)
  const ensuring = useRef<Promise<{ ok: boolean; reason: string }> | null>(null)
  if (viewRef.current !== viewIdentity) { viewRef.current = viewIdentity; viewEpoch.current += 1; resultVersion.current += 1; requestSequence.current += 1; running.current?.abort() }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; viewEpoch.current += 1; requestSequence.current += 1 } }, [])
  const ownsResult = (epoch = resultEpoch.current) => !!connection.live && mounted.current && epoch === resultVersion.current && resultEpoch.current === epoch

  const gridSave = useGridSave()
  const { saving, confirmWrite, setConfirmWrite, uncertainSave, unknownWrite } = gridSave
  const gridRef = useRef<DataGridHandle>(null)
  const restoreScroll = useRef<{ top: number; left: number } | null>(null)
  const keys = useMemo(() => resolvePrimaryKeys(connection.dialect, detail), [detail, connection.dialect])
  const rowKey = (row: (string | null)[], index: number) => {
    if (!result) return ''
    return gridRowKey(result, keys, row, index)
  }
  const hasUnsaved = () => Object.keys(changed).length > 0 || draftRows.length > 0 || editingDirty
  const dataDirty = Object.keys(changed).length > 0 || draftRows.length > 0 || editingDirty
  const compiledStructure = useMemo(() => structureEditing && structureDraft
    ? compileStructureDraft(structureDraft)
    : { operations: [], changes: [], errors: [] as string[] }, [structureEditing, structureDraft])
  const structureChangeList = useMemo(() => structureEditing && structureDraft ? structureChanges(structureDraft) : [], [structureEditing, structureDraft])
  const structureDirty = structureEditing && structureChangeList.length > 0
  const pendingStructureOps = useMemo(() => compiledStructure.operations.map(entry => entry.operation), [compiledStructure])
  const validationErrors = compiledStructure.errors
  const dirty = dataDirty || structureDirty
  const { confirm, confirmation } = useWorkbenchConfirm()
  const confirmLeave = useCallback(() => confirm({
    title: '放弃对象修改',
    body: structureDirty ? '表结构有未提交变更，确定关闭页签？' : '表数据有未保存更改，确定关闭页签？',
    confirmLabel: '放弃修改',
  }), [confirm, structureDirty])
  useNavigationGuard(navigationId || `object:${viewIdentity}`, dirty, confirmLeave, connection.id)
  useEffect(() => { onDirty?.(dirty) }, [dirty])
  useEffect(() => {
    if (!cache) return
    return cache.subscribe(() => bumpCache(value => value + 1))
  }, [cache])
  // 编辑结束（提交/取消/结果失效）后由网格上报 false；这里兜底，防止 editing 被外部清空时残留。
  useEffect(() => { if (!editing) setEditingDirty(false) }, [editing])
  const guardUnsaved = () => {
    if (!hasUnsaved()) return false
    setHint('有未保存的修改，请先保存或撤销后再刷新、筛选、排序或翻页。')
    return true
  }
  const discardEdits = () => {
    // 与 SQL 结果页一致：丢弃草稿时同步收掉正在输入的单格/批量编辑态。
    gridRef.current?.cancelPending()
    const uncertain = gridSave.discard()
    setChanged({})
    setDraftRows([])
    setEditing(undefined)
    setEditingDirty(false)
    setHint('已撤销本页未保存修改。')
    if (uncertain) { setResult(undefined); void loadData(applied, { verifyUnknown: true }) }
  }
  const selectedValue = () => {
    if (!result || selected === undefined) return null
    if (selected.row < 0) return draftRows[-selected.row - 1]?.values[result.columns[selected.col]] ?? null
    return gridSelectedCellValue(result, keys, changed, selected)
  }
  const metaInFlight = useRef(false)
  const detailKeysRequested = useRef<string>()
  const loadMeta = async (refresh = false, columnsOnly = false) => {
    if (!connection.live) return
    const epoch = viewEpoch.current
    metaInFlight.current = true
    setMetaBusy(true)
    setMetaError('')
    try {
      const next = cache
        ? columnsOnly ? await cache.loadColumns(connection, schema, table, {refresh})
          : await cache.loadTable(connection, schema, table, {refresh, detailScope:'keys'})
        : await bridge.catalog!(connection, {kind:columnsOnly ? 'columns' : 'table', schema, table, refresh})
      if (mounted.current && epoch === viewEpoch.current) setDetail(previous => columnsOnly ? {...previous,...next} : next)
      return next
    }
    catch (e) { if (mounted.current && epoch === viewEpoch.current) setMetaError(e instanceof Error ? e.message : '无法读取结构') }
    finally {
      metaInFlight.current = false
      if (mounted.current && epoch === viewEpoch.current) setMetaBusy(false)
    }
  }
  const fetchCatalogTableComment = async (): Promise<string | undefined> => {
    if (!bridge.catalog) return undefined
    try {
      const page = await bridge.catalog(connection, { kind: 'tables', schema, search: table, refresh: true })
      const items = page.items || []
      const item = items.find(row => String(row.name ?? row.TABLE_NAME ?? '') === table)
        || items.find(row => String(row.name ?? row.TABLE_NAME ?? '').toLowerCase() === table.toLowerCase())
      if (item && Object.hasOwn(item, 'comment')) return String(item.comment ?? '')
    } catch { /* 未能读取当前表注释 */ }
    return undefined
  }
  const loadTableCommentForEdit = async (): Promise<string | undefined> => {
    const cached = (cache?.tablesSnapshot(connection, schema) || []).find(item => item.name.toLowerCase() === table.toLowerCase())
    if (supportsTableStats(connection.dialect)) {
      // MySQL / OceanBase MySQL 的 SHOW FULL TABLES 不带注释，必须读统计通道；
      // 拿不到当前值时宁愿阻止修改，也不把空串当作原注释覆盖已有内容。
      const stats = cache?.statsSnapshot(connection, schema, table)
      if (stats && Object.hasOwn(stats, 'comment')) return String(stats.comment ?? '')
      if (bridge.tableStats) {
        try {
          const result = await bridge.tableStats(connection, { schema, tables: [table] })
          const row = (result.items || []).find(item => String(item.name || '').toLowerCase() === table.toLowerCase())
          if (row && Object.hasOwn(row, 'comment')) return String(row.comment ?? '')
        } catch { /* 回退缓存或阻止打开 */ }
      }
      if (cached?.comment) return cached.comment
      const fallback = await fetchCatalogTableComment()
      return fallback || undefined
    }
    if (cached) return cached.comment
    const fetched = await fetchCatalogTableComment()
    return fetched === undefined ? undefined : fetched
  }
  const lastEditSubRef = useRef<StructureSub>('columns')
  const ensureTableComment = async (force = false): Promise<{ value?: string; reason: string }> => {
    const identity = loadIdentity
    if (!force && tableCommentIdentity.current === identity) return { value: tableCommentValue, reason: tableCommentReason }
    if (capabilities.supportsTableComment === false) {
      const reason = '此数据源不支持表注释。'
      tableCommentIdentity.current = identity
      setTableCommentValue('')
      setTableCommentReason(reason)
      return { value: '', reason }
    }
    const sequence = ++tableCommentSequence.current
    setTableCommentBusy(true)
    try {
      const current = await loadTableCommentForEdit()
      if (!mounted.current || sequence !== tableCommentSequence.current) return { value: undefined, reason: '' }
      if (current === undefined) {
        const reason = '未能读取当前表注释。'
        tableCommentIdentity.current = identity
        setTableCommentValue('')
        setTableCommentReason(reason)
        return { value: undefined, reason }
      }
      tableCommentIdentity.current = identity
      setTableCommentValue(current)
      setTableCommentReason('')
      return { value: current, reason: '' }
    } catch (e) {
      const reason = `无法读取当前表注释${e instanceof Error ? `：${e.message}` : '。'}`
      if (mounted.current && sequence === tableCommentSequence.current) {
        tableCommentIdentity.current = identity
        setTableCommentValue('')
        setTableCommentReason(reason)
      }
      return { value: undefined, reason }
    } finally {
      if (mounted.current && sequence === tableCommentSequence.current) setTableCommentBusy(false)
    }
  }
  const enterStructureEdit = async (): Promise<boolean> => {
    if (structureEditing) return true
    if (!canMaintainStructure || structurePreparing || !connection.live) return false
    if (dataDirty) return false
    const epoch = viewEpoch.current
    setStructurePreparing(true)
    setStructureActionError('')
    setStructureSubmitOpen(false)
    try {
      const needsConstraints = capabilities.supportsConstraints !== false
      const keysReady = !!detail?.columns?.length && detail.indexes?.status === 'actual' && (!needsConstraints || detail.constraints?.status === 'actual')
      let metadata = detail
      if (!keysReady) {
        const next = await loadMeta(false, false)
        if (!mounted.current || epoch !== viewEpoch.current) return false
        if (!next) return false
        metadata = next
      }
      if (!metadata?.columns?.length) return false
      const comment = await ensureTableComment()
      if (!mounted.current || epoch !== viewEpoch.current) return false
      const draft = createStructureDraft({ table, metadata, capabilities, tableComment: comment.value, tableCommentReason: comment.reason })
      setStructureDraft(draft)
      setStructureOutcome(undefined)
      setStructurePreview(undefined)
      setStructurePreviewError('')
            setStructureActionError('')
      if (sub === 'columns' || sub === 'indexes' || sub === 'constraints' || sub === 'comment') lastEditSubRef.current = sub
      else lastEditSubRef.current = 'columns'
      setStructureEditing(true)
      return true
    } finally {
      if (mounted.current) setStructurePreparing(false)
    }
  }
  const exitStructureEdit = async (force = false) => {
    if (structureExecuting) return
    if (structureDirty && !force) {
      const ok = await confirm({
        title: '是否放弃修改？', body: `表结构有 ${structureChangeList.length} 项尚未执行的修改，放弃后这些修改不会生效。`, confirmLabel: '放弃修改', danger: true,
      })
      if (!ok) return
    }
    structurePreviewSequence.current += 1
    const id = structurePreviewId.current
    structurePreviewId.current = undefined
    if (id && bridge.maintenance) void bridge.maintenance(connection, { kind: 'reject', id }).catch(() => {})
    setStructurePreview(undefined)
    setStructurePreviewError('')
    setStructurePreviewBusy(false)
        setStructureActionError('')
    setStructureDraft(undefined)
    setStructureSubmitOpen(false)
    setStructureEditing(false)
    if (sub === 'preview') onSub(lastEditSubRef.current)
  }
  const toggleStructureEdit = () => {
    if (!structureEditing) { void enterStructureEdit(); return }
    if (!structureDirty) { void exitStructureEdit(true); return }
    if (validationErrors.length > 0) {
      if (sub !== 'preview') {
        if (sub === 'columns' || sub === 'indexes' || sub === 'constraints' || sub === 'comment') lastEditSubRef.current = sub
        onSub('preview')
      }
      return
    }
    setStructureActionError('')
    setStructureSubmitOpen(true)
  }
  const editTableCommentFromPanel = async () => {
    if (!canEditTableComment || !connection.live) return
    setDetailPanelOpen(false)
    setDetailPanelTab('detail')
    const entered = structureEditing || await enterStructureEdit()
    if (!entered) return
    lastEditSubRef.current = 'comment'
    onSub('comment')
  }
  const loadIndexes = async (refresh = false) => {
    if (!connection.live) return
    const epoch = viewEpoch.current
    setMetaBusy(true)
    setMetaError('')
    try {
      const next = cache
        ? await cache.loadIndexes(connection, schema, table, {refresh})
        : { ...(detail || { collectedAt: '', source: '' }), ...await bridge.catalog!(connection, { kind: 'indexes', schema, table, refresh }) }
      // 函数式合并而不是整体覆盖：索引回执未必带字段（列命中纯列镜像时不写 full detail），
      // 整体覆盖会把刚加载好的字段表清空；无 cache 分支的闭包 detail 也可能是 await 之前的旧值。
      if (mounted.current && epoch === viewEpoch.current) setDetail(previous => ({ ...(previous || {}), ...next }))
    }
    catch (e) { if (mounted.current && epoch === viewEpoch.current) setMetaError(e instanceof Error ? e.message : '无法读取索引') }
    finally { if (mounted.current && epoch === viewEpoch.current) setMetaBusy(false) }
  }
  const loadDefinition = async (refresh = false) => {
    if (!connection.live) return
    const epoch = viewEpoch.current
    const identity = loadIdentity
    setDefinitionBusy(true)
    setDefinitionError('')
    try {
      if (!cache && !bridge.catalog) throw new Error('目录通道不可用。')
      const next = cache
        ? await cache.loadTableDefinition(connection, schema, table, { refresh })
        : await bridge.catalog!(connection, { kind: 'table', schema, table, detailScope: 'definition', refresh })
      if (!mounted.current || epoch !== viewEpoch.current) return
      setDefinition(next)
      definitionIdentity.current = identity
    } catch (e) {
      if (mounted.current && epoch === viewEpoch.current) {
        definitionIdentity.current = undefined
        setDefinitionError(e instanceof Error ? e.message : '无法读取建表语句')
      }
    } finally {
      if (mounted.current && epoch === viewEpoch.current) setDefinitionBusy(false)
    }
  }
  // 结构页并入字段页后不再需要「字段 + 索引」串行加载；保留单页加载入口。
  // 与宿主共用同一份可编辑列判定：数据加载后即检查能力，界面据此禁用不可编辑列并给出原因。
  const checkCapability = async (epoch = resultEpoch.current) => {
    if (!writable || !bridge.maintenance) return undefined
    const sequence = ++capabilityEpoch.current
    setCapabilityBusy(true)
    try {
      const checked = await bridge.maintenance(connection, {kind:'capability',source:'table',schema,table}) as MaintenanceCapability
      if (!mounted.current || sequence !== capabilityEpoch.current || !ownsResult(epoch)) return undefined
      setCapability(checked)
      setMaintenanceReason(checked?.canEnable ? '' : (checked?.reason || '当前表不可维护。'))
      return checked
    } catch (e) {
      if (!mounted.current || sequence !== capabilityEpoch.current) return undefined
      const unavailable = unavailableMaintenanceCapability('table', e instanceof Error ? e.message : '无法检查维护能力。')
      setCapability(unavailable as MaintenanceCapability)
      setMaintenanceReason(unavailable.reason || '当前表不可维护。')
      return unavailable
    } finally {
      if (mounted.current && sequence === capabilityEpoch.current) setCapabilityBusy(false)
    }
  }
  const loadData = async (state = applied, opts?: { keepScroll?: boolean; verifyUnknown?: boolean }) => {
    if (!connection.live) return
    if (!ownsResult() && hasUnsaved() && !opts?.verifyUnknown) { setHint('原目标草稿已冻结，请先撤销后在当前目标重新查询。'); return }
    if (uncertainSave.current && !opts?.verifyUnknown) { setHint('请使用未知写入核验入口丢弃旧草稿并刷新。'); return }
    restoreScroll.current = opts?.keepScroll ? gridRef.current?.getScroll() ?? null : null
    running.current?.abort()
    const request = ++requestSequence.current
    const version = ++resultVersion.current
    const controller = new AbortController(); running.current = controller; setBusy(true); setError('')
    try {
      if (!bridge.browse) throw new Error('表格读取通道不可用。')
      // 结构化条件走 filters（宿主按列名校验 + 参数化）；没有条件时退回原来的轻量 filterSql 路径，避免每次翻页都读元数据。
      const next = await bridge.browse(connection, {
        schema, table, page: state.page - 1,
        ...(state.filters.length ? { filters: state.filters } : { filterSql: state.filterSql }),
        ...(state.sortField && state.sortOrder ? {sort:{column:state.sortField,direction:state.sortOrder}} : {}),
      }, controller.signal)
      if (request !== requestSequence.current) return
      resultEpoch.current = version
      resultIdentity.current = viewIdentity
      setApplied(state)
      setResult(next)
      memory.save({identity:loadIdentity})
      gridSave.verifiedRead()
      onStatus({ rows: next.rows.length, elapsedMs: next.elapsedMs, failed: false, message: table })
      if (writable && bridge.maintenance) void checkCapability(version)
    } catch (e) {
      if (request !== requestSequence.current) return
      const message = e instanceof Error ? e.message : '查询失败'
      setError(message)
      onStatus({ failed: true, message })
    } finally {
      if (request === requestSequence.current) {
        running.current = null
        setBusy(false)
      }
    }
  }
  const selectSub = (next: ObjectSub) => {
    if (next === sub) return
    if (structureEditing && (next === 'columns' || next === 'indexes' || next === 'constraints' || next === 'comment')) lastEditSubRef.current = next
    onSub(next)
  }
  const refreshDetailPanel = (tab: 'detail' | 'ddl' = detailPanelTab) => {
    if (!connection.live) return
    detailKeysRequested.current = undefined
    cache?.invalidateTable(connection, schema, table)
    definitionIdentity.current = undefined
    setDefinition(undefined)
    setDefinitionError('')
    if (tab === 'ddl') { void loadDefinition(true); return }
    void loadMeta(true, false)
    if (cache) {
      if (supportsTableStats(connection.dialect)) cache.loadTableStats(connection, schema, [table], { priority: true, force: true })
      void cache.loadTables(connection, schema, { refresh: true }).catch(() => {})
    }
    tableCommentIdentity.current = undefined
  }
  const finishStructureExecution = (next: StructureOutcome) => {
    structurePreviewSequence.current += 1
    structurePreviewId.current = undefined
    setStructurePreview(undefined)
    setStructurePreviewBusy(false)
    setStructurePreviewError('')
        setStructureActionError('')
    setStructureOutcome(next)
    setStructureDraft(undefined)
    setStructureSubmitOpen(false)
    setStructureEditing(false)
    tableCommentIdentity.current = undefined
    setDefinition(undefined)
    setDefinitionError('')
    definitionIdentity.current = undefined
    setChanged({})
    setDraftRows([])
    setEditing(undefined)
    setSelected(undefined)
    cache?.invalidateTable(connection, schema, table)
    if (cache) {
      void cache.loadTables(connection, schema, { refresh: true }).catch(() => {})
      cache.loadTableStats(connection, schema, [table], { priority: true, force: true })
    }
    void loadMeta(true, false)
    void loadData(applied, { keepScroll: true })
    if (detailPanelOpen && detailPanelTab === 'ddl') void loadDefinition(true)
  }
  const executeStructure = async () => {
    if (!structurePreview || !structureEditing || !structureDraft || structureExecutingRef.current || !bridge.maintenance) return
    if (dataDirty) { setStructureActionError('有未保存的表格修改，请先保存或撤销后再执行结构变更。'); return }
    const preview = structurePreview
    structureExecutingRef.current = true
    setStructureExecuting(true)
    setStructureActionError('')
    const changes = preview.changes
    try {
      const result = await bridge.maintenance(connection, {
        kind: 'execute', id: preview.receipt.id, confirmed: true,
      })
      const receipt = structureExecuteOutcome(result, result.steps || preview.receipt.steps)
      const sql = receipt.steps?.map(step => step.sql).filter(Boolean) || []
      const executedSql = sql.length ? sql : (preview.receipt.steps?.map(step => step.sql).filter(Boolean) || (preview.receipt.sql ? [preview.receipt.sql] : []))
      finishStructureExecution({ receipt, changes, sql: executedSql })
    } catch (e) {
      const message = e instanceof Error ? e.message : '结构操作失败'
      if (/结果未知|维护超时|连接已关闭/.test(message)) {
        const receipt = structureExecuteOutcome({ status: 'unknown', message }, preview.receipt.steps)
        const executedSql = preview.receipt.steps?.map(step => step.sql).filter(Boolean) || (preview.receipt.sql ? [preview.receipt.sql] : [])
        finishStructureExecution({ receipt, changes, sql: executedSql })
      } else {
        setStructureActionError(message)
      }
    } finally {
      structureExecutingRef.current = false
      if (mounted.current) setStructureExecuting(false)
    }
  }
  useEffect(() => {
    // 切换目标表/连接只丢弃本地能力快照，宿主槽位由写入前的惰性重绑接管。
    capabilityEpoch.current += 1
    setBusy(false)
    setMetaBusy(false)
    // 结构快照属于上一张表：不清掉会在新表加载完成前把旧列/旧索引显示成新表的，复制表结构也会拿错。
    setDetail(undefined)
    setMetaError('')
    setEditing(undefined)
    setCapability(undefined)
    setMaintenanceReason('')
    setCapabilityBusy(false)
    setCsvOpen(false)
    setStructureEditing(false)
    setStructurePreparing(false)
    setStructureDraft(undefined)
    setStructureSubmitOpen(false)
    setStructureOutcome(undefined)
    setStructureActionError('')
    setStructureExecuting(false)
    structureExecutingRef.current = false
        structurePreviewSequence.current += 1
    const previewId = structurePreviewId.current
    structurePreviewId.current = undefined
    if (previewId && bridge.maintenance) void bridge.maintenance(connection, { kind: 'reject', id: previewId }).catch(() => {})
    setStructurePreview(undefined)
    setStructurePreviewBusy(false)
    setStructurePreviewError('')
    tableCommentSequence.current += 1
    tableCommentIdentity.current = undefined
    setTableCommentValue('')
    setTableCommentReason('')
    setTableCommentBusy(false)
    const initial = initialDetailRef.current
    initialDetailRef.current = undefined
    setDetailPanelOpen(initial === 'ddl')
    setDetailPanelTab(initial === 'ddl' ? 'ddl' : 'detail')
    setDefinition(undefined)
    setDefinitionBusy(false)
    setDefinitionError('')
    definitionIdentity.current = undefined
  }, [connection.id, connection.generation, schema, table])
  useEffect(()=>{
    const saved=memory.value
    if(!saved || saved.identity!==loadIdentity)return
    // 人工执行不写执行记录（recordPolicy 为 none），结果不会持久化，只能重新查询。
    setHint('结果已释放；请点击刷新重新查询。')
  },[])
  useEffect(() => {
    // Load on first activation of a target; later activations reuse its snapshot.
    if (!active || sub !== 'data' || !connection.live || autoLoadIdentity.current === loadIdentity) return
    autoLoadIdentity.current = loadIdentity
    void loadData()
  }, [active, connection.id, connection.generation, connection.live, schema, table, sub])
  useEffect(() => {
    return () => running.current?.abort()
  }, [connection.id, connection.generation, schema, table])
  useEffect(() => {
    if (!active || !connection.live || structureEditing) return
    if (sub === 'columns') void loadMeta(false, true)
    // 数据页的筛选下拉要列清单；命中缓存时 loadColumns 不再发请求。
    else if (sub === 'data' && !detail?.columns?.length) void loadMeta(false, true)
  }, [active, connection.id, connection.generation, connection.live, schema, table, sub, viewOnly, detail?.columns?.length, structureEditing])
  useEffect(() => {
    if (!active || !connection.live || !cache) return
    if ((cache.tablesSnapshot(connection, schema) || []).length) return
    void cache.loadTables(connection, schema).catch(() => {})
  }, [active, connection.id, connection.generation, connection.live, schema, cache])
  useEffect(() => {
    if (!active || sub !== 'indexes' || !connection.live || structureEditing) return
    void loadIndexes()
  }, [active, sub, connection.id, connection.generation, connection.live, schema, table, structureEditing])
  useEffect(() => {
    if (!active || sub !== 'constraints' || !connection.live || structureEditing) return
    if (capabilities.supportsConstraints === false) return
    if (detail?.constraints?.status !== 'actual') void loadMeta(false, false)
  }, [active, sub, connection.id, connection.generation, connection.live, schema, table, structureEditing])
  useEffect(() => {
    if (!active || sub !== 'comment' || !connection.live || structureEditing) return
    if (tableCommentIdentity.current === loadIdentity) return
    void ensureTableComment()
  }, [active, sub, connection.id, connection.generation, connection.live, schema, table, structureEditing])
  useEffect(() => {
    if (!active || !connection.live || !detailPanelOpen || detailPanelTab !== 'ddl') return
    if (definitionIdentity.current === loadIdentity) return
    void loadDefinition(false)
  }, [active, connection.id, connection.generation, connection.live, schema, table, detailPanelOpen, detailPanelTab])
  useEffect(() => {
    if (!active || !connection.live || !detailPanelOpen || detailPanelTab !== 'detail' || !cache) return
    if (supportsTableStats(connection.dialect) && !cache.statsSnapshot(connection, schema, table)) {
      cache.loadTableStats(connection, schema, [table], { priority: true })
    }
  }, [active, connection.id, connection.generation, connection.live, schema, table, detailPanelOpen, detailPanelTab, cache])
  useEffect(() => {
    if (!active || !connection.live || !detailPanelOpen || detailPanelTab !== 'detail' || viewOnly || structureEditing || metaBusy) {
      if (!detailPanelOpen || detailPanelTab !== 'detail') detailKeysRequested.current = undefined
      return
    }
    if (metaInFlight.current) return
    const indexesReady = detail?.indexes?.status === 'actual' || detail?.indexes?.status === 'partial' || detail?.indexes?.status === 'unavailable'
    const constraintsReady = capabilities.supportsConstraints === false
      || detail?.constraints?.status === 'actual' || detail?.constraints?.status === 'partial' || detail?.constraints?.status === 'unavailable'
    if (indexesReady && constraintsReady) return
    if (detailKeysRequested.current === loadIdentity) return
    detailKeysRequested.current = loadIdentity
    void loadMeta(false, false)
  }, [active, connection.id, connection.generation, connection.live, detailPanelOpen, detailPanelTab, viewOnly, structureEditing, metaBusy, capabilities.supportsConstraints, detail?.indexes?.status, detail?.constraints?.status, schema, table, loadIdentity])
  useEffect(() => {
    const sequence = ++structurePreviewSequence.current
    if (!structureEditing || !structureDraft || !(sub === 'preview' || structureSubmitOpen) || !active || !connection.live || !canMaintainStructure || !pendingStructureOps.length || validationErrors.length) {
      const id = structurePreviewId.current
      structurePreviewId.current = undefined
      if (id && bridge.maintenance) void bridge.maintenance(connection, { kind: 'reject', id }).catch(() => {})
      setStructurePreview(undefined)
      setStructurePreviewError('')
      setStructurePreviewBusy(false)
            return
    }
    setStructurePreview(undefined)
    setStructurePreviewError('')
        setStructurePreviewBusy(true)
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const enabled = await bridge.maintenance!(connection, { kind: 'enable', enabled: true })
          if (!mounted.current || sequence !== structurePreviewSequence.current) return
          if (!enabled?.enabled) throw new Error('无法开启维护模式。')
          const result = await bridge.maintenance!(connection, {
            kind: 'ddl-preview', schema, table, operations: pendingStructureOps,
          }) as DdlPreviewReceipt
          if (!mounted.current || sequence !== structurePreviewSequence.current) {
            if (result?.id) void bridge.maintenance!(connection, { kind: 'reject', id: result.id }).catch(() => {})
            return
          }
          const previous = structurePreviewId.current
          if (!result?.id) {
            structurePreviewId.current = undefined
            setStructurePreview(undefined)
            setStructurePreviewError('服务端未返回预览结果。')
            return
          }
          structurePreviewId.current = result.id
          if (previous && previous !== result.id) void bridge.maintenance!(connection, { kind: 'reject', id: previous }).catch(() => {})
          setStructurePreview({ receipt: result, changes: compiledStructure.changes })
          setStructurePreviewError('')
        } catch (e) {
          if (mounted.current && sequence === structurePreviewSequence.current) {
            setStructurePreview(undefined)
            setStructurePreviewError(e instanceof Error ? e.message : '无法生成执行语句。')
          }
        } finally {
          if (mounted.current && sequence === structurePreviewSequence.current) setStructurePreviewBusy(false)
        }
      })()
    }, 180)
    return () => clearTimeout(timer)
  }, [structureEditing, structureDraft, sub, structureSubmitOpen, active, connection.id, connection.generation, connection.live, schema, table, pendingStructureOps, validationErrors.length, canMaintainStructure, bridge, compiledStructure])
  useEffect(() => () => {
    structurePreviewSequence.current += 1
    const id = structurePreviewId.current
    structurePreviewId.current = undefined
    if (id && bridge.maintenance) void bridge.maintenance(connection, { kind: 'reject', id }).catch(() => {})
  }, [connection.id, connection.generation, schema, table, bridge])
  useEffect(() => {
    const pos = restoreScroll.current
    if (!pos || !result) return
    restoreScroll.current = null
    requestAnimationFrame(() => gridRef.current?.setScroll(pos))
  }, [result])
  const query = () => {
    if (guardUnsaved()) return
    if (sqlMode) { void loadData({ ...applied, filters: [], filterSql: filterSqlDraft, page: 1 }); return }
    void loadData({ ...applied, filters: toBrowseFilters(conditions), filterSql: '', page: 1 })
  }
  const clearQuery = () => {
    if (guardUnsaved()) return
    setConditions([])
    setFilterSqlDraft('')
    setError('')
    void loadData({ filters: [], filterSql: '', sortField: '', sortOrder: null, page: 1 })
  }
  const sortBy = (column: string) => {
    if (guardUnsaved()) return
    const nextOrder: 'ASC' | 'DESC' | null = applied.sortField !== column ? 'ASC' : applied.sortOrder === 'ASC' ? 'DESC' : applied.sortOrder === 'DESC' ? null : 'ASC'
    const next = { ...applied, sortField: nextOrder ? column : '', sortOrder: nextOrder, page: 1 }
    void loadData(next)
  }
  const turnPage = (delta: number) => { if (guardUnsaved()) return; void loadData({ ...applied, page: Math.max(1, applied.page + delta) }) }
  const refreshData = () => { if (guardUnsaved()) return; void loadData(applied, { keepScroll: true }) }
  const copy=async(text:string)=>{ await copyText(text) }
  /**
   * 写入前的惰性重绑：维护默认开启，但宿主槽位会被同连接其他页签顶掉，
   * 因此每次真正动手前都按当前能力重新绑定一次；失败原因原样返回，不编兜底文案。
   */
  const ensureMaintenance = async (): Promise<{ ok: boolean; reason: string }> => {
    if (!ownsResult()) return { ok: false, reason: '原结果已失效，请在当前目标重新查询。' }
    if (uncertainSave.current) return { ok: false, reason: '结果未知，先丢弃旧草稿并成功刷新。' }
    if (!writable) {
      const reason = normalizeEnvironment(connection.environment) === 'unset'
        ? '该连接未设置环境（当前只读），请先在连接设置中显式选择 SIT 或 UAT。'
        : '只读权限连接不支持网格维护，请改用 SIT 或 UAT 连接。'
      setMaintenanceReason(reason)
      return { ok: false, reason }
    }
    if (ensuring.current) return ensuring.current
    const epoch = resultEpoch.current
    let checked = capability
    if (!checked?.id) checked = await checkCapability(epoch) as MaintenanceCapability | undefined
    if (!checked) { const reason = '无法检查维护能力，请先刷新数据。'; setMaintenanceReason(reason); return { ok: false, reason } }
    if (!checked.canEnable || !checked.id) {
      const reason = checked.reason || '当前表不可维护。'
      setMaintenanceReason(reason)
      return { ok: false, reason }
    }
    const target = checked
    const pending = (async (): Promise<{ ok: boolean; reason: string }> => {
      try {
        const value = await bridge.maintenance!(connection, { kind: 'enable', enabled: true, capabilityId: target.id })
        if (!ownsResult(epoch)) return { ok: false, reason: '原结果已失效，请在当前目标重新查询。' }
        if (value?.enabled) { setMaintenanceReason(''); return { ok: true, reason: '' } }
        const reason = target.reason || '宿主未返回维护开启回执。'
        setMaintenanceReason(reason)
        return { ok: false, reason }
      } catch (e) {
        const reason = e instanceof Error ? e.message : '无法开启维护。'
        setMaintenanceReason(reason)
        return { ok: false, reason }
      }
    })()
    ensuring.current = pending
    try { return await pending } finally { ensuring.current = null }
  }
  const commitCell = (pos: { row: number; col: number }, value: string | null) => {
    if (!ownsResult()) return
    if (!result) return
    setEditing(undefined)
    updateChanged(old => commitCellChange(result, keys, old, pos, value))
  }
  /** 批量填入 / 粘贴 / 替换：一次性落入 changed / draftRows，与 SQL 结果网格共用同一份提交入口。 */
  const applyBatchEdits = (edits: GridBatchEdit) => {
    if (!ownsResult() || !result) return
    let nextChanged = changedRef.current
    let nextDrafts = draftRowsRef.current
    const draftIndexes = new Set(edits.cells.filter(edit => edit.row < 0).map(edit => -edit.row - 1))
    for (const edit of edits.cells) {
      if (edit.row >= 0) nextChanged = commitCellChange(result, keys, nextChanged, { row: edit.row, col: edit.col }, edit.value)
    }
    if (draftIndexes.size) {
      nextDrafts = nextDrafts.map((row, index) => {
        if (!draftIndexes.has(index)) return row
        const values = { ...row.values }
        for (const edit of edits.cells) {
          if (-edit.row - 1 === index) values[result.columns[edit.col]] = edit.value
        }
        return { ...row, values }
      })
    }
    if (edits.newDrafts.length) nextDrafts = [...nextDrafts, ...edits.newDrafts.map(values => ({ id: crypto.randomUUID(), values: { ...values } }))]
    if (nextChanged !== changedRef.current) setChanged(nextChanged)
    if (nextDrafts !== draftRowsRef.current) setDraftRows(nextDrafts)
    setEditing(undefined)
  }
  const save = async () => {
    if (!ownsResult()) { setHint('原结果和草稿已冻结，请撤销后重新查询。'); return }
    if (uncertainSave.current) { setHint('上次写入结果未知，请核验并撤销旧草稿、刷新结果后重新编辑。'); return }
    if (!result) { setHint('当前结果仅支持查看。'); return }
    if (!capability?.canUpdate && !capability?.canInsert) {
      setHint(capability?.updateReason || capability?.reason || '当前结果仅支持查看。'); return
    }
    // 与 SQL 结果页一致：直接把正在输入的单格/草稿行提交进草稿，不要求先点出单元格。
    gridRef.current?.commitPending()
    const gate = await ensureMaintenance()
    if (!gate.ok) { setHint(gate.reason); return }
    const { operations: ops, error } = gridDraftOperations({ result, drafts: draftRowsRef.current, changed: changedRef.current, rowKey })
    if (error) { setHint(error); return }
    const epoch = resultEpoch.current
    gridSave.prepare(ops, () => ownsResult(epoch))
  }
  const confirmSave = async () => {
    const epoch = resultEpoch.current
    setHint('')
    await gridSave.submit({
      current: () => ownsResult(epoch),
      execute: op => executeDmlOp(bridge, connection, schema, table, op, () => ownsResult(epoch)),
      executeBatch: ops => executeDmlBatch(bridge, connection, schema, table, ops, () => ownsResult(epoch)),
      committed: op => {
        if (op.draftId) updateDraftRows(rows => rows.filter(row => row.id !== op.draftId))
        if (op.rowKey) updateChanged(rows => { const next = { ...rows }; delete next[op.rowKey!]; return next })
      },
      success: () => {
        setChanged({}); setDraftRows([])
        if (ownsResult(epoch)) { cache?.invalidateTable(connection, schema, table); void loadMeta(true); void loadData() }
      },
      failure: error => setHint(error instanceof Error ? error.message : '保存失败'),
    })
  }
  /** 删除选区行：数据行逐条生成 DELETE，草稿行只在本地移除；单行与多行共用这一条路径。 */
  const removeRows = async (rows: number[]) => {
    if (!ownsResult()) return
    if (uncertainSave.current) return
    if (!result || !capability?.canDelete || !rows.length) return
    const draftIndexes = [...new Set(rows.filter(row => row < 0).map(row => -row - 1))].sort((a, b) => b - a)
    const targets = [...new Set(rows.filter(row => row >= 0 && row < result.rows.length))].sort((a, b) => a - b)
    // 与宿主单次 100 行的影响上限对齐：多选整页时先拦截，避免发到一半才失败。
    if (targets.length > 100) { setHint('一次最多删除 100 行，请分页选择。'); return }
    if (!targets.length) {
      if (draftIndexes.length) updateDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
      return
    }
    // 对象页保存后会整页重查：删除数据行若与其它未保存修改混在一起，那些修改会无声消失。
    if (Object.keys(changed).length || draftRows.length) {
      setHint('有未保存的修改，请先保存或撤销后再删除行。')
      return
    }
    const gate = await ensureMaintenance()
    if (!gate.ok) { setHint(gate.reason); return }
    const epoch = resultEpoch.current
    const prepared = gridSave.prepare(targets.map(row => ({ kind: 'delete' as const, values: {}, original: rowObject(result.columns, result.rows[row]) })), () => ownsResult(epoch))
    if (prepared && draftIndexes.length) updateDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
  }
  const catalogIdentityColumns = (detail?.columns || []).filter(isGeneratedColumn).map(column => String(column.name))
  const identityColumns = capability?.identityColumns?.length ? capability.identityColumns : catalogIdentityColumns
  const editableColumns = capability?.columns.filter(column => column.editable).map(column => column.resultColumn)
  const insertableColumns = capability?.columns.filter(column => column.sourceColumn && (capability.insertColumns || []).includes(column.sourceColumn)).map(column => column.resultColumn)
  // CSV 导入只在可写、可新增、且方言支持批量插入时出现（Oracle 两族走 INSERT ALL / 逐行兜底）。
  const canImportCsv = writable && !!bridge.maintenance && !!capability?.canInsert
    && dialectCapabilities(connection.dialect).supportsBatchInsert === true
  const csvEpoch = resultEpoch.current
  const csvColumns = useMemo<CsvImportColumn[]>(() => {
    const catalog = new Map((detail?.columns || []).map(column => [String(column.name), column]))
    const allowed = new Set(capability?.insertColumns || [])
    const identity = new Set(capability?.identityColumns || [])
    const seen = new Set<string>()
    const list: CsvImportColumn[] = []
    for (const column of capability?.columns || []) {
      const source = column.sourceColumn
      if (!source || seen.has(source)) continue
      seen.add(source)
      const meta = catalog.get(source)
      const nullable = String(meta?.nullable ?? '').toUpperCase()
      const hasDefault = meta?.defaultValue !== undefined && meta.defaultValue !== null
      const generated = isGeneratedColumn(meta || {})
      list.push({
        name: source,
        allowed: allowed.has(source) && !generated,
        required: (nullable === 'NO' || nullable === 'N') && !hasDefault && !identity.has(source) && !generated,
        type: String(meta?.type || ''),
      })
    }
    return list
  }, [capability, detail])
  // 宽表可能先达到绑定参数上限，按可导入列数缩小批次。
  const csvBatchSize = useMemo(() => batchSizeFor(
    csvColumns.filter(column => column.allowed !== false).length,
    dialectCapabilities(connection.dialect).batchParameterLimit,
  ), [csvColumns, connection.dialect])
  const openCsv = async () => {
    if (!ownsResult() || uncertainSave.current) { setHint('原结果已失效或上次写入结果未知，请先刷新。'); return }
    if (hasUnsaved()) { setHint('有未保存的修改，请先保存或撤销后再导入。'); return }
    const identity = viewRef.current
    if (!detail?.columns?.length) await loadMeta(false, true)
    if (viewRef.current !== identity) return
    setCsvOpen(true)
  }
  // 所有被拦截的双击都必须给出可见反馈：先说明格级原因，再说明权限/维护态/能力原因。
  const blockedEditHint = (pos: { row: number, col: number }, reason?: string) => {
    if (reason) { setHint(reason); return }
    if (!writable) {
      setHint(normalizeEnvironment(connection.environment) === 'unset' ? '该连接未设置环境（当前只读），请先在连接设置中显式选择 SIT 或 UAT。' : '只读权限连接不支持网格维护，请改用 SIT 或 UAT 连接。')
      return
    }
    if (!ownsResult() || uncertainSave.current) { setHint('原结果已失效，刷新后可继续编辑。'); return }
    setHint(pos.row >= 0 ? (capability?.updateReason || capability?.reason || '当前结果仅支持查看。') : (capability?.insertReason || capability?.reason || '当前结果不允许新增。'))
  }
  const addRow = async () => {
    if (!ownsResult()) return
    if (uncertainSave.current) return
    if (!result || !capability?.canInsert) return
    const gate = await ensureMaintenance()
    if (!gate.ok) { setHint(gate.reason); return }
    updateDraftRows(old => [...old, { id: crypto.randomUUID(), values: {} }])
  }
  const structureText = structureEditing && structureDraft
    ? structureDraft.columns.filter(column => !column.deleted).map(column => {
      const bits = [column.name, column.type]
      if (!column.nullable) bits.push('NOT NULL')
      if (column.defaultValue) bits.push(`DEFAULT ${column.defaultValue}`)
      if (/auto_increment/i.test(column.extra)) bits.push('AUTO_INCREMENT')
      if (/on update/i.test(column.extra)) bits.push('ON UPDATE CURRENT_TIMESTAMP')
      if (column.comment) bits.push(`COMMENT '${column.comment}'`)
      return bits.filter(Boolean).join(' ')
    }).join('\n')
    : (detail?.columns || []).map(column => {
      const bits = [String(column.name), String(column.type || '')]
      if (String(column.nullable) === 'NO' || String(column.nullable) === 'N') bits.push('NOT NULL')
      if (String(column.key || column.columnKey) === 'PRI') bits.push('PRIMARY KEY')
      if (/auto_increment/i.test(String(column.extra || ''))) bits.push('AUTO_INCREMENT')
      if (column.defaultValue !== undefined && column.defaultValue !== null) bits.push(`DEFAULT ${column.defaultValue}`)
      if (column.comment) bits.push(`COMMENT '${column.comment}'`)
      return bits.join(' ')
    }).join('\n')
  const tableRow = (cache?.tablesSnapshot(connection, schema) || []).find(item => item.name.toLowerCase() === table.toLowerCase())
  const stats = cache?.statsSnapshot(connection, schema, table)
  const statsState = cache?.statsStatus(connection, schema, table)
  const record = { ...(tableRow?.record || {}), ...(stats || {}) } as Record<string, unknown>
  // MySQL 的 SHOW FULL TABLES 不带注释，空串不能盖住统计通道或详情里的当前注释。
  const headerTableComment = String(record.comment || tableCommentValue || detail?.tableComment || detail?.comment || '').trim()
  const viewDraft = useMemo(() => detail
    ? createStructureDraft({
      table, metadata: detail, capabilities,
      tableComment: tableCommentIdentity.current === loadIdentity ? tableCommentValue : undefined,
      tableCommentReason: tableCommentIdentity.current === loadIdentity ? tableCommentReason : '',
    })
    : undefined, [detail, table, capabilities, tableCommentValue, tableCommentReason, loadIdentity])
  const activeSub: ObjectSub = sub === 'preview' && !canMaintainStructure ? 'data' : sub
  const structurePaneDraft = structureEditing ? structureDraft : viewDraft
  const detailColumnsUnavailable = detail?.columnsUnavailable && detail.columnsUnavailable.status !== 'actual'
    ? String(detail.columnsUnavailable.reason || '字段信息不可用。')
    : ''
  const fieldCount = structureEditing && structurePaneDraft
    ? structurePaneDraft.columns.filter(column => !column.deleted).length
    : detailColumnsUnavailable ? undefined : detail?.columns?.length
  const indexCount = structurePaneDraft ? structurePaneDraft.indexes.filter(index => !index.deleted).length : undefined
  const constraintCount = structurePaneDraft ? structurePaneDraft.constraints.filter(constraint => !constraint.deleted).length : undefined
  const previewChangeCount = structureEditing ? structureChangeList.length : 0
  const dialectLabel = capabilities.displayName || String(connection.dialect)
  // 结果列 → 目录字段只查一次：字段注释与类型原先各做一遍 find。
  const catalogColumns = new Map<string, Record<string, unknown>>()
  for (const column of detail?.columns || []) {
    if (typeof column.name === 'string' && !catalogColumns.has(column.name)) catalogColumns.set(column.name, column)
  }
  // 筛选下拉的列来源：表元数据列 + 结果列下发的操作符白名单（没有白名单时按类型推断）。
  const filterColumns = useMemo<ObjectFilterColumn[]>(() => {
    const allowed = new Map<string, readonly string[] | undefined>()
    for (const item of result?.columnMeta || []) {
      if (item?.name) allowed.set(String(item.name).toLowerCase(), item.capabilities?.filters)
    }
    return filterableColumns(detail?.columns).map(column => ({ name: column.name, type: column.type, operators: allowed.get(column.name.toLowerCase()) }))
  }, [detail, result])
  const appliedFilterSignature = applied.filters.length
    ? JSON.stringify(applied.filters)
    : applied.filterSql ? 'sql:' + applied.filterSql : ''
  const currentFilterSignature = sqlMode
    ? (filterSqlDraft.trim() ? 'sql:' + filterSqlDraft : '')
    : (conditions.length ? JSON.stringify(toBrowseFilters(conditions)) : '')
  return <div className="db-object-tab db-object-with-detail">
    {confirmation}
    {fieldMenu&&<MenuSurface anchor={fieldMenu} close={()=>setFieldMenu(undefined)} label="字段操作"><button role="menuitem" onClick={()=>void copy(fieldMenu.name)}><Copy size={14} aria-hidden="true" />复制字段名</button></MenuSurface>}
    {unknownWrite && <UnknownGridNotice snapshot={unknownWrite} connection={connection} onOpenTarget={() => selectSub('data')} onRefresh={discardEdits} />}
    <div className="db-object-main">
      <ResourceHeading
        title={table}
        summary={headerTableComment || undefined}
        summaryTitle={headerTableComment || undefined}
        leading={<TabBackButton/>}
        trailing={canMaintainStructure ? <span className="db-inline-edit-actions">
          {structureEditing && <button type="button" className="db-inline-discard-edit" disabled={structurePreparing || structureExecuting || !connection.live} onClick={() => void exitStructureEdit()}>
            <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true"/><span>放弃修改</span>
          </button>}
          <button type="button" className={`db-inline-edit-toggle${structureEditing ? ' is-editing' : ''}`} disabled={structurePreparing || structureExecuting || !connection.live} aria-pressed={structureEditing} onClick={toggleStructureEdit}>
            {structurePreparing || structureExecuting ? <LoaderCircle size={13} className="db-spin" aria-hidden="true"/> : structureEditing ? <Check size={13} strokeWidth={2} aria-hidden="true"/> : <Pencil size={13} strokeWidth={1.8} aria-hidden="true"/>}
            <span>{structurePreparing ? '准备中…' : structureExecuting ? '执行中…' : structureEditing ? '完成编辑' : '编辑结构'}</span>
          </button>
        </span> : undefined}
      />
      <div className="db-object-subnav">
        <div className="db-result-tabs" role="tablist" aria-label="表详情页签">
          <button type="button" role="tab" aria-selected={activeSub === 'data'} className={activeSub === 'data' ? 'is-active' : ''} onClick={() => selectSub('data')}>数据</button>
          <button type="button" role="tab" aria-selected={activeSub === 'columns'} className={activeSub === 'columns' ? 'is-active' : ''} onClick={() => selectSub('columns')}>字段{fieldCount !== undefined && <span className="db-tab-count">{fieldCount}</span>}</button>
          {!viewOnly && <button type="button" role="tab" aria-selected={activeSub === 'indexes'} className={activeSub === 'indexes' ? 'is-active' : ''} onClick={() => selectSub('indexes')}>索引{indexCount !== undefined && <span className="db-tab-count">{indexCount}</span>}</button>}
          {!viewOnly && capabilities.supportsConstraints !== false && <button type="button" role="tab" aria-selected={activeSub === 'constraints'} className={activeSub === 'constraints' ? 'is-active' : ''} onClick={() => selectSub('constraints')}>约束{constraintCount !== undefined && <span className="db-tab-count">{constraintCount}</span>}</button>}
          {!viewOnly && capabilities.supportsTableComment !== false && <button type="button" role="tab" aria-selected={activeSub === 'comment'} className={activeSub === 'comment' ? 'is-active' : ''} onClick={() => selectSub('comment')}>表注释</button>}
          {canMaintainStructure && <button type="button" role="tab" aria-selected={activeSub === 'preview'} className={activeSub === 'preview' ? 'is-active' : ''} onClick={() => selectSub('preview')}>变更预览{previewChangeCount > 0 && <span className="db-tab-count is-change">{previewChangeCount}</span>}</button>}
        </div>
      </div>
      {error && activeSub !== 'data' && <ResourceError message={error}/>}
            <div className="db-object-canvas" hidden={activeSub !== 'data'}>
      {!writable && <p className="db-info-note">{normalizeEnvironment(connection.environment) === 'unset'
        ? '该连接未设置环境，当前只读；请在连接设置中显式选择 SIT 或 UAT 后再编辑。'
        : `当前连接权限为 ${environmentLabel[normalizeEnvironment(connection.environment)]}，对象页数据只读；如需编辑请在连接设置中改用 SIT 或 UAT 连接。`}</p>}
      <div className="db-object-panel">
        {/* 卡头：筛选条件的唯一入口。列与操作符是选择，只有值要输入；条件多了换行，右侧动作组不挪位。 */}
        <ObjectFilterBar
          columns={filterColumns}
          conditions={conditions}
          sqlMode={sqlMode}
          sql={filterSqlDraft}
          busy={busy}
          appliedSignature={appliedFilterSignature}
          currentSignature={currentFilterSignature}
          onConditionsChange={setConditions}
          onSqlChange={setFilterSqlDraft}
          onSqlModeChange={setSqlMode}
          onApply={query}
          onClear={clearQuery}
          onRefresh={refreshData}
        />
        <QueryResultFrame
          summary={<span className="db-object-summary">
            第 <b>{applied.page}</b> 页 · {result?.rows.length || 0} 行{result ? ` · ${result.elapsedMs} ms` : ''}
            {dirty && <span className="db-object-dirty">未保存 {Object.keys(changed).length + draftRows.length + (editingDirty ? 1 : 0)} 处</span>}
            {hint && <span className="db-object-hint" role="status" title={hint}>{hint}</span>}
            {writable && capabilityBusy && <span className="db-object-hint" role="status">正在检查维护能力…</span>}
            {writable && !capabilityBusy && maintenanceReason && <span className="db-object-hint"><span title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span></span>}
          </span>}
          footClassName="db-object-card-foot"
          secondaryHeader={(error && result) || (result && resultIdentity.current !== viewIdentity && !busy)
            ? <div className="db-object-notes">
                {error && <p className="db-object-alert" role="alert">{error}</p>}
                {result && resultIdentity.current !== viewIdentity && !busy && <p className="db-object-note">历史结果，刷新后可恢复维护。</p>}
              </div>
            : undefined}
          actions={<>
            <span className="db-object-pager">
              <button type="button" className="db-maintenance-small" disabled={busy || !connection.live || applied.page <= 1} onClick={() => turnPage(-1)}>上一页</button>
              <button type="button" className="db-maintenance-small" disabled={busy || !connection.live || !result || result.rows.length < DEFAULT_QUERY_PAGE_SIZE} onClick={() => turnPage(1)}>下一页</button>
            </span>
            <span className="db-object-edits" aria-busy={busy || capabilityBusy || undefined}>
              {result && <ResultExportButtons result={result}/>}
              {writable && <button type="button" className="db-maintenance-small" title={capability?.insertReason} disabled={busy || capabilityBusy || !capability?.canInsert} onClick={() => void addRow()}>新增</button>}
              {writable && canImportCsv && <button type="button" className="db-maintenance-small" title={`每批最多 ${csvBatchSize} 行，失败保留已提交批次`} disabled={busy || capabilityBusy || saving} onClick={() => void openCsv()}>导入 CSV</button>}
              {writable && <ResultRowDeleteButton variant="text" extraDisabled={busy || capabilityBusy || !capability?.canDelete} hint={capability?.deleteReason} />}
              {writable && !unknownWrite && <button type="button" className="db-maintenance-small" disabled={busy || capabilityBusy || !hasUnsaved()} onClick={discardEdits}>{uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销'}</button>}
              {writable && <button type="button" className="db-maintenance-small db-object-save" disabled={busy || capabilityBusy || saving || !hasUnsaved()} onClick={() => void save()}>保存</button>}
            </span>
          </>}
          empty={<p className="db-object-empty">{busy ? '正在读取数据…' : error || '没有返回行。'}</p>}
        >
          {result ? <QueryResultGrid valueContext={connection.dialect==='oracle' && ownsResult()?{bridge,connection,schema,table,capability,onApplied:refreshData}:undefined} ref={gridRef} result={result} readOnly={!ownsResult() || uncertainSave.current || !writable || !capability?.canUpdate} allowInsert={ownsResult() && !uncertainSave.current && writable && !!capability?.canInsert} primaryKeys={keys} changed={changed} draftRows={draftRows}
          autoIncrement={identityColumns} editableColumns={editableColumns} insertableColumns={insertableColumns} selected={selected} editing={editing} sortField={applied.sortField} sortOrder={applied.sortOrder} onSort={sortBy} onSelect={setSelected}
          onEditStart={pos => { void ensureMaintenance().then(gate => { if (!gate.ok) { setHint(gate.reason); return } setEditing(pos); setSelected(pos) }) }}
          onEditBlocked={blockedEditHint}
          onHint={setHint}
          onApplyEdits={applyBatchEdits}
          onDetailEdit={setSelected}
          onEditCommit={commitCell} onEditCancel={() => setEditing(undefined)} onEditDirty={setEditingDirty} onRowSelect={row => setSelected({ row, col: 0 })}
          onDraftChange={(id, column, value) => { updateDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row)); setEditing(undefined) }}
          dialect={connection.dialect}
          schema={schema}
          table={table}
          catalog={cache && ownsResult() ? { connection, cache } : undefined}
          insertUnavailable={!ownsResult() ? '原结果已失效。' : undefined}
          columnComments={detail?.columns ? result.columns.map(name => String(catalogColumns.get(name)?.comment || '')) : undefined}
          columnTypes={result.columns.map(name => String(catalogColumns.get(name)?.type || ''))}
          onCopyError={setHint}
          onRowsDelete={rows => void removeRows(rows)}
          canDeleteRows={ownsResult() && !uncertainSave.current && writable && !!capability?.canDelete}
          deleteHint={capability?.deleteReason || capability?.reason || maintenanceReason}
          copyExtraMenu={pos => !!keys.length && pos.row >= 0
            ? <button type="button" onClick={() => void copy(keys.map(key => String(result.rows[pos.row][result.columns.indexOf(key)])).join(','))}><Copy size={14} aria-hidden="true" />复制主键值</button>
            : null}
          extraMenu={pos => {
            const cellValue = pos.row < 0 ? draftRows[-pos.row - 1]?.values[result.columns[pos.col]] ?? null : result.rows[pos.row]?.[pos.col] ?? null
            const canWrite = ownsResult() && !uncertainSave.current && writable && (pos.row < 0 ? capability?.canInsert : capability?.canUpdate) && !isBinaryCell(result, pos.col, cellValue)
            if (!canWrite) return null
            return <>
              {pos.row < 0 && <button type="button" onClick={() => updateDraftRows(old => old.map((row, i) => { if (-(i + 1) !== pos.row) return row; const values = { ...row.values }; delete values[result.columns[pos.col]]; return { ...row, values } }))}><RotateCcw size={14} aria-hidden="true" />使用默认值</button>}
              <button type="button" onClick={() => pos.row < 0 ? updateDraftRows(old => old.map((row, i) => -(i + 1) === pos.row ? { ...row, values: { ...row.values, [result.columns[pos.col]]: null } } : row)) : commitCell(pos, null)}><CircleSlash size={14} aria-hidden="true" />设置为 NULL</button>
              <button type="button" onClick={() => pos.row < 0 ? updateDraftRows(old => old.map((row, i) => -(i + 1) === pos.row ? { ...row, values: { ...row.values, [result.columns[pos.col]]: '' } } : row)) : commitCell(pos, '')}><Quote size={14} aria-hidden="true" />设置为空字符串</button>
            </>
          }}
          detailColumn={selected !== undefined ? result.columns[selected.col] : undefined}
          detailValue={selected !== undefined ? selectedValue() : undefined}
          detailEditable={ownsResult() && !uncertainSave.current && writable && selected !== undefined && (selected.row < 0 ? !!capability?.canInsert : !!capability?.canUpdate) && !identityColumns.includes(result.columns[selected.col]) && (!editableColumns || editableColumns.includes(result.columns[selected.col]))}
          onDetailApply={text => {
            if (!selected) return
            if (selected.row < 0) {
              const id = draftRows[-selected.row - 1]?.id
              if (id) updateDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [result.columns[selected.col]]: text } } : row))
              return
            }
            commitCell(selected, text)
          }} /> : null}
      </QueryResultFrame>
      </div>
    </div>
      {activeSub === 'columns' && <StructureFieldsPane
        editing={structureEditing}
        draft={structurePaneDraft}
        detail={detail}
        metaBusy={metaBusy}
        metaError={metaError}
        locked={structureExecuting}
        dialect={connection.dialect}
        connectionLive={!!connection.live}
        onDraftChange={next => { setStructureActionError(''); setStructureDraft(next) }}
        onError={setStructureActionError}
        onCopy={() => void copy(structureText)}
        onRefresh={() => void loadMeta(true, true)}
        onFieldMenu={(name, element, point) => setFieldMenu({ element, ...(point || {}), name })}
      />}
      {activeSub === 'indexes' && <StructureIndexesPane
        editing={structureEditing}
        draft={structurePaneDraft}
        detail={detail}
        metaBusy={metaBusy}
        metaError={metaError}
        locked={structureExecuting}
        connectionLive={!!connection.live}
        onDraftChange={next => { setStructureActionError(''); setStructureDraft(next) }}
        onRefresh={() => void loadIndexes(true)}
      />}
      {activeSub === 'constraints' && <StructureConstraintsPane
        editing={structureEditing}
        draft={structurePaneDraft}
        detail={detail}
        metaBusy={metaBusy}
        metaError={metaError}
        locked={structureExecuting}
        onDraftChange={next => { setStructureActionError(''); setStructureDraft(next) }}
      />}
      {activeSub === 'comment' && <TableCommentPane
        editing={structureEditing}
        draft={structureDraft}
        tableComment={tableCommentValue}
        commentBusy={tableCommentBusy}
        commentReason={tableCommentReason}
        locked={structureExecuting}
        connectionLive={!!connection.live}
        onDraftChange={next => { setStructureActionError(''); setStructureDraft(next) }}
        onRefresh={() => { tableCommentIdentity.current = undefined; void ensureTableComment(true) }}
      />}
      {activeSub === 'preview' && canMaintainStructure && <StructurePreviewPane
        editing={structureEditing}
        changes={structureChangeList}
        review={structurePreview}
        outcome={structureOutcome}
        previewBusy={structurePreviewBusy}
        previewError={structurePreviewError}
        actionError={structureActionError}
        errors={validationErrors}
        executing={structureExecuting}
        canExecute={structureEditing && !!structurePreview && validationErrors.length === 0}
        dialect={connection.dialect}
        dialectLabel={dialectLabel}
        onExecute={() => void executeStructure()}
        onCancelEdit={() => void exitStructureEdit()}
        onCopySql={sql => void copy(sql)}
        onGoToSub={next => {
          if (next === 'data') return
          if (structureEditing && (next === 'columns' || next === 'indexes' || next === 'constraints' || next === 'comment')) lastEditSubRef.current = next
          onSub(next)
        }}
        lastEditSub={lastEditSubRef.current}
      />}
    </div>
    <aside className={`db-object-detail-side${detailPanelOpen ? ' is-open' : ''}`}>
      {detailPanelOpen && <div className="db-object-detail-panel" role="dialog" aria-label={viewOnly ? '视图详情' : '表详情'}>
        <div className="db-inline-side-head">
          <div className="db-inline-side-tabs" role="tablist" aria-label="详情分类">
            <button type="button" role="tab" aria-selected={detailPanelTab === 'detail'} className={detailPanelTab === 'detail' ? 'is-active' : ''} onClick={() => setDetailPanelTab('detail')}>{viewOnly ? '视图详情' : '表详情'}</button>
            <button type="button" role="tab" aria-selected={detailPanelTab === 'ddl'} className={detailPanelTab === 'ddl' ? 'is-active' : ''} onClick={() => setDetailPanelTab('ddl')}>建表语句</button>
          </div>
          <button type="button" className="db-inline-side-close" title="关闭详情" aria-label="关闭详情" onClick={() => { setDetailPanelOpen(false); setDetailPanelTab('detail') }}><X size={14} strokeWidth={1.8}/></button>
        </div>
        <div className="db-inline-side-body">
          {detailPanelTab === 'detail' ? <div className="db-selection-scroll db-selection-detail-scroll db-inline-side-info">
            <TableInformation
              table={table}
              kind={viewOnly ? 'view' : 'table'}
              schema={schema}
              record={record}
              stats={statsState}
              fieldCount={fieldCount ?? '—'}
              comment={headerTableComment}
              structure={viewOnly ? undefined : {
                loading: metaBusy,
                primaryKeys: keys,
                indexes: detail?.indexes,
                constraints: detail?.constraints,
              }}
              error={metaError || detailColumnsUnavailable || undefined}
              canEditComment={canEditTableComment}
              editDisabled={!connection.live || structurePreparing}
              onEditComment={() => void editTableCommentFromPanel()}
            />
          </div> : <StructureDdlView
            ddl={tableDefinitionText(definition)}
            reason={definition ? (tableDefinitionReason(definition) || '建表语句为空。') : ''}
            busy={definitionBusy || (!!connection.live && !definition && !definitionError)}
            error={definitionError}
            dialectLabel={dialectLabel}
            onCopy={() => void copy(tableDefinitionText(definition))}
            onDownload={() => {
              const text = tableDefinitionText(definition)
              if (text) downloadBlob(text, `${table}-definition.sql`)
            }}
            onRefresh={() => void loadDefinition(true)}
          />}
        </div>
        <div className="db-inline-side-foot">
          <button type="button" className="db-inline-side-foot-btn" title="复制表名" aria-label="复制表名" onClick={() => void copy(table)}><Copy size={13} strokeWidth={1.7}/></button>
          <button type="button" className="db-inline-side-foot-btn" title="刷新详情" aria-label="刷新详情" disabled={metaBusy || definitionBusy || !connection.live} onClick={() => refreshDetailPanel(detailPanelTab)}>
            <RefreshCw size={13} strokeWidth={1.7} className={detailPanelTab === 'ddl' && definitionBusy ? 'db-spin' : undefined}/>
          </button>
          {connection.live && <button type="button" className="db-inline-mini-btn" onClick={() => setDumpOpen(true)}>导出 SQL…</button>}
        </div>
      </div>}
      <div className="db-detail-rail" role="toolbar" aria-label="详情图标轨">
        <button type="button" className={`db-detail-rail-btn${detailPanelOpen ? ' is-active' : ''}`} title={detailPanelOpen ? '收起详情' : '展开详情'} aria-label={detailPanelOpen ? '收起详情' : '展开详情'} aria-expanded={detailPanelOpen}
          onClick={() => { if (detailPanelOpen) { setDetailPanelOpen(false); setDetailPanelTab('detail') } else setDetailPanelOpen(true) }}>
          {detailPanelOpen ? <ChevronRight size={15} strokeWidth={1.8}/> : <ChevronLeft size={15} strokeWidth={1.8}/>}
        </button>
        <span className="db-detail-rail-sep" aria-hidden="true"/>
        <button type="button" className={`db-detail-rail-btn${detailPanelOpen ? ' is-active' : ''}`} title={viewOnly ? '视图详情' : '表详情'} aria-label={viewOnly ? '视图详情' : '表详情'} aria-pressed={detailPanelOpen}
          onClick={() => { if (detailPanelOpen && detailPanelTab === 'ddl') setDetailPanelTab('detail'); else if (!detailPanelOpen) { setDetailPanelTab('detail'); setDetailPanelOpen(true) } }}>
          <Table2 size={15} strokeWidth={1.7}/>
        </button>
      </div>
    </aside>
    {dumpOpen && <SqlDumpDialog bridge={bridge} connection={connection} schema={schema} tables={[{ name: table }]} initialSelection={[table]} onClose={() => setDumpOpen(false)} />}
    {csvOpen && canImportCsv && <CsvImportDialog
      bridge={bridge}
      connection={connection}
      schema={schema}
      table={table}
      columns={csvColumns}
      batchSize={csvBatchSize}
      ensure={ensureMaintenance}
      isCurrent={() => ownsResult(csvEpoch)}
      onClose={() => setCsvOpen(false)}
      onImported={() => {
        cache?.invalidateTable(connection, schema, table)
        if (!ownsResult(csvEpoch)) return
        setChanged({})
        setDraftRows([])
        setEditing(undefined)
        setSelected(undefined)
        void loadMeta(true, true)
        void loadData(applied, { keepScroll: true })
      }} />}
    {structureSubmitOpen && canMaintainStructure && structureEditing && <StructureSubmitDialog
      table={table}
      dialect={connection.dialect}
      dialectLabel={dialectLabel}
      changes={structureChangeList}
      review={structurePreview}
      previewBusy={structurePreviewBusy}
      previewError={structurePreviewError}
      actionError={structureActionError}
      executing={structureExecuting}
      onClose={() => { if (!structureExecuting) setStructureSubmitOpen(false) }}
      onSubmit={() => void executeStructure()}
      onCopySql={sql => void copy(sql)}
    />}
    {confirmWrite && <ConfirmWriteDialog
      busy={saving}
      error={hint}
      onCancel={() => { if (!saving) { setConfirmWrite(false); setHint('') } }}
      onConfirm={() => void confirmSave()}
    />}
  </div>
}
