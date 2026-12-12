import {ResourceReadState} from './workspace/parts/feedback/resource-read-state.tsx'
import {ResourceHeading} from './workspace/parts/layout/resource-list.tsx'
import {ResourceActions} from './workspace/parts/controls/resource-actions.tsx'
import {ResourceFilter,ResourceFilters} from './workspace/parts/layout/resource-filters.tsx'
import {useWorkspaceMemory,useWorkspaceUsage,useWorkspaceVisible} from './workspace/parts/retained-workspace.tsx'
import {MenuSurface} from './workspace/parts/overlay/menu.tsx'
import type {MenuAnchor} from './workspace/parts/overlay/floating-surface.tsx'
import {copyText} from './workspace/parts/feedback/clipboard.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { isBinaryCell, type DataGridHandle } from './data-grid.tsx'
import { UnknownGridNotice } from './sql/unknown-grid-notice.tsx'
import { QueryResultFrame, type QueryResultPane } from './workspace/parts/layout/query-result-frame.tsx'
import { QueryResultGrid } from './query-result-grid.tsx'
import { ResultRowDeleteButton } from './row-delete-button.tsx'
import { ConfirmWriteDialog } from './confirm-write-dialog.tsx'
import { executeDmlOp } from './execute-dml.ts'
import { useGridSave } from './sql/use-grid-save.ts'
import { environmentLabel, isCatalogView, canManualWrite, normalizeEnvironment, type CatalogResult, type Connection, type Result, type WorkspaceBridge } from '../shared/workbench.ts'
import { resolvePrimaryKeys } from '../shared/primary-keys.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { indexRowsFromCatalog } from './catalog-indexes.ts'
import { gridDraftOperations, commitCellChange, rowKey as gridRowKey, rowObject, selectedCellValue as gridSelectedCellValue } from './editable-grid-state.ts'
import { ResultExportButtons } from './results.tsx'
import { StructureForm } from './structure-form.tsx'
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

export const objectWorkspaceMemoryKey = (schema: string, table: string) => 'object:' + JSON.stringify([schema, table])

/** 对象页子页签：数据 / 字段 / 索引 / 结构（字段+主键+索引合到一屏，表右键「查看表结构」直达）。 */
export type ObjectSub = 'data' | 'columns' | 'indexes' | 'structure'

