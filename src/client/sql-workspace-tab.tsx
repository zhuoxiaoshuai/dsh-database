import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import {useTabVisible,useTabUsage} from './workspace/tab-host.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { UnknownGridNotice } from './sql/unknown-grid-notice.tsx'
import { SqlReceipts } from './sql/sql-receipts.tsx'
import { SqlRunWorkspace } from './sql-run-workspace.tsx'
import { SqlTabResultActions } from './sql/sql-tab-result-actions.tsx'
import { useSqlTabKnowledgeHeader } from './sql/sql-tab-knowledge-header.tsx'
import { SqlPickersSlot } from './sql-pickers-slot.tsx'
import { SqlResultSummary } from './sql/sql-result-summary.tsx'
import { SqlTabSaveDialog } from './sql/sql-tab-save-dialog.tsx'
import { isBinaryCell } from './data-grid.tsx'
import { QueryResultFrame, type QueryResultPane } from './workspace/parts/layout/query-result-frame.tsx'
import { ResultSetTabs } from './sql-result-section.tsx'
import { NoticeToast } from './workspace/parts/feedback/notice-toast.tsx'
import { QueryResultGrid } from './query-result-grid.tsx'
import { useOracleResultRefs } from './oracle-value-panel.tsx'
import { useWorkspaceStructure } from './workspace-structure-context.tsx'
import { structureScopeKey, targetMatchesScope } from './workspace-structure-scope.ts'
import { resultFoot, RESULT_FOOT_CLASS, RESULT_FOOT_KEEP } from './sql-result-foot.tsx'
import { ConfirmWriteDialog } from './confirm-write-dialog.tsx'
import { useWorkbenchConfirm } from './workspace/parts/overlay/confirm.tsx'
import { executeDmlOp } from './execute-dml.ts'
import { useGridSave } from './sql/use-grid-save.ts'
import { useTabExecution } from './sql/use-tab-execution.ts'
import { useQueryMaintenance } from './sql/use-query-maintenance.ts'
import { canReplaySqlRun, type SqlRunSnapshot} from './sql/run-snapshot.ts'
import { createSqlBatch, resultTabLabel, runSqlBatch, resolveRunStatements, summarizeBatchOutcome, type SqlStep } from '../shared/sql-batch.ts'
import { executionTargetSchema, canManualWrite, environmentLabel, normalizeEnvironment, isAbortError, type Result } from '../shared/workbench.ts'
import { classifyManualSql, stripLeadingComments, wrapExplainSql } from '../shared/sql-text.ts'
import { gridDraftOperations, commitCellChange, applySavedEdits, rowKey as gridRowKey, selectedCellValue as gridSelectedCellValue, type CellChanges } from './editable-grid-state.ts'
import { SQL_SPLIT_RATIO_DEFAULT } from './sql-pane-layout.ts'
import { ResultExportButtons, downloadResult } from './results.tsx'
import { ChartView } from './charts/chart-view.tsx'
import { collectAllPages } from './sql/export-all.ts'
import { archiveResultSet, type ArchivedResultSet } from './sql/result-sets.ts'
import { ArchivedResultView } from './sql/archived-result-view.tsx'
import type { SqlWorkspaceTabProps } from './sql/sql-workspace-tab-props.ts'
import { useSqlTabKnowledge } from './sql/use-sql-tab-knowledge.ts'
import { connectionTypeTag } from './workspace/shell/connection-meta.ts'