export function ObjectWorkspace({
  bridge, connection, schema, table, isView, sub, cache, active = true, onSub, onStatus, onDirty, navigationId,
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
}) {
  const workspaceVisible=useWorkspaceVisible();active=active&&workspaceVisible
  const memory=useWorkspaceMemory<{identity:string}>(objectWorkspaceMemoryKey(schema, table))
  const [filter, setFilter] = useState('')
  const [applied, setApplied] = useState({ filter: '', sortField: '', sortOrder: null as 'ASC' | 'DESC' | null, page: 1 })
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
  const [busy, setBusy] = useState(false)
  const [metaBusy, setMetaBusy] = useState(false)
  const [error, setError] = useState('')
  const [metaError, setMetaError] = useState('')
  const [hint, setHint] = useState('')
  const [fieldMenu,setFieldMenu]=useState<MenuAnchor&{name:string}>()
  const [maintenanceReason, setMaintenanceReason] = useState('')
  const [capabilityBusy, setCapabilityBusy] = useState(false)
  const [capability, setCapability] = useState<MaintenanceCapability>()
  const [structureOpen, setStructureOpen] = useState(false)
  const [csvOpen, setCsvOpen] = useState(false)

  const [changed, setChanged] = useState<Record<string, Record<string, string | null>>>({})
  const [draftRows, setDraftRows] = useState<{ id: string; values: Record<string, string | null> }[]>([])
  const [selected, setSelected] = useState<{ row: number; col: number }>()
  const [editing, setEditing] = useState<{ row: number; col: number }>()
  // 编辑框里已改但还没提交的值：让页脚保存/撤销在输入过程中就可用，不必先点出单元格。
  const [editingDirty, setEditingDirty] = useState(false)
  const [dataPane, setDataPane] = useState<QueryResultPane>('result')
  const running = useRef<AbortController | null>(null)
  const requestSequence = useRef(0)
  // Visibility changes do not change the owner of a result or an in-flight read.
  const viewIdentity = JSON.stringify([connection.id, connection.generation, schema, table])
  const loadIdentity=JSON.stringify([connection.id,schema,table])
  useWorkspaceUsage(result,busy,Object.keys(changed).length>0||draftRows.length>0)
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
  const dirty = Object.keys(changed).length > 0 || draftRows.length > 0 || editingDirty
  const { confirm, confirmation } = useWorkbenchConfirm()
  const confirmLeave = () => confirm({ title: '放弃对象修改', body: '表数据有未保存更改，确定关闭页签？', confirmLabel: '放弃修改' })
  useNavigationGuard(navigationId || `object:${viewIdentity}`, dirty, confirmLeave, connection.id)
  useEffect(() => { onDirty?.(dirty) }, [dirty])
  // 编辑结束（提交/取消/结果失效）后由网格上报 false；这里兜底，防止 editing 被外部清空时残留。
  useEffect(() => { if (!editing) setEditingDirty(false) }, [editing])
  const guardUnsaved = () => {
    if (!hasUnsaved()) return false
    setHint('有未保存的修改，请先保存或撤销后再刷新、筛选、排序或翻页。')
    return true
  }
  const discardEdits = () => {
    const uncertain = gridSave.discard()
    setChanged({})
    setDraftRows([])
    setEditing(undefined)
    setHint('已撤销本页未保存修改。')
    if (uncertain) { setResult(undefined); void loadData(applied, { verifyUnknown: true }) }
  }
  const selectedValue = () => {
    if (!result || selected === undefined) return null
    if (selected.row < 0) return draftRows[-selected.row - 1]?.values[result.columns[selected.col]] ?? null
    return gridSelectedCellValue(result, keys, changed, selected)
  }
  const loadMeta = async (refresh = false, columnsOnly = false) => {
    if (!connection.live) return
    const epoch = viewEpoch.current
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
    finally { if (mounted.current && epoch === viewEpoch.current) setMetaBusy(false) }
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
  // 结构页 = 字段 + 索引一屏。串行加载：两个 load 各自控制 metaBusy 并整体覆盖 detail，
  // 并行会互相盖掉对方（loadIndexes 落盘时用的是闭包里旧的 detail）。
  const loadStructure = async (refresh = false) => {
    const epoch = viewEpoch.current, identity = viewIdentity
    await loadMeta(refresh, true)
    if (!mounted.current || epoch !== viewEpoch.current || identity !== viewRef.current) return
    if (!viewOnly) await loadIndexes(refresh)
  }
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
      const next = await bridge.browse(connection, {
        schema, table, page:state.page-1, filterSql:state.filter,
        ...(state.sortField && state.sortOrder ? {sort:{column:state.sortField,direction:state.sortOrder}} : {}),
      }, controller.signal)
      if (request !== requestSequence.current) return
      resultEpoch.current = version
      resultIdentity.current = viewIdentity
      setApplied(state)
      setResult(next)
      memory.save({identity:loadIdentity})
      gridSave.verifiedRead()
      setDataPane('result')
      onStatus({ rows: next.rows.length, elapsedMs: next.elapsedMs, failed: false, message: table })
      if (writable && bridge.maintenance) void checkCapability(version)
    } catch (e) {
      if (request !== requestSequence.current) return
      const message = e instanceof Error ? e.message : '查询失败'
      setError(message)
      setDataPane('result')
      onStatus({ failed: true, message })
    } finally {
      if (request === requestSequence.current) {
        running.current = null
        setBusy(false)
      }
    }
  }
  useEffect(() => {
    // 维护入口已删除：切换目标表/连接只丢弃本地能力快照，宿主槽位由写入前的惰性重绑接管。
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
    setStructureOpen(false)
    setCsvOpen(false)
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
    if (!active || !connection.live) return
    // 结构页 = 字段 + 索引一屏。
    if (sub === 'structure') void loadStructure()
    else if (sub === 'indexes') void loadIndexes()
    else if (sub === 'columns') void loadMeta(false, true)
  }, [active, connection.id, connection.generation, connection.live, schema, table, sub, viewOnly])
  useEffect(() => {
    const pos = restoreScroll.current
    if (!pos || !result) return
    restoreScroll.current = null
    requestAnimationFrame(() => gridRef.current?.setScroll(pos))
  }, [result])
  const query = () => { if (guardUnsaved()) return; void loadData({ ...applied, filter, page: 1 }) }
  const clearQuery = () => { if (guardUnsaved()) return; setFilter(''); void loadData({ filter: '', sortField: '', sortOrder: null, page: 1 }) }
  const sortBy = (column: string) => {
    if (guardUnsaved()) return
    const nextOrder: 'ASC' | 'DESC' | null = applied.sortField !== column ? 'ASC' : applied.sortOrder === 'ASC' ? 'DESC' : applied.sortOrder === 'DESC' ? null : 'ASC'
    const next = { ...applied, sortField: nextOrder ? column : '', sortOrder: nextOrder, page: 1 }
    void loadData(next)
  }
  const turnPage = (delta: number) => { if (guardUnsaved()) return; void loadData({ ...applied, page: Math.max(1, applied.page + delta) }) }
  const refreshData = () => { if (guardUnsaved()) return; void loadData(applied, { keepScroll: true }) }
  const copy=async(text:string)=>setHint(await copyText(text)?'已复制':'复制失败，请选中文字复制')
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
    setChanged(old => commitCellChange(result, keys, old, pos, value))
  }
  const save = async () => {
    if (!ownsResult()) { setHint('原结果和草稿已冻结，请撤销后重新查询。'); return }
    if (uncertainSave.current) { setHint('上次写入结果未知，请核验并撤销旧草稿、刷新结果后重新编辑。'); return }
    if (!result) { setHint('当前结果仅支持查看。'); return }
    if (!capability?.canUpdate && !capability?.canInsert) {
      setHint(capability?.updateReason || capability?.reason || '当前结果仅支持查看。'); return
    }
    const gate = await ensureMaintenance()
    if (!gate.ok) { setHint(gate.reason); return }
    const { operations: ops, error } = gridDraftOperations({ result, drafts: draftRows, changed, rowKey })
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
      committed: op => {
        if (op.draftId) setDraftRows(rows => rows.filter(row => row.id !== op.draftId))
        if (op.rowKey) setChanged(rows => { const next = { ...rows }; delete next[op.rowKey!]; return next })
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
      if (draftIndexes.length) setDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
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
    if (prepared && draftIndexes.length) setDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
  }
  const catalogIdentityColumns = (detail?.columns || []).filter(isGeneratedColumn).map(column => String(column.name))
  const identityColumns = capability?.identityColumns?.length ? capability.identityColumns : catalogIdentityColumns
  const editableColumns = capability?.columns.filter(column => column.editable).map(column => column.resultColumn)
  const insertableColumns = capability?.columns.filter(column => column.sourceColumn && (capability.insertColumns || []).includes(column.sourceColumn)).map(column => column.resultColumn)
  // CSV 导入只在可写、可新增、且方言支持单条多行 INSERT 时出现；Oracle 两族保持关闭。
  const canImportCsv = writable && !!bridge.maintenance && !!capability?.canInsert
    && dialectCapabilities(connection.dialect).supportsBatchInsert === true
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
      })
    }
    return list
  }, [capability, detail])
  // 宽表在 SQL Server 上会先撞 2100 个绑定参数上限：批次按可导入列数缩小，仍不超过 100 行。
  const csvBatchSize = useMemo(() => batchSizeFor(
    csvColumns.filter(column => column.allowed !== false).length,
    dialectCapabilities(connection.dialect).batchParameterLimit ?? 65535,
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
    setDraftRows(old => [...old, { id: crypto.randomUUID(), values: {} }])
  }
  const structureText = (detail?.columns || []).map(column => {
    const bits = [String(column.name), String(column.type || '')]
    if (String(column.nullable) === 'NO' || String(column.nullable) === 'N') bits.push('NOT NULL')
    if (String(column.key || column.columnKey) === 'PRI') bits.push('PRIMARY KEY')
    if (/auto_increment/i.test(String(column.extra || ''))) bits.push('AUTO_INCREMENT')
    if (column.defaultValue !== undefined && column.defaultValue !== null) bits.push(`DEFAULT ${column.defaultValue}`)
    if (column.comment) bits.push(`COMMENT '${column.comment}'`)
    return bits.join(' ')
  }).join('\n')
  const indexes = indexRowsFromCatalog(detail)
  const indexSection = detail?.indexes
  const partialIndexWarning = indexSection?.status === 'partial'
    ? indexSection.reason || '索引结果达到探测上限，结构信息不完整。'
    : undefined
  // 结果列 → 目录字段只查一次：字段注释与类型原先各做一遍 find。
  const catalogColumns = new Map<string, Record<string, unknown>>()
  for (const column of detail?.columns || []) {
    if (typeof column.name === 'string' && !catalogColumns.has(column.name)) catalogColumns.set(column.name, column)
  }
  return <div className="db-object-tab">
    {confirmation}
    {fieldMenu&&<MenuSurface anchor={fieldMenu} close={()=>setFieldMenu(undefined)} label="字段操作"><button role="menuitem" onClick={()=>void copy(fieldMenu.name)}>复制字段名</button></MenuSurface>}
    {unknownWrite && <UnknownGridNotice snapshot={unknownWrite} connection={connection} onOpenTarget={() => onSub('data')} onRefresh={discardEdits} />}
    <ResourceHeading title={table} summary={schema}/><div className="db-object-subnav">
      <div className="db-result-tabs">
        <button className={sub === 'data' ? 'is-active' : ''} onClick={() => onSub('data')}>数据</button>
        <button className={sub === 'structure' ? 'is-active' : ''} onClick={() => onSub('structure')}>结构</button>
        <button className={sub === 'columns' ? 'is-active' : ''} onClick={() => onSub('columns')}>字段</button>
        {!viewOnly && <button className={sub === 'indexes' ? 'is-active' : ''} onClick={() => onSub('indexes')}>索引</button>}
      </div>
      {/* 可发现性补充（设计稿无此提示）：只在真正可编辑时露出，不新增开关。 */}
      {writable && !maintenanceReason && capability?.canUpdate && <span className="db-grid-edit-tip">双击单元格可编辑</span>}
    </div>
    {error && sub !== 'data' && <ResourceError message={error}/>}
    {hint && sub !== 'data' && <p className="db-info-note" role="status">{hint}</p>}
    <div hidden={sub !== 'data'} style={sub === 'data' ? {display:'contents'} : undefined}>
      <ResourceFilters onSubmit={e => { e.preventDefault(); query() }}>
        <ResourceFilter label="Filter"><input aria-label="Filter" value={filter} onChange={e => setFilter(e.target.value)} placeholder="status = 1 AND username LIKE '%test%'" /></ResourceFilter>
        <ResourceActions items={[
          {id:'query',label:'查询',priority:'primary',disabled:busy||!connection.live,onClick:()=>query()},
          {id:'clear',label:'清空',disabled:busy,onClick:clearQuery},
        ]}/>
      </ResourceFilters>
      {!writable && <p className="db-info-note">{normalizeEnvironment(connection.environment) === 'unset'
        ? '该连接未设置环境，当前只读；请在连接设置中显式选择 SIT 或 UAT 后再编辑。'
        : `当前连接权限为 ${environmentLabel[normalizeEnvironment(connection.environment)]}，对象页数据只读；如需编辑请在连接设置中改用 SIT 或 UAT 连接。`}</p>}
      <ResourceReadState busy={busy} error={error} hasContent={!!result}/>
      {result && resultIdentity.current !== viewIdentity && !busy && <p className="db-info-note">历史结果，刷新后可恢复维护。</p>}
      <QueryResultFrame
        pane={dataPane}
        onPaneChange={setDataPane}
        summary={<span>本页 {result?.rows.length || 0} 行{result ? ` · ${result.elapsedMs} ms` : ''} · 第 {applied.page} 页{result?.timings && ` · 排队 ${result.timings.queueMs ?? 0} ms · 会话 ${result.timings.acquireMs ?? 0} ms · 执行 ${result.timings.executeMs ?? 0} ms`}</span>}
        footClassName="db-object-result-foot"
        exportActions={result ? <ResultExportButtons result={result}/> : undefined}
        actions={<>
          <span className="db-result-pager">
            <button type="button" className="db-maintenance-small" disabled={busy || !connection.live || applied.page <= 1} onClick={() => turnPage(-1)}>上一页</button>
            <button type="button" className="db-maintenance-small" disabled={busy || !connection.live || !result || result.rows.length < DEFAULT_QUERY_PAGE_SIZE} onClick={() => turnPage(1)}>下一页</button>
            <button type="button" className="db-maintenance-small" disabled={busy || !connection.live} onClick={refreshData}>刷新</button>
            {hint && <span className="db-muted db-query-result-hint" role="status" title={hint}>{hint}</span>}
          </span>
          <span className="db-result-tools">
            {writable && (capabilityBusy
              ? <span className="db-muted">正在检查维护能力…</span>
              : maintenanceReason ? <span title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span> : null)}
            {writable && <button type="button" className="db-maintenance-small" title={capability?.insertReason} disabled={busy || !capability?.canInsert} onClick={() => void addRow()}>新增</button>}
            {writable && canImportCsv && <button type="button" className="db-maintenance-small" title={`每批最多 ${csvBatchSize} 行，失败即停`} disabled={busy || saving} onClick={() => void openCsv()}>导入 CSV</button>}
            {writable && <ResultRowDeleteButton variant="text" extraDisabled={busy || !capability?.canDelete} hint={capability?.deleteReason} />}
            {writable && <button type="button" className="db-maintenance-small" disabled={busy || saving || !hasUnsaved()} onClick={() => void save()}>保存</button>}
            {writable && !unknownWrite && <button type="button" className="db-maintenance-small" disabled={busy || !hasUnsaved()} onClick={discardEdits}>{uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销修改'}</button>}
          </span>
        </>}
        message={<pre className="db-cell-detail">{error || (busy ? '正在读取数据…' : '没有消息。')}</pre>}
        empty={<p className="db-muted db-query-result-empty">{busy ? '正在读取数据…' : '没有返回行。'}</p>}
      >
        {result ? <QueryResultGrid valueContext={connection.dialect==='oracle' && ownsResult()?{bridge,connection,schema,table,capability,onApplied:refreshData}:undefined} ref={gridRef} result={result} readOnly={!ownsResult() || uncertainSave.current || !writable || !capability?.canUpdate} allowInsert={ownsResult() && !uncertainSave.current && writable && !!capability?.canInsert} primaryKeys={keys} changed={changed} draftRows={draftRows}
          autoIncrement={identityColumns} editableColumns={editableColumns} insertableColumns={insertableColumns} selected={selected} editing={editing} sortField={applied.sortField} sortOrder={applied.sortOrder} onSort={sortBy} onSelect={setSelected}
          onEditStart={pos => { void ensureMaintenance().then(gate => { if (!gate.ok) { setHint(gate.reason); return } setEditing(pos); setSelected(pos) }) }}
          onEditBlocked={blockedEditHint}
          onDetailEdit={setSelected}
          onEditCommit={commitCell} onEditCancel={() => setEditing(undefined)} onEditDirty={setEditingDirty} onRowSelect={row => setSelected({ row, col: 0 })}
          onDraftChange={(id, column, value) => { setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row)); setEditing(undefined) }}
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
          extraMenu={pos => {
            const cellValue = pos.row < 0 ? draftRows[-pos.row - 1]?.values[result.columns[pos.col]] ?? null : result.rows[pos.row]?.[pos.col] ?? null
            const canWrite = ownsResult() && !uncertainSave.current && writable && (pos.row < 0 ? capability?.canInsert : capability?.canUpdate) && !isBinaryCell(result, pos.col, cellValue)
            return <>
              {!!keys.length && pos.row >= 0 && <button type="button" onClick={() => void copy(keys.map(key => String(result.rows[pos.row][result.columns.indexOf(key)])).join(','))}>复制主键值</button>}
              {canWrite && pos.row < 0 && <button type="button" onClick={() => setDraftRows(old => old.map((row, i) => { if (-(i + 1) !== pos.row) return row; const values = { ...row.values }; delete values[result.columns[pos.col]]; return { ...row, values } }))}>使用默认值</button>}
              {canWrite && <button type="button" onClick={() => pos.row < 0 ? setDraftRows(old => old.map((row, i) => -(i + 1) === pos.row ? { ...row, values: { ...row.values, [result.columns[pos.col]]: null } } : row)) : commitCell(pos, null)}>设置为 NULL</button>}
              {canWrite && <button type="button" onClick={() => pos.row < 0 ? setDraftRows(old => old.map((row, i) => -(i + 1) === pos.row ? { ...row, values: { ...row.values, [result.columns[pos.col]]: '' } } : row)) : commitCell(pos, '')}>设置为空字符串</button>}
            </>
          }}
          detailColumn={selected !== undefined ? result.columns[selected.col] : undefined}
          detailValue={selected !== undefined ? selectedValue() : undefined}
          detailEditable={ownsResult() && !uncertainSave.current && writable && selected !== undefined && (selected.row < 0 ? !!capability?.canInsert : !!capability?.canUpdate) && !identityColumns.includes(result.columns[selected.col]) && (!editableColumns || editableColumns.includes(result.columns[selected.col]))}
          onDetailApply={text => {
            if (!selected) return
            if (selected.row < 0) {
              const id = draftRows[-selected.row - 1]?.id
              if (id) setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [result.columns[selected.col]]: text } } : row))
              return
            }
            commitCell(selected, text)
          }} /> : null}
      </QueryResultFrame>
    </div>
    {sub === 'columns' && <div className="db-meta-pane">
      <ResourceActions items={[
        ...(canMaintainStructure?[{id:'structure',label:'维护表结构',onClick:()=>setStructureOpen(true)}]:[]),
        {id:'refresh',label:'刷新',disabled:metaBusy||!connection.live,onClick:()=>void loadMeta(true, true)},
        {id:'copy',label:'复制表结构',onClick:()=>void copy(structureText)},
      ]}/>
      {!writable && <p className="db-info-note">{viewOnly ? '视图结构只允许查看。' : '只读权限连接不能修改表结构；需改用 SIT 或 UAT 连接。'}</p>}
      <ResourceReadState busy={metaBusy} error={metaError} hasContent={!!detail?.columns?.length}/>
      <div className="db-grid-scroll"><table className="db-grid"><thead><tr><th>字段</th><th>类型</th><th>NULL</th><th>KEY</th><th>默认值</th><th>Extra</th><th>注释</th></tr></thead>
        <tbody>{(detail?.columns || []).map(column => <tr key={String(column.name)}>
          <td><button className="db-text-button" title={String(column.name)} onContextMenu={event=>{event.preventDefault();setFieldMenu({element:event.currentTarget,...(event.clientX||event.clientY?{x:event.clientX,y:event.clientY}:{}),name:String(column.name)})}} onKeyDown={event=>{if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();setFieldMenu({element:event.currentTarget,name:String(column.name)})}}}>{String(column.name)}</button></td>
          <td>{String(column.type || '')}</td><td>{String(column.nullable ?? '')}</td><td>{String(column.key || column.columnKey || '')}</td>
          <td>{column.defaultValue === undefined || column.defaultValue === null ? 'NULL' : String(column.defaultValue)}</td>
          <td>{String(column.extra || '')}</td>
          <td>{String(column.comment ?? '')}</td>
        </tr>)}</tbody></table></div>
    </div>}
    {sub === 'indexes' && <div className="db-meta-pane">
      <ResourceActions items={[{id:'refresh',label:'刷新',disabled:metaBusy||!connection.live,onClick:()=>void loadIndexes(true)}]}/>
      <ResourceReadState busy={metaBusy} error={metaError} hasContent={!!indexes.length}/>
      {indexSection?.status === 'unavailable'
        ? <p className="db-warning-note">{indexSection.reason}</p>
        : <>{partialIndexWarning && <p className="db-warning-note">{partialIndexWarning}</p>}
          <div className="db-grid-scroll"><table className="db-grid"><thead><tr><th>索引名</th><th>类型</th><th>是否唯一</th><th>字段</th></tr></thead>
          <tbody>{indexes.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.type}</td><td>{item.unique}</td><td>{item.columns}</td></tr>)}</tbody></table></div></>}
    </div>}
    {sub === 'structure' && <div className="db-meta-pane">
      <ResourceActions items={[
        ...(canMaintainStructure?[{id:'structure',label:'维护表结构',onClick:()=>setStructureOpen(true)}]:[]),
        {id:'refresh',label:'刷新',disabled:metaBusy||!connection.live,onClick:()=>void loadStructure(true)},
        {id:'copy',label:'复制表结构',onClick:()=>void copy(structureText)},
      ]}/>
      {!writable && <p className="db-info-note">{viewOnly ? '视图结构只允许查看。' : '只读权限连接不能修改表结构；需改用 SIT 或 UAT 连接。'}</p>}
      <ResourceReadState busy={metaBusy} error={metaError} hasContent={!!detail?.columns?.length}/>
      {/* 一个滚动口装两张表：结构页要整页滚动，否则第二张表会被 .db-meta-pane 的 overflow:hidden 裁掉。 */}
      <div className="db-grid-scroll">
        <table className="db-grid"><thead><tr><th>字段</th><th>类型</th><th>NULL</th><th>KEY</th><th>默认值</th><th>Extra</th><th>注释</th></tr></thead>
          <tbody>{(detail?.columns || []).map(column => <tr key={String(column.name)}>
            <td><button className="db-text-button" title={String(column.name)} onContextMenu={event=>{event.preventDefault();setFieldMenu({element:event.currentTarget,...(event.clientX||event.clientY?{x:event.clientX,y:event.clientY}:{}),name:String(column.name)})}} onKeyDown={event=>{if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')){event.preventDefault();setFieldMenu({element:event.currentTarget,name:String(column.name)})}}}>{String(column.name)}</button></td>
            <td>{String(column.type || '')}</td><td>{String(column.nullable ?? '')}</td><td>{String(column.key || column.columnKey || '')}</td>
            <td>{column.defaultValue === undefined || column.defaultValue === null ? 'NULL' : String(column.defaultValue)}</td>
            <td>{String(column.extra || '')}</td>
            <td>{String(column.comment ?? '')}</td>
          </tr>)}</tbody></table>
        {!viewOnly && <>
          <p className="db-info-note">索引</p>
          {indexSection?.status === 'unavailable'
            ? <p className="db-warning-note">{indexSection.reason}</p>
            : <>{partialIndexWarning && <p className="db-warning-note">{partialIndexWarning}</p>}
              <table className="db-grid"><thead><tr><th>索引名</th><th>类型</th><th>是否唯一</th><th>字段</th></tr></thead>
              <tbody>{indexes.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.type}</td><td>{item.unique}</td><td>{item.columns}</td></tr>)}</tbody></table></>}
        </>}
      </div>
    </div>}
    {csvOpen && canImportCsv && <CsvImportDialog
      bridge={bridge}
      connection={connection}
      schema={schema}
      table={table}
      columns={csvColumns}
      batchSize={csvBatchSize}
      ensure={ensureMaintenance}
      onClose={() => setCsvOpen(false)}
      onImported={() => {
        cache?.invalidateTable(connection, schema, table)
        setChanged({})
        setDraftRows([])
        setEditing(undefined)
        setSelected(undefined)
        void loadMeta(true, true)
        void loadData(applied, { keepScroll: true })
      }} />}
    {confirmWrite && <ConfirmWriteDialog
      busy={saving}
      error={hint}
      onCancel={() => { if (!saving) { setConfirmWrite(false); setHint('') } }}
      onConfirm={() => void confirmSave()}
    />}
    {structureOpen && canMaintainStructure && <StructureForm bridge={bridge} connection={connection} schema={schema} table={table} metadata={detail}
      onClose={() => setStructureOpen(false)}
      onChanged={() => {
        setStructureOpen(false)
        setChanged({})
        setDraftRows([])
        setEditing(undefined)
        setSelected(undefined)
        cache?.invalidateTable(connection, schema, table)
        void loadMeta(true, true)
        void loadData(applied, { keepScroll: true })
      }} />}
  </div>
}