function SqlWorkspaceTabContents({
  bridge, connection, schema, schemas, cache, initialSql, tabId, tabName, savedExperience, binding, contentEpoch, templateReloadKey, active = true, onStatus, onSql, onSavedExperience, onBound, onTitle, onDirty, onSaveHandle, onCloseTab, onCompareMerge, onOpenSimilar, onSimilar, onSchemaChange, onConnect,
}: SqlWorkspaceTabProps) {
  const [sql, setSql] = useState(initialSql)
  useEffect(() => { setSql(initialSql) }, [tabId])
  const [selection, setSelection] = useState('')
  const cursorRef = useRef(0)
  const [pane, setPane] = useState<QueryResultPane>('message')
  const [message, setMessage] = useState('')
  // 用户需求（2026-11-14）：结果面板默认不显示，执行 SQL 后才出现。
  const [resultOpen, setResultOpen] = useState(false)
  const [ratio, setRatio] = useState(SQL_SPLIT_RATIO_DEFAULT)
  const tabRef = useRef<HTMLDivElement>(null)
  // 表结构选中态交给工作区右栏 dock：SQL 工具栏下拉、编辑器右键与右侧表结构面板共用同一目标。
  const structure = useWorkspaceStructure(tabId)
  const pickedTable = targetMatchesScope(structure.target, connection.id, schema) ? structure.target.table : ''
  const writable = canManualWrite(connection.environment)
  const [changed, setChanged] = useState<Record<string, Record<string, string | null>>>({})
  const [draftRows, setDraftRows] = useState<{ id: string; values: Record<string, string | null> }[]>([])
  const workspaceVisible=useTabVisible();active=active&&workspaceVisible
  const [editing, setEditing] = useState<{ row: number; col: number }>()
  // 编辑框里已改但还没提交的值：让页脚保存/撤销在输入过程中就可用，不必先点出单元格。
  const [editingDirty, setEditingDirty] = useState(false)
  const [gridHint, setGridHint] = useState('')
  const gridSave = useGridSave()
  const { saving, confirmWrite, setConfirmWrite, uncertainSave, unknownWrite } = gridSave
  // E §4 I3：busy 是渲染态，同一个事件循环里的第二次点击读到的仍是旧值；
  // 进入异步前先同步置位，才能拦住连按产生的第二次执行。
  const executionLock = useRef(false)
  // 列置顶只在页签内存里记（按结果列清单区分，条件/排序/分页不影响），不落盘、不跨页签。
  const columnViews = useRef(new Map<string, string[]>())
  const onSqlRef = useRef(onSql)
  onSqlRef.current = onSql
  // 弹窗预览与保存镜像统一由 useSqlTabKnowledge 持有。
  const verificationRead = useRef<{ sql: string; schema: string }>()
  // A hidden tab keeps its execution identity until its target changes or it closes.
  const viewIdentity = JSON.stringify([connection.id, connection.generation, schema, tabId])
  const knowledge = useSqlTabKnowledge({
    bridge, connection, schema, binding, tabName, active, templateReloadKey, contentEpoch, initialSql, savedExperience, viewIdentity,
    sql, setSql, onStatus, onTitle, onBound, onDirty, onCloseTab, onSaveHandle,
  })
  const {
    title, setTitle, meta, setMeta, remote, unavailable, similarHits, dirty,
    saveOpen, setSaveOpen, saveError, setSaveError,
    applyRemote, saveBound, saveAsNew,
  } = knowledge
  const { busy, setBusy, steps, setSteps, activeStep, setActiveStep, running, runSeq, viewRef, mounted,
    resultSnapshot, setResultSnapshot, snapshotRef, ownsSnapshot, staleResult, applyBatch } = useTabExecution(viewIdentity, onStatus)
  // 重挂恢复出已释放的历史步骤时自动展开结果区：否则只看到编辑器，不知道结果为何没了。
  // 仍保留「打开已有结果不自动展开」的既有行为——那类页签不会卸载重挂。
  useEffect(()=>{if(!steps.length)return;setPane('result');setResultOpen(true)},[])
  const { capability, setCapability, capabilityBusy, maintenanceReason, detectEditable: checkEditable, ensureMaintenance, invalidateCapability } = useQueryMaintenance(bridge, connection, viewIdentity, ownsSnapshot)
  useEffect(() => {
    setBusy(false)
    setEditing(undefined); setConfirmWrite(false)
  }, [viewIdentity])
  const [keepResults, setKeepResults] = useState(false)
  // 全量导出状态：undefined = 空闲；数值 = 已读取行数（按钮据此显示进度并允许取消）。
  const [exportRows, setExportRows] = useState<number>()
  const exportAbort = useRef<AbortController>()
  useEffect(() => () => exportAbort.current?.abort(), [])
  /** 陈旧结果提示改为浮动通知（用户 2026-11-15）：不占一行、可手动关闭；陈旧条件解除后重置。 */
  const [staleNoticeClosed, setStaleNoticeClosed] = useState(false)
  useEffect(() => { if (!staleResult) setStaleNoticeClosed(false) }, [staleResult])
  const [archived, setArchived] = useState<ArchivedResultSet[]>([])
  // 当前结果与归档由同一页签共同持有：只统计一次， pending/ dirty 仍保护整个页签。
  const workspacePayload = useMemo(() => [steps, archived], [steps, archived])
  useTabUsage(workspacePayload, busy || saving, Object.keys(changed).length > 0 || draftRows.length > 0)
  const oracleContext = connection.dialect === 'oracle'
    ? { bridge, connection, schema: capability?.schema || schema, table: capability?.table, capability }
    : undefined
  const retainedResults = useMemo(() => [...steps, ...archived.flatMap(set => set.steps)]
    .flatMap(step => step.result ? [step.result] : []), [steps, archived])
  useOracleResultRefs(oracleContext, retainedResults)
  const [viewing, setViewing] = useState<string>()
  const archiveNo = useRef(0)
  const viewingSet = archived.find(set => set.id === viewing)
  const result = steps[activeStep]?.result
  const resultRef = useRef(result), activeStepRef = useRef(activeStep)
  resultRef.current = result; activeStepRef.current = activeStep
  const singleSelect = steps.length === 1 && steps[0]?.status === 'ok' && steps[0]?.kind === 'select'
  useEffect(() => { onSqlRef.current(sql) }, [sql])
  const pickTable = (name: string) => {
    structure.pick(name ? { connectionId: connection.id, schema, table: name } : null, structureScopeKey(connection.id, schema))
  }
  // SQL 编辑器右键表名 →「显示表格」：与表结构下拉走同一份表结构目标，归属连接固定为当前页签连接。
  const showTable = (target: { schema: string; table: string }) => {
    if (target.schema !== schema) onSchemaChange(target.schema)
    structure.pick({ connectionId: connection.id, schema: target.schema, table: target.table }, structureScopeKey(connection.id, target.schema))
  }
  const detectEditable = (text: string, result: Result, target = schema, snapshot = snapshotRef.current) => checkEditable(text, result, target, snapshot)
  const runSql = async (text: string, signal: AbortSignal, target = schema, page?: number) => {
    // 目标只解析一次。Oracle 的 connection.database 是 Service Name，不能承载「当前 Schema」：
    // 解析结果用于预览回退路径，真实下发由 bridge 用同一个函数对同一份原始连接再算一次。
    const context = { ...connection, database: executionTargetSchema(connection, target) }
    // 翻页只对「单表 select *」的自动分页生效；普通语句不传 page，服务端按原样执行。
    return bridge.executeManual
      ? bridge.executeManual(connection, text, signal, { ...(page === undefined ? {} : { page }), schema: target })
      : bridge.execute(context, text, signal)
  }
  const runBatch = async (nextSteps: SqlStep[], opts?: { from?: number; only?: number; explain?: boolean; target?: string; verifyUnknown?: boolean; keep?: boolean; page?: number }) => {
    if (!nextSteps.length) return
    if (!opts?.verifyUnknown && staleResult && (Object.keys(changed).length || draftRows.length)) {
      setGridHint('原目标的网格草稿已冻结，请先撤销修改。'); return
    }
    if (!opts?.verifyUnknown && uncertainSave.current) {
      setGridHint('请先通过未知写入核验入口丢弃旧草稿并刷新。'); return
    }
    const target = opts?.target ?? schema
    if (target !== schema) { setGridHint('请先选择原执行目标，再刷新核验。'); return }
    running.current?.abort()
    const controller = new AbortController(); running.current = controller
    const seq = ++runSeq.current
    const snapshot = { identity: viewRef.current, schema: target, seq, connectionId: connection.id, generation: connection.generation, statements: nextSteps.map(step => step.sql) }
    if (opts?.keep && steps.length) {
      const previous = snapshotRef.current
      const owner = previous && JSON.stringify([previous.connectionId, previous.generation])
      archiveNo.current++
      const label = `结果 ${archiveNo.current}`
      setArchived(old => archiveResultSet(old, steps, label, crypto.randomUUID(), undefined, owner))
    }
    setViewing(undefined)
    snapshotRef.current = snapshot; setResultSnapshot(snapshot); invalidateCapability()
    setBusy(true)
    setRunWindow({ startedAt: Date.now() })
    setSteps(nextSteps)
    setActiveStep(opts?.only ?? opts?.from ?? 0)
    setPane('result')
    setResultOpen(true)
    if (!ownsSnapshot(snapshot)) return
    setGridHint(''); setChanged({}); setDraftRows([]); setEditing(undefined); setCell(undefined)
    setCapability(undefined)
    setMessage('')
    try {
      const finished = await runSqlBatch({
        steps: nextSteps,
        from: opts?.from,
        only: opts?.only,
        signal: controller.signal,
        execute: (text, signal) => runSql(text, signal, target, opts?.page),
        onChange: live => {
          const current = live.findIndex(step => step.status === 'running')
          const fallback = [...live].findLastIndex(step => step.status === 'ok' || step.status === 'failed' || step.status === 'cancelled' || step.status === 'unknown')
          applyBatch(live, seq, current >= 0 ? current : fallback)
        },
      })
      if (!ownsSnapshot(snapshot)) return
      const outcome = summarizeBatchOutcome(finished, {
        only: opts?.only,
        hasResult: step => step.status === 'ok' && (step.result?.columns.length || 0) > 0,
      })
      applyBatch(finished, seq, outcome.focus)
      if (!opts?.explain && finished.length === 1 && finished[0]?.status === 'ok' && finished[0].kind === 'select' && finished[0].result) {
        if (opts?.verifyUnknown) gridSave.verifiedRead()
        await detectEditable(stripLeadingComments(finished[0].sql), finished[0].result, target, snapshot)
      }
      if (!ownsSnapshot(snapshot)) return
      setPane(outcome.pane)
      // 逐条结果已由消息页的 SqlReceipts 呈现，「1 · SELECT · 成功」这类汇总不再另占一条提示行。
      setMessage('')
    } finally {
      if (running.current === controller) running.current = null
      if (seq === runSeq.current) setBusy(false)
      setRunWindow(current => current ? { ...current, finishedAt: Date.now() } : current)
    }
  }
  const execute = async (runSelection?: string, mode: 'current' | 'all' = 'all') => {
    if (busy || executionLock.current) return
    const text = runSelection?.trim() ? runSelection : mode === 'current' && selection.trim() ? selection : sql
    if (!text.trim()) return
    executionLock.current = true
    const run = runBatch(createSqlBatch([text]), { keep: keepResults })
    const sequence = runSeq.current
    try { await run } finally { if (runSeq.current === sequence) executionLock.current = false }
  }
  /** 重试、续跑、翻页共用的重放闸门：目标/连接变化后不再按旧快照发起执行。 */
  const replaySnapshot = (): SqlRunSnapshot | undefined => {
    const original = snapshotRef.current
    if (canReplaySqlRun(original, viewRef.current, runSeq.current, mounted.current, steps.map(step => step.sql))) return original
    setMessage('原运行目标或连接已变化，请主动发起新的执行。')
    setPane('message')
    return undefined
  }
  const retryOne = (index: number) => {
    const original = replaySnapshot()
    if (!original) return
    const next = steps.map((step, i) => i === index ? { ...step, status: 'pending' as const, error: undefined, result: undefined } : step)
    void runBatch(next, { only: index, target: original.schema })
  }
  const continueFrom = (index: number) => {
    const original = replaySnapshot()
    if (!original) return
    const next = steps.map((step, i) => i < index ? step : { ...step, status: 'pending' as const, error: undefined, result: i === index ? undefined : step.result })
    void runBatch(next, { from: index, target: original.schema })
  }
  const explain = async (runSelection?: string) => {
    if (busy || executionLock.current) return
    const selected = (runSelection ?? '').trim() || selection.trim()
    // 无选区时解释编辑区全部语句；有选区时只解释选区内的语句。
    const ranges = resolveRunStatements({
      sql,
      dialect: connection.dialect,
      selection: selected || undefined,
      cursor: cursorRef.current,
      mode: selected ? 'selection-or-current' : 'all',
    })
    if (!ranges.length) return
    // E §4 F2：解释只支持 SELECT。非 SELECT 不包装、不发送，直接给可见提示。
    if (ranges.some(range => classifyManualSql(range.sql) !== 'select')) {
      setResultOpen(true)
      setGridHint('解释仅支持 SELECT 语句，当前语句未发送。')
      return
    }
    executionLock.current = true
    const run = runBatch(createSqlBatch(ranges.map(range => wrapExplainSql(connection.dialect, range.sql))), { explain: true, keep: keepResults })
    const sequence = runSeq.current
    try { await run } finally { if (runSeq.current === sequence) executionLock.current = false }
  }
  const [cell, setCell] = useState<{ row: number; col: number }>()
  // 结果内查找条默认收起：页脚「查找」按钮与 Ctrl+F 都走这一个开关，条在网格下方展开。
  const [resultSearchOpen, setResultSearchOpen] = useState(false)
  // 本批次的时间窗：摘要页报开始/结束/运行时间，不在每条语句上编造时间戳。
  const [runWindow, setRunWindow] = useState<{ startedAt: number; finishedAt?: number }>()
  const discardEdits = () => {
    const verification = verificationRead.current
    if (uncertainSave.current && verification?.schema !== schema) {
      setGridHint('请先选择原执行目标，再刷新核验。'); return
    }
    const uncertain = gridSave.discard()
    setChanged({})
    setDraftRows([])
    setEditing(undefined)
    setGridHint('已撤销本页未保存修改。')
    if (uncertain && verification) void runBatch(createSqlBatch([verification.sql]), { target: verification.schema, verifyUnknown: true })
  }
  const keyColumns = capability?.resultPrimaryKeys || []
  const editableResultColumns = capability?.columns.filter(column => column.editable).map(column => column.resultColumn) || []
  const insertableResultColumns = capability?.columns.filter(column => column.sourceColumn && (capability.insertColumns || []).includes(column.sourceColumn)).map(column => column.resultColumn) || []
  // 所有被拦截的双击都必须给出可见反馈：批量结果、权限、维护态、能力逐级说明原因。
  const blockedEditHint = (pos: { row: number, col: number }, reason?: string) => {
    if (reason) { setGridHint(reason); return }
    if (!singleSelect) { setGridHint('批量结果仅支持查看，请单独运行该查询后再维护。'); return }
    if (!writable) {
      setGridHint(normalizeEnvironment(connection.environment) === 'unset'
        ? '该连接未设置环境（当前只读），请先在连接设置中显式选择 SIT 或 UAT。'
        : `当前连接权限为 ${environmentLabel[normalizeEnvironment(connection.environment)]}，网格维护已禁用。`)
      return
    }
    setGridHint(pos.row >= 0 ? (capability?.updateReason || capability?.reason || '当前结果仅支持查看。') : (capability?.insertReason || capability?.reason || '当前结果不允许新增。'))
  }
  const identityResultColumns = capability?.columns.filter(column => column.sourceColumn && capability.identityColumns.includes(column.sourceColumn)).map(column => column.resultColumn) || []
  const sourceColumn = (resultColumn: string) => capability?.columns.find(column => column.resultColumn === resultColumn)?.sourceColumn
  const sourceObject = (row: (string | null)[]) => Object.fromEntries(result?.columns.flatMap((column, index) => {
    const source = sourceColumn(column)
    return source ? [[source, row[index] ?? null] as const] : []
  }) || [])
  const sourceValues = (values: Record<string, string | null>) => Object.fromEntries(Object.entries(values).flatMap(([column, value]) => {
    const source = sourceColumn(column)
    return source ? [[source, value] as const] : []
  }))
  const rowKey = (row: (string | null)[], index: number) => {
    if (!result) return ''
    return gridRowKey(result, keyColumns, row, index)
  }
  const commitCell = (pos: { row: number; col: number }, value: string | null) => {
    if (!ownsSnapshot(snapshotRef.current)) return
    if (!result) return
    setEditing(undefined)
    setChanged(old => commitCellChange(result, keyColumns, old, pos, value))
  }
  const selectedCellValue = () => {
    if (!result || cell == null) return undefined
    if (cell.row < 0) return draftRows[-cell.row - 1]?.values[result.columns[cell.col]]
    return gridSelectedCellValue(result, keyColumns, changed, cell)
  }
  const addRow = async () => {
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result || !capability?.canInsert) return
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot)) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    setDraftRows(old => [...old, { id: crypto.randomUUID(), values: {} }])
  }
  /** 删除选区行：数据行逐条生成 DELETE，草稿行只在本地移除；单行与多行共用这一条路径。 */
  const deleteRows = async (rows: number[]) => {
    const snapshot = snapshotRef.current
    const view = viewRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result || !capability?.canDelete || !rows.length) return
    const draftIndexes = [...new Set(rows.filter(row => row < 0).map(row => -row - 1))].sort((a, b) => b - a)
    const targets = [...new Set(rows.filter(row => row >= 0 && row < result.rows.length))].sort((a, b) => a - b)
    if (!targets.length) {
      if (draftIndexes.length) {
        setDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
        setGridHint(`已移除 ${draftIndexes.length} 行新增草稿。`)
      }
      return
    }
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot) || viewRef.current !== view) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    // rowKey 只用于保存成功后把这些行从当前视图移除，不参与写入 SQL 的生成。
    const operations = targets.map(row => ({
      kind: 'delete' as const,
      rowKey: rowKey(result.rows[row], row),
      values: {},
      original: sourceObject(result.rows[row]),
    }))
    const prepared = gridSave.prepare(operations, () => ownsSnapshot(snapshot))
    // 草稿行没有数据库记录：确认框确认前保留，避免取消后本地草稿已经被吞掉。
    if (prepared && draftIndexes.length) setDraftRows(old => old.filter((_, index) => !draftIndexes.includes(index)))
  }
  const save = async () => {
    const snapshot = snapshotRef.current
    const view = viewRef.current
    if (!ownsSnapshot(snapshot)) { setGridHint('原结果与草稿已冻结，请撤销修改并重新查询。'); return }
    if (uncertainSave.current) { setGridHint('上次写入结果未知，请核验并撤销旧草稿、刷新结果后重新编辑。'); return }
    if (!result) { setGridHint('当前结果仅支持查看。'); return }
    if (!capability?.canEnable || !capability.table) { setGridHint(capability?.reason || '当前结果不能保存。'); return }
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot) || viewRef.current !== view) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    const { operations: ops, error } = gridDraftOperations({ result, drafts: draftRows, changed, rowKey, sourceValues, sourceObject })
    if (error) { setGridHint(error); return }
    gridSave.prepare(ops, () => ownsSnapshot(snapshot))
  }
  /**
   * 保存成功后把已提交的改动原地并回当前结果：不重新查询，视图保持用户按保存前看到的样子。
   * 自增、默认值等由数据库生成的值仍要手动重新查询后才会出现。
   */
  const mergeSavedEdits = (edits: { step: number; changed: CellChanges; drafts: { id: string; values: Record<string, string | null> }[]; deletedKeys: string[] }) => {
    setSteps(old => old.map((step, index) => index !== edits.step || !step.result
      ? step
      : { ...step, result: applySavedEdits({ result: step.result, keys: keyColumns, changed: edits.changed, drafts: edits.drafts, deletedKeys: edits.deletedKeys }) }))
  }
  const confirmSave = async () => {
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot)) { setConfirmWrite(false); setGridHint('执行目标已变化，旧草稿不能提交。'); return }
    if (uncertainSave.current) { setGridHint('上次写入结果未知，不能再次提交旧草稿。'); setConfirmWrite(false); return }
    if (!capability?.table) return
    // 维护目标是 SQL 解析出的来源 schema（例如 other.t），不能被页签默认 schema 覆盖。
    const targetSchema = capability.schema || snapshot.schema
    // 以本次真正提交的操作为准构造副本：删除行只提交 DELETE，不能把它当成「全部改动已保存」，
    // 否则会把用户其它未提交的编辑并回视图（库里并没有）。
    const submitted = gridSave.saveOps.current
    const savedKeys = new Set(submitted.filter(op => op.kind === 'update').map(op => op.rowKey).filter((key): key is string => !!key))
    const savedDraftIds = new Set(submitted.filter(op => op.kind === 'insert').map(op => op.draftId).filter((id): id is string => !!id))
    const savedEdits = {
      step: activeStep,
      changed: Object.fromEntries(Object.entries(changed).filter(([key]) => savedKeys.has(key))),
      drafts: draftRows.filter(row => savedDraftIds.has(row.id)),
      deletedKeys: submitted.filter(op => op.kind === 'delete').map(op => op.rowKey).filter((key): key is string => !!key),
    }
    const savedCount = Object.values(savedEdits.changed).reduce((sum, patch) => sum + Object.keys(patch).length, 0)
      + savedEdits.drafts.length + savedEdits.deletedKeys.length
    setGridHint('')
    await gridSave.submit({
      current: () => ownsSnapshot(snapshot),
      execute: op => executeDmlOp(bridge, connection, targetSchema, capability.table!, op, () => ownsSnapshot(snapshot)),
      committed: op => {
        if (op.draftId) setDraftRows(rows => rows.filter(row => row.id !== op.draftId))
        if (op.rowKey) setChanged(rows => { const next = { ...rows }; delete next[op.rowKey!]; return next })
      },
      success: () => {
        mergeSavedEdits(savedEdits)
        // 只清本次提交涉及的草稿与改值：删除单行不应连带清掉其它未保存编辑。
        setChanged(old => {
          if (!savedKeys.size) return old
          const next = { ...old }
          for (const key of savedKeys) delete next[key]
          return next
        })
        setDraftRows(old => savedDraftIds.size ? old.filter(row => !savedDraftIds.has(row.id)) : old)
        setEditing(undefined)
        setGridHint(`已保存 ${savedCount} 处修改；结果保持当前视图，未重新查询。`)
      },
      failure: error => {
        if ((error as { effect?: string })?.effect === 'unknown') verificationRead.current = { sql: snapshot!.statements[0], schema: snapshot!.schema }
        setGridHint(error instanceof Error ? error.message : '保存失败')
      },
    })
  }

  useEffect(() => {
    if (active && connection.live && schema) cache.warmSchema(connection, schema)
  }, [active, cache, connection, schema])
  /** 移除一个归档结果集并让正在查看的视图退回「当前结果」（D56：第二行本身无设计对应）。 */
  const removeArchived = (id: string) => {
    setArchived(old => old.filter(set => set.id !== id))
    setViewing(current => current === id ? undefined : current)
  }
  // 末位不可关尽（设计 main-v2#L1745）：第一行按 steps、第二行按「归档 + 当前结果」总数判定。
  // 两处保证的是同一条不变式（结果区至少留一个结果集），表达式必须不同——各自管各自的集合；
  // 若强行用同一个表达式，第二行会出现「只剩归档却还能把当前结果删掉」或反向的假禁用。
  const resultSetTabs = archived.length
    ? <ResultSetTabs archived={archived} viewing={viewing} onView={setViewing} onRemove={removeArchived} removable={!busy && archived.length + (steps.length ? 1 : 0) > 1} />
    : undefined
  const { confirmation } = useWorkbenchConfirm()
  /** 移除一个结果集并重排索引；关尽后让结果头退回「消息」视图（设计 main-v2#L231-235）。 */
  const removeResult = (index: number) => {
    if (busy || !Number.isInteger(index) || !steps[index]) return
    ++runSeq.current // Tombstone the finished batch: queued callbacks cannot resurrect a closed result.
    const next = steps.filter((_, offset) => offset !== index).map((step, offset) => ({ ...step, index: offset }))
    setSteps(next)
    // 运行快照的 statements 必须跟着同一条语句一起删：重试/续跑/翻页前会逐条比对
    // 快照与当前 steps，不同步就会永远判成「原运行目标已变化」，把真实原因完全盖掉。
    const snapshot = snapshotRef.current
    if (snapshot) {
      const synced = next.length ? { ...snapshot, seq: runSeq.current, statements: next.map(step => step.sql) } : undefined
      snapshotRef.current = synced
      setResultSnapshot(synced)
    }
    setActiveStep(current => Math.max(0, Math.min(current > index ? current - 1 : current, next.length - 1)))
    setCell(undefined)
    setEditing(undefined)
    setChanged({})
    setDraftRows([])
    setGridHint('')
    if (!next.length) { setPane('message'); setMessage('') }
  }
  /**
   * 「清空」= 连本次执行的所有派生态一起清：正文、结果集、归档、网格草稿/选中、维护能力、运行快照。
   * 只清 sql/steps 会留下幽灵脏状态——useTabUsage 一直报脏，32MB 驱逐永远跳过该页签，
   * 撤销按钮亮着却没有任何可撤销的内容。
   */
  const clearWorkspace = () => {
    ++runSeq.current
    running.current?.abort()
    running.current = null
    executionLock.current = false
    setBusy(false)
    gridSave.discard()
    onStatus({})
    setSql('')
    setSteps([])
    setActiveStep(0)
    setArchived([])
    setViewing(undefined)
    setMessage('')
    setResultOpen(false)
    setPane('message')
    setChanged({})
    setDraftRows([])
    setCell(undefined)
    setEditing(undefined)
    setGridHint('')
    setCapability(undefined)
    invalidateCapability()
    setConfirmWrite(false)
    snapshotRef.current = undefined
    setResultSnapshot(undefined)
  }
  // 数据编辑工具条四个按钮的禁用口径（本批裁决）：批量结果 / 只读连接 / 正在保存时必须「可见但不可用」。
  // 置灰而不是隐藏 —— 隐藏会让功能凭空消失，用户看不出这里有东西。
  const hasEdits = Object.keys(changed).length > 0 || draftRows.length > 0 || editingDirty
  // 编辑结束（提交/取消/结果失效）后由网格上报 false；这里兜底，防止 editing 被外部清空时残留。
  useEffect(() => { if (!editing) setEditingDirty(false) }, [editing])
  const editLocked = saving || !singleSelect || !writable
  // 「单表 select *」由服务端按 DEFAULT_QUERY_PAGE_SIZE 自动分页：页脚提供翻页，避免只看到第 1 页却毫无提示。
  const pagedResult = result?.paged === true && steps.length === 1 ? result : undefined
  const pageIndex = pagedResult?.page ?? 0
  const turnManualPage = (delta: number) => {
    // 全量导出期间占用同一个连接，翻页必须先等导出结束或取消。
    if (busy || saving || exportAbort.current || !pagedResult) return
    if (hasEdits) { setGridHint('本页有未保存修改，请先保存或撤销后再翻页。'); return }
    if (delta < 0 ? pageIndex <= 0 : !pagedResult.truncated) return
    const original = replaySnapshot()
    if (!original) return
    const next = steps.map((step, index) => index === activeStep ? { ...step, status: 'pending' as const, error: undefined, result: undefined } : step)
    void runBatch(next, { only: activeStep, target: original.schema, page: pageIndex + delta })
  }
  /** 沿当前分页结果源逐页拉取后导出；取消只停止取数，不产生文件。 */
  const exportAll = async (format: 'csv' | 'json') => {
    if (!pagedResult || exportAbort.current) return
    if (busy) { setGridHint('正在执行查询，暂不能导出全部。'); return }
    if (saving) { setGridHint('正在保存修改，暂不能导出全部。'); return }
    if (hasEdits) { setGridHint('本页有未保存修改，请先保存或撤销后再导出全部。'); return }
    const original = replaySnapshot()
    const text = original?.statements[0]
    if (!original) return
    if (!text) { setGridHint('当前结果缺少原始 SQL，无法导出全部。'); return }
    const controller = new AbortController()
    exportAbort.current = controller
    setExportRows(0)
    setGridHint('正在导出… 已读取 0 行')
    try {
      const collected = await collectAllPages({
        signal: controller.signal,
        fetchPage: page => runSql(text, controller.signal, original.schema, page),
        onProgress: rowsRead => {
          setExportRows(rowsRead)
          setGridHint(`正在导出… 已读取 ${rowsRead} 行`)
        },
      })
      const filename = `query-all-${collected.rows.length}${collected.truncated ? '-truncated' : ''}.${format}`
      downloadResult({ columns: collected.columns, rows: collected.rows, truncated: collected.truncated, elapsedMs: collected.elapsedMs }, format, filename)
      setGridHint(collected.truncated ? `已导出 ${collected.rows.length} 行（达到上限，已截断）` : `已导出 ${collected.rows.length} 行`)
    } catch (error) {
      // abort 必须保留取消语义：提示「已取消导出」且不落任何文件。
      setGridHint(isAbortError(error, controller.signal) ? '已取消导出' : error instanceof Error ? error.message : '导出全部失败')
    } finally {
      if (exportAbort.current === controller) exportAbort.current = undefined
      setExportRows(undefined)
    }
  }
  const cancelExport = () => exportAbort.current?.abort()
  const foot = resultFoot({ result, pane, busy, steps, activeStep })
  // 图表页签只按批次判断是否出现：若跟着当前结果变，点「结果1」时页签会凭空冒出并把其它页签挤位。
  const chartable = steps.some(step => (step.result?.columns.length || 0) > 0)
  // V8 卡头条目片段：标题 / 详情·相似 / 版本·未保存 / ⋯ 与弹层，由 SqlRunWorkspace 拼进单行卡头。
  const header = useSqlTabKnowledgeHeader({
    title, setTitle, onTitle, unavailable, similarHits, binding, onSimilar, dirty, meta, setMeta, remote, applyRemote,
    saveBound, saveAsNew, onCloseTab, saveError, saveOpen,
    scope: schema ? `${schema} · ${connectionTypeTag(connection)?.code ?? connection.dialect}` : undefined,
    sql,
  })
  return <div className="db-sql-tab" ref={tabRef}>
    {confirmation}
    {staleResult && !staleNoticeClosed && <NoticeToast tone="warn"
      text={`原目标 ${resultSnapshot?.schema} 的结果仅供查看；网格草稿已冻结，请撤销修改并在当前目标重新查询。`}
      onClose={() => setStaleNoticeClosed(true)} />}
    {unknownWrite && <UnknownGridNotice snapshot={unknownWrite} connection={connection} onOpenTarget={() => onSchemaChange(unknownWrite.schema)} onRefresh={discardEdits} />}
    {header.banners}
    <SqlRunWorkspace
      className="db-sql-run-workspace"
      headerCard
      headerTitle={header.title}
      entryActions={header.entryActions}
      headerContext={header.context}
      keepResults={keepResults}
      onToggleKeepResults={() => setKeepResults(v => !v)}
      saveLabel={binding ? '保存' : '保存到查询'}
      connection={connection}
      schema={schema}
      schemas={schemas}
      cache={cache}
      sql={sql}
      // 结果收起时恢复条给出「N 行」提示：打开已有结果不自动展开，但不能让人以为结果丢了。
      resultHint={result && result.columns.length ? `${result.rows.length} 行` : undefined}
      onChange={setSql}
      onSelectionChange={setSelection}
      onCursorChange={offset => { cursorRef.current = offset }}
      onShowTable={showTable}
      onRun={(text, mode) => void execute(text, mode === 'current' ? 'current' : 'all')}
      onExplain={text => void explain(text)}
      busy={busy}
      hasSelection={!!selection.trim()}
      onCancel={() => running.current?.abort()}
      onClear={clearWorkspace}
      onSave={() => { if (unavailable) return; if (!sql.trim()) { onStatus({ failed: true, message: '没有可保存的 SQL' }); return } if (binding) { void saveBound(); return } setSaveError(''); setSaveOpen(true) }}
      resultOpen={resultOpen}
      onResultOpenChange={setResultOpen}
      editorRatio={ratio}
      onRatioChange={setRatio}
      actions={{ ai: false, applyToQuery: false, runAll: false }}
      iconActions
      readOnly={unavailable}
      canSave={!unavailable && (!binding || dirty)}
      toolbarExtra={<SqlPickersSlot connection={connection} schema={schema} schemas={schemas} cache={cache} onSchemaChange={onSchemaChange} picked={pickedTable} onPickTable={pickTable} onConnect={onConnect} />}
      toolbarEnd={header.end}
      resultFrame={viewingSet ? <ArchivedResultView key={viewingSet.id} set={viewingSet} connection={connection} valueContext={viewingSet.owner === JSON.stringify([connection.id, connection.generation]) ? oracleContext : undefined} catalog={viewingSet.owner === JSON.stringify([connection.id, connection.generation]) ? { connection, cache } : undefined} secondaryHeader={resultSetTabs} pane={pane} onPaneChange={setPane} /> : <QueryResultFrame
        keepFoot={RESULT_FOOT_KEEP}
        keepBody
        footClassName={RESULT_FOOT_CLASS}
        pane={pane}
        onPaneChange={setPane}
        secondaryHeader={resultSetTabs}
        status={foot.status}
        summaryView={<SqlResultSummary steps={steps} window={runWindow} />}
        chartView={chartable
          ? result && result.columns.length
            ? <ChartView result={result} />
            : <div className="db-query-result-empty"><span className="db-muted">当前结果没有可展示的数据。</span></div>
          : undefined}
        resultTabs={steps.length > 1 ? steps.map((_, index) => ({ key: String(index), label: resultTabLabel(index, steps.length) })) : undefined}
        showResult={steps.length > 0}
        activeResultTab={String(activeStep)}
        onResultTabChange={key => {
          setActiveStep(Number(key))
          setPane('result')
          setCell(undefined)
          setEditing(undefined)
        }}
        onResultTabClose={key => removeResult(Number(key))}
        canCloseResultTab={steps.length > 1 && !busy}
        summary={foot.summary}
        exportActions={result?.columns.length ? <>
          {/* 查找入口已移到结果网格左下角（2026-12-13 裁决）：与编辑器左下角的查找入口同形，头部动作组只留导出。 */}
          <ResultExportButtons result={result} />
        </> : null}
        actions={<SqlTabResultActions pagedResult={pagedResult} busy={busy} saving={saving} pageIndex={pageIndex} turnManualPage={turnManualPage} exporting={exportRows} exportAll={exportAll} cancelExport={cancelExport} singleSelect={singleSelect} capabilityBusy={capabilityBusy} maintenanceReason={maintenanceReason} editLocked={editLocked} capability={capability} hasEdits={hasEdits} addRow={addRow} save={save} discardEdits={discardEdits} uncertainSave={uncertainSave} gridHint={gridHint} />}
        message={steps.length ? <>
          {/* 操作回执（如「结果已删除」「请先选择原执行目标」）压成一行提示：完整逐条信息已在下方回执行里。 */}
          {message && <p className="db-sql-step-notice" role="status">{message}</p>}
          <SqlReceipts localSteps={steps} actions={(step, index) => step.status === 'failed' && !busy ? <div className="db-sql-step-actions">
            <button type="button" className="is-danger" onClick={() => retryOne(index)}>仅重试此条</button>
            {index < steps.length - 1 && <button type="button" onClick={() => continueFrom(index)}>从此条继续</button>}
          </div> : undefined} />
        </> : <pre className="db-cell-detail">{message}</pre>}
      >
        {(() => {
          const step = steps[activeStep]
          if (!step) return null
          if (result && result.columns.length) {
            return <QueryResultGrid
              columnViews={columnViews.current}
              searchOpen={resultSearchOpen}
              onSearchOpenChange={setResultSearchOpen}
              valueContext={oracleContext}
              retainOracleRefs
              result={result} readOnly={staleResult || uncertainSave.current || !singleSelect || !writable || !capability?.canUpdate} allowInsert={!staleResult && !uncertainSave.current && !!singleSelect && writable && !!capability?.canInsert} primaryKeys={keyColumns} changed={changed} draftRows={draftRows} selected={cell} editing={editing} autoIncrement={identityResultColumns} editableColumns={editableResultColumns} insertableColumns={insertableResultColumns}
              onSelect={setCell} onEditStart={pos => {
                const snapshot = snapshotRef.current, requestedResult = result, sequence = runSeq.current, identity = viewRef.current, stepIndex = activeStep
                void ensureMaintenance(snapshot).then(gate => {
                  if (!gate.ok) { if (ownsSnapshot(snapshot)) setGridHint(gate.reason); return }
                  if (!ownsSnapshot(snapshot) || snapshotRef.current !== snapshot || runSeq.current !== sequence || viewRef.current !== identity || resultRef.current !== requestedResult || activeStepRef.current !== stepIndex) return
                  setEditing(pos); setCell(pos)
                })
              }}
              onEditBlocked={blockedEditHint}
              onDetailEdit={setCell}
              onEditCommit={(pos, value) => commitCell(pos, value)} onEditCancel={() => setEditing(undefined)} onEditDirty={setEditingDirty}
              onDraftChange={(id, column, value) => { setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row)); setEditing(undefined) }}
              onRowSelect={row => setCell({ row, col: 0 })}
              dialect={connection.dialect}
              catalog={!staleResult ? { connection, cache } : undefined}
              onCopyError={setGridHint}
              onRowsDelete={rows => void deleteRows(rows)}
              canDeleteRows={ownsSnapshot(snapshotRef.current) && !uncertainSave.current && !!singleSelect && writable && !!capability?.canDelete}
              deleteHint={capability?.deleteReason || capability?.reason || maintenanceReason}
              emptyRetry={result.rows.length ? undefined : () => retryOne(activeStep)}
              extraMenu={pos => {
                const column = result.columns[pos.col]
                const cellValue = pos.row < 0 ? draftRows[-pos.row - 1]?.values[column] ?? null : result.rows[pos.row]?.[pos.col] ?? null
                const allowed = ownsSnapshot(snapshotRef.current) && !uncertainSave.current && writable && (pos.row < 0 ? insertableResultColumns : editableResultColumns).includes(column) && (pos.row < 0 ? capability?.canInsert : capability?.canUpdate) && !isBinaryCell(result, pos.col, cellValue)
                if (!allowed) return null
                return <>
                  {pos.row < 0 && <button type="button" onClick={() => setDraftRows(old => old.map((row, index) => { if (-(index + 1) !== pos.row) return row; const values = { ...row.values }; delete values[column]; return { ...row, values } }))}>使用默认值</button>}
                  <button type="button" onClick={() => pos.row < 0 ? setDraftRows(old => old.map((row, index) => -(index + 1) === pos.row ? { ...row, values: { ...row.values, [column]: null } } : row)) : commitCell(pos, null)}>设置为 NULL</button>
                  <button type="button" onClick={() => pos.row < 0 ? setDraftRows(old => old.map((row, index) => -(index + 1) === pos.row ? { ...row, values: { ...row.values, [column]: '' } } : row)) : commitCell(pos, '')}>设置为空字符串</button>
                </>
              }}
              detailColumn={cell != null ? result.columns[cell.col] : undefined}
              detailValue={cell != null ? selectedCellValue() : undefined}
              detailEditable={ownsSnapshot(snapshotRef.current) && !uncertainSave.current && !!singleSelect && writable && cell != null && (cell.row < 0 ? !!capability?.canInsert && insertableResultColumns.includes(result.columns[cell.col] || '') : !!capability?.canUpdate && editableResultColumns.includes(result.columns[cell.col] || ''))}
              onDetailApply={text => {
                if (!cell) return
                if (cell.row < 0) {
                  const id = draftRows[-cell.row - 1]?.id
                  if (id) setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [result.columns[cell.col]]: text } } : row))
                } else commitCell(cell, text)
              }}
            />
          }
          return <pre className="db-cell-detail" aria-busy={step.status === 'pending' || step.status === 'running' || undefined}>{step.error || step.result?.message || (step.status === 'skipped' ? '未执行' : step.status === 'pending' || step.status === 'running' ? '执行中…' : '无结果集')}</pre>
        })()}
      </QueryResultFrame>}
    />
    {header.overlays}
    {confirmWrite && <ConfirmWriteDialog
      busy={saving}
      error={gridHint}
      onCancel={() => { if (!saving) { setConfirmWrite(false); setGridHint('') } }}
      onConfirm={() => void confirmSave()}
    />}
    <SqlTabSaveDialog knowledge={knowledge} sql={sql} bridge={bridge} connection={connection} schema={schema}
      onSavedExperience={onSavedExperience} onBound={onBound} onCompareMerge={onCompareMerge} onOpenSimilar={onOpenSimilar} />
  </div>
}

const MemoSqlWorkspaceTab = memo(SqlWorkspaceTabContents, sameDisplayProps)
export function SqlWorkspaceTab(props: Parameters<typeof SqlWorkspaceTabContents>[0]) {
  return <MemoSqlWorkspaceTab {...useLiveCallbacks(props)} />
}
