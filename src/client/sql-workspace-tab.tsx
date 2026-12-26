import { memo } from 'react'
import { CircleSlash, Quote, RotateCcw } from 'lucide-react'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import {useTabVisible,useTabUsage} from './workspace/tab-host.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { UnknownGridNotice } from './sql/unknown-grid-notice.tsx'
import { SqlReceipts } from './sql/sql-receipts.tsx'
import { SqlRunWorkspace } from './sql-run-workspace.tsx'
import { SqlTabResultActions, SqlTabResultLeadingActions } from './sql/sql-tab-result-actions.tsx'
import { useSqlTabKnowledgeHeader } from './sql/sql-tab-knowledge-header.tsx'
import { SqlSchemaSlot, SqlTableSlot } from './sql-pickers-slot.tsx'
import { SqlResultSummary } from './sql/sql-result-summary.tsx'
import { SqlTabSaveDialog } from './sql/sql-tab-save-dialog.tsx'
import { SqlFileImportDialog } from './sql-file-import-dialog.tsx'
import { isBinaryCell, type DataGridHandle, type GridBatchEdit } from './data-grid.tsx'
import { QueryResultFrame, type QueryResultPane } from './workspace/parts/layout/query-result-frame.tsx'
import { ResultSetTabs } from './sql-result-section.tsx'
import { NoticeToast } from './workspace/parts/feedback/notice-toast.tsx'
import { QueryResultGrid } from './query-result-grid.tsx'
import { useOracleResultRefs } from './oracle-value-panel.tsx'
import { useWorkspaceStructure } from './workspace-structure-context.tsx'
import { structureScopeKey, targetMatchesScope } from './workspace-structure-scope.ts'
import { resultFoot, RESULT_FOOT_CLASS, RESULT_FOOT_KEEP } from './sql-result-foot.tsx'
import { SaveReviewPanel, type SaveReviewItem } from './sql/save-review-panel.tsx'
import { useWorkbenchConfirm } from './workspace/parts/overlay/confirm.tsx'
import { executeDmlBatch, executeDmlOp, type DmlOp } from './execute-dml.ts'
import { useGridSave } from './sql/use-grid-save.ts'
import { useTabExecution } from './sql/use-tab-execution.ts'
import { useQueryMaintenance } from './sql/use-query-maintenance.ts'
import { canReplaySqlRun, type SqlRunSnapshot} from './sql/run-snapshot.ts'
import { createSqlBatch, resultTabLabel, runSqlBatch, resolveRunStatements, summarizeBatchOutcome, type SqlStep } from '../shared/sql-batch.ts'
import { sqlStepCanRetry } from '../shared/sql-receipts.ts'
import { executionTargetSchema, canManualWrite, environmentLabel, normalizeEnvironment, isAbortError, type Result } from '../shared/workbench.ts'
import { classifyManualSql, stripLeadingComments, wrapExplainSql } from '../shared/sql-text.ts'
import { gridDraftOperations, commitCellChange, applySavedEdits, rowKey as gridRowKey, selectedCellValue as gridSelectedCellValue, createGridDraftHistory, recordGridDraft, undoGridDraft, redoGridDraft, emptyGridDraftState, type CellChanges, type GridDraftHistory, type GridDraftState } from './editable-grid-state.ts'
import { SQL_SPLIT_RATIO_DEFAULT } from './sql-pane-layout.ts'
import { ResultExportButtons, downloadResult } from './results.tsx'
import { ChartView } from './charts/chart-view.tsx'
import { collectAllPages } from './sql/export-all.ts'
import { archiveResultSet, type ArchivedResultSet } from './sql/result-sets.ts'
import { ArchivedResultView } from './sql/archived-result-view.tsx'
import type { SqlWorkspaceTabProps } from './sql/sql-workspace-tab-props.ts'
import { useSqlTabKnowledge } from './sql/use-sql-tab-knowledge.ts'
import { connectionTypeTag } from './workspace/shell/connection-meta.ts'
import { verticalActiveRow, type ResultViewMode } from './vertical-record-model.ts'

function SqlWorkspaceTabContents({
  bridge, connection, schema, schemas, cache, initialSql, tabId, tabName, savedExperience, binding, contentEpoch, templateReloadKey, active = true, leading, onStatus, onSql, onSavedExperience, onBound, onTitle, onDirty, onSaveHandle, onCloseTab, onCompareMerge, onOpenSimilar, onSimilar, onSchemaChange, onConnect,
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
  const [sqlFileOpen, setSqlFileOpen] = useState(false)
  const tabRef = useRef<HTMLDivElement>(null)
  // 表结构选中态交给工作区右栏 dock：SQL 工具栏下拉、编辑器右键与右侧表结构面板共用同一目标。
  const structure = useWorkspaceStructure(tabId)
  const pickedTable = targetMatchesScope(structure.target, connection.id, schema) ? structure.target.table : ''
  const writable = canManualWrite(connection.environment)
  // 草稿与撤销/重做共用一份快照历史：changed / draftRows / deletedRows 不再分散在三套 setState 里。
  const [draftStore, setDraftStore] = useState<GridDraftHistory>(() => createGridDraftHistory())
  const draftStoreRef = useRef(draftStore)
  draftStoreRef.current = draftStore
  const [gridSaveError, setGridSaveError] = useState('')
  const { changed, draftRows, deletedRows } = draftStore.current
  const applyDraftStore = (next: GridDraftHistory) => {
    draftStoreRef.current = next
    setDraftStore(next)
  }
  /** 用户操作：前后快照入撤销栈；无实际变化不入栈。 */
  const mutateDraft = (updater: (current: GridDraftState) => GridDraftState): GridDraftState => {
    const before = draftStoreRef.current
    const next = recordGridDraft(before, updater(before.current))
    if (next !== before) {
      if (gridSaveError) setGridSaveError('')
      applyDraftStore(next)
    }
    return next.current
  }
  const resetDraft = () => applyDraftStore(createGridDraftHistory(emptyGridDraftState()))
  const clearDraftHistory = () => {
    const before = draftStoreRef.current
    applyDraftStore({ current: before.current, past: [], future: [] })
  }
  // 最近一次「复制整行内容」记下的行数据（按结果列列名）；用于新增行粘贴。
  const [copiedRows, setCopiedRows] = useState<Record<string, string | null>[] | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewError, setReviewError] = useState('')
  const workspaceVisible=useTabVisible();active=active&&workspaceVisible
  const [editing, setEditing] = useState<{ row: number; col: number }>()
  const gridRef = useRef<DataGridHandle>(null)
  // 编辑框里已改但还没提交的值：让页脚保存/撤销在输入过程中就可用，不必先点出单元格。
  const [editingDirty, setEditingDirty] = useState(false)
  const [gridHint, setGridHint] = useState('')
  const gridSave = useGridSave()
  const { saving, setConfirmWrite, uncertainSave, unknownWrite } = gridSave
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
    sql, setSql, onStatus, onTitle, onBound, onCloseTab, onSaveHandle,
  })
  const {
    meta, setMeta, remote, unavailable, similarHits, dirty,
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
    setEditing(undefined); setConfirmWrite(false); setReviewOpen(false)
    setGridSaveError('')
    clearDraftHistory()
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
  const hasEdits = Object.keys(changed).length > 0 || draftRows.length > 0 || Object.keys(deletedRows).length > 0 || editingDirty
  useTabUsage(workspacePayload, busy || saving || knowledge.saveBusy, hasEdits)
  useEffect(() => { onDirty?.(dirty && !knowledge.unverified, hasEdits, knowledge.unverified) }, [dirty, hasEdits, knowledge.unverified, onDirty])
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
  // SQL 编辑器右键表名/表选区 →「查看详情」：与表结构下拉走同一份表结构目标，归属连接固定为当前页签连接。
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
  const protectGridEdits = () => {
    if (!hasEdits && !saving) return false
    setGridHint(saving ? '正在保存修改，请稍后再试。' : '结果表格有未提交修改，请先保存或撤销。')
    return true
  }
  const runBatch = async (nextSteps: SqlStep[], opts?: { from?: number; only?: number; explain?: boolean; target?: string; verifyUnknown?: boolean; keep?: boolean; page?: number }) => {
    if (!nextSteps.length) return
    const liveDraft = draftStoreRef.current.current
    if (!opts?.verifyUnknown && staleResult && (Object.keys(liveDraft.changed).length || liveDraft.draftRows.length || Object.keys(liveDraft.deletedRows).length)) {
      setGridHint('原目标的网格草稿已冻结，请先撤销修改。'); return
    }
    if (!opts?.verifyUnknown && uncertainSave.current) {
      setGridHint('请先通过未知写入核验入口丢弃旧草稿并刷新。'); return
    }
    if (!opts?.verifyUnknown && protectGridEdits()) return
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
    setGridHint(''); resetDraft(); setReviewOpen(false); setCopiedRows(null); setEditing(undefined); setCell(undefined)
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
  // 查询结果展示形态：默认表格；纵向视图在底栏右下角切换，选中行与草稿状态跨视图保留。
  const [resultView, setResultView] = useState<ResultViewMode>('table')
  const switchResultView = (mode: ResultViewMode) => {
    setResultView(mode)
    if (mode !== 'vertical' || !result?.columns.length) return
    const next = verticalActiveRow(cell?.row, draftRows.length, result.rows.length)
    if (next === undefined) return
    const col = cell && cell.col >= 0 && cell.col < result.columns.length ? cell.col : 0
    if (!cell || cell.row !== next || cell.col !== col) setCell({ row: next, col })
  }
  // 本批次的时间窗：摘要页报开始/结束/运行时间，不在每条语句上编造时间戳。
  const [runWindow, setRunWindow] = useState<{ startedAt: number; finishedAt?: number }>()
  const discardEdits = () => {
    const verification = verificationRead.current
    if (uncertainSave.current && verification?.schema !== schema) {
      setGridHint('请先选择原执行目标，再刷新核验。'); return
    }
    // 丢弃未提交的单格/批量输入，避免输入框还挂着旧值或再次提交。
    gridRef.current?.cancelPending()
    const uncertain = gridSave.discard()
    resetDraft()
    setReviewOpen(false)
    setGridSaveError('')
    setEditing(undefined)
    setEditingDirty(false)
    setGridHint('已撤销本页未保存修改。')
    if (uncertain && verification) void runBatch(createSqlBatch([verification.sql]), { target: verification.schema, verifyUnknown: true })
  }
  const locatorKeys = capability?.resultLocatorKeys || []
  // 行键优先用主键，结果未带主键时退到完整唯一键；值缺失/NULL 时 rowKey 会退回行号。
  const keyColumns = locatorKeys[0]?.columns || capability?.resultPrimaryKeys || []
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
    mutateDraft(current => ({ ...current, changed: commitCellChange(result, keyColumns, current.changed, pos, value) }))
  }
  const selectedCellValue = () => {
    if (!result || cell == null) return undefined
    if (cell.row < 0) return draftRows[-cell.row - 1]?.values[result.columns[cell.col]]
    return gridSelectedCellValue(result, keyColumns, changed, cell)
  }
  const firstInsertableCol = () => {
    if (!result) return 0
    const index = result.columns.findIndex(column => insertableResultColumns.includes(column))
    return index >= 0 ? index : 0
  }
  /** 批量填入 / 粘贴：一次性落入 changed / draftRows，不逐格触发父级重渲染。 */
  const applyBatchEdits = (edits: GridBatchEdit) => {
    if (!ownsSnapshot(snapshotRef.current) || !result) return
    const draftIndexes = new Set(edits.cells.filter(edit => edit.row < 0).map(edit => -edit.row - 1))
    const firstNewRow = -(draftStoreRef.current.current.draftRows.length + 1)
    mutateDraft(current => {
      let nextChanged = current.changed
      for (const edit of edits.cells) {
        if (edit.row < 0) continue
        nextChanged = commitCellChange(result, keyColumns, nextChanged, { row: edit.row, col: edit.col }, edit.value)
      }
      let nextDrafts = current.draftRows
      if (draftIndexes.size) {
        nextDrafts = current.draftRows.map((row, index) => {
          if (!draftIndexes.has(index)) return row
          const values = { ...row.values }
          for (const edit of edits.cells) {
            if (-edit.row - 1 === index) values[result.columns[edit.col]] = edit.value
          }
          return { ...row, values }
        })
      }
      if (edits.newDrafts.length) {
        nextDrafts = [...nextDrafts, ...edits.newDrafts.map(values => ({ id: crypto.randomUUID(), values: { ...values } }))]
      }
      return { ...current, changed: nextChanged, draftRows: nextDrafts }
    })
    if (edits.newDrafts.length) setCell({ row: firstNewRow, col: firstInsertableCol() })
  }
  const addRow = async () => {
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result || !capability?.canInsert) return
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot)) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    const rowIndex = draftStoreRef.current.current.draftRows.length
    mutateDraft(current => ({ ...current, draftRows: [...current.draftRows, { id: crypto.randomUUID(), values: {} }] }))
    setCell({ row: -(rowIndex + 1), col: firstInsertableCol() })
    setGridHint('已新增 1 行草稿，可直接键入或粘贴。')
  }
  // 行号右键「复制整行内容」后才能粘贴；复制时保留最近一次行数据与数量提示。
  const rememberCopiedRows = (rows: Record<string, string | null>[]) => {
    if (!rows.length) return
    setCopiedRows(rows)
    setGridHint('')
  }
  const pasteCopiedRows = async () => {
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result) return
    if (!copiedRows?.length) { setGridHint('还没有复制行：在行号上右键选择「复制整行内容」。'); return }
    if (!capability?.canInsert) { setGridHint(capability?.insertReason || capability?.reason || '当前结果不允许新增行。'); return }
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot)) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    const insertableSet = new Set(insertableResultColumns)
    const skippedSet = new Set<string>()
    let skippedColumns = 0
    const built = copiedRows.map(source => {
      const values: Record<string, string | null> = {}
      for (const column of result.columns) {
        if (!Object.hasOwn(source, column)) continue
        if (insertableSet.has(column)) values[column] = source[column] ?? null
        else if (!skippedSet.has(column)) { skippedSet.add(column); skippedColumns++ }
      }
      return { id: crypto.randomUUID(), values }
    })
    if (!built.some(row => Object.keys(row.values).length)) { setGridHint('复制的行没有可插入字段。'); return }
    const firstRow = draftStoreRef.current.current.draftRows.length
    mutateDraft(current => ({ ...current, draftRows: [...current.draftRows, ...built] }))
    setCell({ row: -(firstRow + 1), col: firstInsertableCol() })
    setGridHint(`已粘贴 ${built.length} 行${skippedColumns ? ` · 跳过 ${skippedColumns} 个只读列` : ''}`)
  }
  /** 删除选区行：数据行先记为待保存删除（不立即写库），草稿行只在本地移除；统一在对比页确认/撤销。 */
  const deleteRows = (rows: number[]) => {
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result || !capability?.canDelete || !rows.length) return
    const draftIndexes = [...new Set(rows.filter(row => row < 0).map(row => -row - 1))].sort((a, b) => b - a)
    const targets = [...new Set(rows.filter(row => row >= 0 && row < result.rows.length))].sort((a, b) => a - b)
    const currentDeleted = draftStoreRef.current.current.deletedRows
    const pending: [string, number][] = []
    for (const row of targets) {
      const key = rowKey(result.rows[row], row)
      if (!Object.hasOwn(currentDeleted, key)) pending.push([key, row])
    }
    if (!draftIndexes.length && !pending.length) return
    mutateDraft(current => {
      const nextDeleted = pending.length ? { ...current.deletedRows } : current.deletedRows
      const nextChanged = pending.length ? { ...current.changed } : current.changed
      for (const [key, row] of pending) {
        nextDeleted[key] = row
        // 同一行的未保存改值被删除替代：保存时只提交 DELETE，撤销删除后回到原值。
        delete nextChanged[key]
      }
      const nextDrafts = draftIndexes.length ? current.draftRows.filter((_, index) => !draftIndexes.includes(index)) : current.draftRows
      return { changed: nextChanged, draftRows: nextDrafts, deletedRows: nextDeleted }
    })
    if (pending.length) setGridHint(`已标记删除 ${pending.length} 行，保存前可在对比页撤销。`)
    else if (draftIndexes.length) setGridHint(`已移除 ${draftIndexes.length} 行新增草稿。`)
  }
  const rowLocatable = (row: (string | null)[]) => keyColumns.length > 0 && keyColumns.every(column => {
    const index = result?.columns.indexOf(column) ?? -1
    return index >= 0 && row[index] !== null && row[index] !== undefined
  })
  /** 组装当前草稿对应的 DML 操作（新增 + 修改 + 待保存删除）；保存与对比页撤销共用。 */
  const buildDraftOperations = (draft: {
    changed: Record<string, Record<string, string | null>>
    drafts: { id: string; values: Record<string, string | null> }[]
    deleted: Record<string, number>
  }) => {
    if (!result) return { operations: [], error: '当前结果仅支持查看。', blocked: 0 }
    let blocked = 0
    const liveChanged: Record<string, Record<string, string | null>> = {}
    const indexByKey = new Map<string, number>()
    result.rows.forEach((row, i) => {
      const key = rowKey(row, i)
      if (!indexByKey.has(key)) indexByKey.set(key, i)
    })
    for (const [key, patch] of Object.entries(draft.changed)) {
      if (Object.hasOwn(draft.deleted, key)) continue
      const index = indexByKey.get(key) ?? -1
      if (index >= 0 && rowLocatable(result.rows[index])) liveChanged[key] = patch
      else if (index >= 0) blocked++
    }
    const base = gridDraftOperations({ result, drafts: draft.drafts, changed: liveChanged, rowKey, sourceValues, sourceObject })
    const deletes = Object.entries(draft.deleted).flatMap(([key, index]) => {
      const row = result.rows[index]
      if (!row) return []
      if (!rowLocatable(row)) { blocked++; return [] }
      return [{ kind: 'delete' as const, rowKey: key, values: {}, original: sourceObject(row) }]
    })
    const operations = [...base.operations, ...deletes]
    if (base.error && base.error !== '没有待保存的修改。') return { operations: [], error: base.error, blocked }
    const error = operations.length ? undefined : blocked ? '待保存行缺少完整且非空的主键或唯一键，无法安全定位。' : base.error || '没有待保存的修改。'
    return { operations, error, blocked }
  }
  /** 点击保存前的共同准备：提交当前编辑框、绑定维护能力、生成待保存操作并写入保存器快照。返回待保存项数。 */
  const prepareDraftForSave = async (): Promise<number | undefined> => {
    const snapshot = snapshotRef.current
    const view = viewRef.current
    if (!ownsSnapshot(snapshot)) { setGridHint('原结果与草稿已冻结，请撤销修改并重新查询。'); return undefined }
    if (uncertainSave.current) { setGridHint('上次写入结果未知，请核验并撤销旧草稿、刷新结果后重新编辑。'); return undefined }
    if (!result) { setGridHint('当前结果仅支持查看。'); return undefined }
    if (!capability?.canEnable || !capability.table) { setGridHint(capability?.reason || '当前结果不能保存。'); return undefined }
    // 不等输入框先失焦：把正在输入的单格/批量草稿同步落入草稿存储，再统一从 ref 读最新改值。
    const activeElement = document.activeElement
    if (activeElement instanceof HTMLElement && activeElement.matches('.db-vr-editor')) activeElement.blur()
    gridRef.current?.commitPending()
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot) || viewRef.current !== view) return undefined
    if (!gate.ok) { setGridHint(gate.reason); return undefined }
    const { operations: ops, error } = buildDraftOperations({
      changed: draftStoreRef.current.current.changed,
      drafts: draftStoreRef.current.current.draftRows,
      deleted: draftStoreRef.current.current.deletedRows,
    })
    if (error) { setGridHint(error); return undefined }
    if (!gridSave.prepare(ops, () => ownsSnapshot(snapshot))) return undefined
    return ops.length
  }
  /** 保存直接提交，不再强制打开变更对比；右侧「变更预览」按钮按需查看。 */
  const save = async () => {
    if (saving || editLocked) return
    const count = await prepareDraftForSave()
    if (!count) return
    setGridSaveError('')
    setReviewError('')
    setReviewOpen(false)
    setGridHint(`正在保存 ${count} 项…`)
    await confirmSave({ fromPreview: false })
  }
  /** 右侧「变更预览」：只准备并打开面板，不提交。 */
  const openPreview = async () => {
    if (saving || editLocked) return
    const count = await prepareDraftForSave()
    if (!count) return
    setGridSaveError('')
    setReviewError('')
    setGridHint('')
    setReviewOpen(true)
  }
  const confirmSave = async (options: { fromPreview?: boolean } = {}) => {
    const fromPreview = options.fromPreview !== false
    const snapshot = snapshotRef.current
    if (!ownsSnapshot(snapshot) || !result) { setConfirmWrite(false); setReviewOpen(false); setGridHint('执行目标已变化，旧草稿不能提交。'); return }
    if (uncertainSave.current) { setGridHint('上次写入结果未知，不能再次提交旧草稿。'); setConfirmWrite(false); return }
    if (!capability?.table) return
    // 维护目标是 SQL 解析出的来源 schema（例如 other.t），不能被页签默认 schema 覆盖。
    const targetSchema = capability.schema || snapshot.schema
    const current = () => snapshotRef.current === snapshot && ownsSnapshot(snapshot)
    const draftNow = draftStoreRef.current.current
    const committedOps: DmlOp[] = []
    const mergeCommitted = () => {
      if (!committedOps.length) return
      const deleted = new Set<string>()
      const inserted = new Set<string>()
      const updates: CellChanges = {}
      for (const op of committedOps) {
        if (op.kind === 'delete' && op.rowKey) deleted.add(op.rowKey)
        if (op.kind === 'insert' && op.draftId) inserted.add(op.draftId)
        if (op.kind === 'update' && op.rowKey && draftNow.changed[op.rowKey]) updates[op.rowKey] = draftNow.changed[op.rowKey]
      }
      const deletedKeys = [...deleted]
      const drafts = draftNow.draftRows.filter(row => inserted.has(row.id))
      const nextResult = applySavedEdits({ result, keys: keyColumns, changed: updates, drafts, deletedKeys })
      setSteps(old => current() ? old.map((step, index) =>
        index === activeStep && step.result === result ? { ...step, result: nextResult } : step,
      ) : old)

      const liveDraft = draftStoreRef.current.current
      let nextChanged = { ...liveDraft.changed }
      for (const key of Object.keys(updates)) delete nextChanged[key]
      let nextDeleted = { ...liveDraft.deletedRows }
      if (deleted.size) {
        // 保留剩余草稿的行身份，缺键值的草稿以结果行号定位。
        const removedIndexes = new Set(deletedKeys.map(key => draftNow.deletedRows[key]))
        let offset = 0
        const nextIndexes = result.rows.map((_, index) => {
          if (removedIndexes.has(index)) offset++
          return index - offset
        })
        for (const key of deleted) delete nextDeleted[key]
        nextDeleted = Object.fromEntries(Object.entries(nextDeleted).map(([key, index]) =>
          [key.startsWith('#') ? `#${nextIndexes[index]}` : key, nextIndexes[index]],
        ))
        nextChanged = Object.fromEntries(Object.entries(nextChanged).map(([key, patch]) =>
          [key.startsWith('#') ? `#${nextIndexes[Number(key.slice(1))]}` : key, patch],
        ))
      }
      applyDraftStore(createGridDraftHistory({
        changed: nextChanged,
        draftRows: liveDraft.draftRows.filter(row => !inserted.has(row.id)),
        deletedRows: nextDeleted,
      }))
      if (deleted.size || inserted.size) setCell(undefined)
    }
    setReviewError('')
    if (fromPreview) setGridHint('')
    await gridSave.submit({
      current,
      execute: op => executeDmlOp(bridge, connection, targetSchema, capability.table!, op, current),
      executeBatch: ops => executeDmlBatch(bridge, connection, targetSchema, capability.table!, ops, current),
      committed: op => { committedOps.push(op) },
      success: () => {
        if (!current()) return
        mergeCommitted()
        setEditing(undefined)
        setEditingDirty(false)
        setReviewOpen(false)
        setGridSaveError('')
        setGridHint(`已保存 ${committedOps.length} 项修改；结果保持当前视图，未重新查询。`)
      },
      failure: error => {
        const text = error instanceof Error ? error.message : '保存失败'
        const unknown = (error as { effect?: string })?.effect === 'unknown'
        if (unknown) verificationRead.current = { sql: snapshot!.statements[0], schema: snapshot!.schema }
        if (!current()) return
        mergeCommitted()
        if (fromPreview) {
          setReviewError(text)
          setGridSaveError('')
        } else {
          setGridSaveError(text)
          setReviewError('')
        }
        setGridHint(unknown ? '写入结果未知，请先核验并刷新结果' : '保存失败，本批已全部回滚')
      },
    })
  }
  /**
   * 对比弹窗内修改或还原后，重建待提交操作并同步保存器的操作快照；
   * 全部还原时关闭弹窗并回到表格；出现新的阻塞错误时同样关闭并提示原因。
   */
  const applyReviewDraft = (nextCurrent: GridDraftState) => {
    const rebuilt = buildDraftOperations({ changed: nextCurrent.changed, drafts: nextCurrent.draftRows, deleted: nextCurrent.deletedRows })
    if (rebuilt.error) {
      gridSave.discard()
      setReviewOpen(false)
      setGridHint(rebuilt.error === '没有待保存的修改。' ? '已还原全部修改。' : rebuilt.error)
      return undefined
    }
    if (!gridSave.prepare(rebuilt.operations, () => ownsSnapshot(snapshotRef.current))) return undefined
    setReviewError('')
    setReviewOpen(true)
    return rebuilt
  }
  /** 对比弹窗还原：只移除指定项，并同步重建待提交操作；全部还原完自动回到表格。 */
  const revokeReviewItems = (ids: string[]) => {
    if (saving || !ids.length) return
    const nextCurrent = mutateDraft(current => {
      const nextChanged = { ...current.changed }
      let nextDrafts = current.draftRows
      const nextDeleted = { ...current.deletedRows }
      for (const id of ids) {
        if (id.startsWith('update:')) delete nextChanged[id.slice('update:'.length)]
        else if (id.startsWith('insert:')) {
          const draftId = id.slice('insert:'.length)
          nextDrafts = nextDrafts.filter(row => row.id !== draftId)
        } else if (id.startsWith('delete:')) delete nextDeleted[id.slice('delete:'.length)]
      }
      return { changed: nextChanged, draftRows: nextDrafts, deletedRows: nextDeleted }
    })
    const rebuilt = applyReviewDraft(nextCurrent)
    if (!rebuilt) return
    setGridHint(`已还原 ${ids.length} 项，剩余 ${rebuilt.operations.length} 项待保存。`)
  }
  /** 对比弹窗内直接修改新值：写回同一份草稿（保留撤销历史），并立即同步待提交操作；返回弹窗是否仍保持打开。 */
  const editReviewCell = (id: string, column: string, value: string): boolean => {
    if (saving || !result) return true
    const colIndex = result.columns.indexOf(column)
    if (colIndex < 0) return true
    let nextCurrent: GridDraftState | undefined
    if (id.startsWith('update:')) {
      const key = id.slice('update:'.length)
      const rowIndex = result.rows.findIndex((row, index) => rowKey(row, index) === key)
      if (rowIndex < 0) return true
      nextCurrent = mutateDraft(current => ({
        ...current,
        changed: commitCellChange(result, keyColumns, current.changed, { row: rowIndex, col: colIndex }, value),
      }))
    } else if (id.startsWith('insert:')) {
      const draftId = id.slice('insert:'.length)
      if (!draftStoreRef.current.current.draftRows.some(row => row.id === draftId)) return true
      nextCurrent = mutateDraft(current => ({
        ...current,
        draftRows: current.draftRows.map(row => row.id === draftId ? { ...row, values: { ...row.values, [column]: value } } : row),
      }))
    } else return true
    const rebuilt = applyReviewDraft(nextCurrent)
    if (rebuilt) setGridHint('')
    return !!rebuilt
  }
  /** 对比弹窗单元格还原：修改行只回退该列改值（整行改回原值后自动移除）；新增行该列清回「默认值」。 */
  const revertReviewCell = (id: string, column: string) => {
    if (saving || !result) return
    const colIndex = result.columns.indexOf(column)
    if (colIndex < 0) return
    let nextCurrent: GridDraftState | undefined
    if (id.startsWith('update:')) {
      const key = id.slice('update:'.length)
      const rowIndex = result.rows.findIndex((row, index) => rowKey(row, index) === key)
      if (rowIndex < 0) return
      nextCurrent = mutateDraft(current => ({
        ...current,
        changed: commitCellChange(result, keyColumns, current.changed, { row: rowIndex, col: colIndex }, result.rows[rowIndex]?.[colIndex] ?? null),
      }))
    } else if (id.startsWith('insert:')) {
      const draftId = id.slice('insert:'.length)
      if (!draftStoreRef.current.current.draftRows.some(row => row.id === draftId && Object.hasOwn(row.values, column))) return
      nextCurrent = mutateDraft(current => ({
        ...current,
        draftRows: current.draftRows.map(row => {
          if (row.id !== draftId) return row
          const values = { ...row.values }
          delete values[column]
          return { ...row, values }
        }),
      }))
    } else return
    const rebuilt = applyReviewDraft(nextCurrent)
    if (rebuilt) setGridHint(`已还原 ${column} 单元格。`)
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
    if (busy || !Number.isInteger(index) || !steps[index] || protectGridEdits()) return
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
    resetDraft()
    setReviewOpen(false)
    setGridHint('')
    if (!next.length) { setPane('message'); setMessage('') }
  }
  /**
   * 「清空」= 连本次执行的所有派生态一起清：正文、结果集、归档、网格草稿/选中、维护能力、运行快照。
   * 只清 sql/steps 会留下幽灵脏状态——useTabUsage 一直报脏，32MB 驱逐永远跳过该页签，
   * 撤销按钮亮着却没有任何可撤销的内容。
   */
  const clearWorkspace = () => {
    if (protectGridEdits()) return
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
    resetDraft()
    setReviewOpen(false)
    setCopiedRows(null)
    setCell(undefined)
    setEditing(undefined)
    setEditingDirty(false)
    setGridHint('')
    setCapability(undefined)
    invalidateCapability()
    setConfirmWrite(false)
    snapshotRef.current = undefined
    setResultSnapshot(undefined)
  }
  // 数据编辑工具条四个按钮的禁用口径（本批裁决）：批量结果 / 只读连接 / 正在保存时必须「可见但不可用」。
  // 置灰而不是隐藏 —— 隐藏会让功能凭空消失，用户看不出这里有东西。
  // 编辑结束（提交/取消/结果失效）后由网格上报 false；这里兜底，防止 editing 被外部清空时残留。
  useEffect(() => { if (!editing) setEditingDirty(false) }, [editing])
  const editLocked = saving || !singleSelect || !writable
  const historyEnabled = !editLocked && !reviewOpen && !uncertainSave.current && !staleResult
  const canUndoHistory = draftStore.past.length > 0
  const canRedoHistory = draftStore.future.length > 0
  const undoDraftAction = () => {
    if (!historyEnabled) return
    const current = draftStoreRef.current
    const next = undoGridDraft(current)
    if (next === current) return
    applyDraftStore(next)
    setEditing(undefined)
    setGridHint('')
  }
  const redoDraftAction = () => {
    if (!historyEnabled) return
    const current = draftStoreRef.current
    const next = redoGridDraft(current)
    if (next === current) return
    applyDraftStore(next)
    setEditing(undefined)
    setGridHint('')
  }
  // 撤销/重做快捷键：编辑输入框聚焦时让 Ctrl+Z 走文本撤销；其余场景由草稿历史栈接管。
  useEffect(() => {
    if (!active || !historyEnabled) return
    const onUndoRedoKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return
      const key = event.key.toLowerCase()
      const isUndo = key === 'z' && !event.shiftKey
      const isRedo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)
      if (!isUndo && !isRedo) return
      const current = draftStoreRef.current
      if (isUndo ? !(current.past.length > 0 || editingDirty) : !current.future.length) return
      event.preventDefault()
      event.stopPropagation()
      if (isUndo) undoDraftAction()
      else redoDraftAction()
    }
    window.addEventListener('keydown', onUndoRedoKey, true)
    return () => window.removeEventListener('keydown', onUndoRedoKey, true)
  }, [active, historyEnabled, editingDirty])
  // 结果区常用快捷键：只在焦点/悬停在结果框内生效，不抢 SQL 编辑器、查找框、预览弹窗和普通输入框。
  useEffect(() => {
    if (!active) return
    const onResultKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const activeElement = document.activeElement instanceof Element ? document.activeElement : null
      const frame = tabRef.current?.querySelector('.db-query-result-frame')
      if (!frame) return
      const bodyFocus = !activeElement || activeElement === document.body || activeElement === document.documentElement
      // 焦点丢到 body（例如保存按钮重渲染）仍视为结果区范围，避免有草稿时 Ctrl+S 落到 SQL 保存查询。
      const inScope = bodyFocus || !!frame.contains(target) || !!frame.contains(activeElement) || !!(frame instanceof HTMLElement && frame.matches(':hover'))
      if (!inScope) return
      const blockedSelector = '.cm-editor, input, textarea, select, [contenteditable="true"], [contenteditable=""], .db-save-review-layer, .db-dialog, .db-grid-find-popover'
      const inResultEditor = !!target?.closest('.db-cell-editor, .db-vr-editor') || !!activeElement?.closest('.db-cell-editor, .db-vr-editor')
      const blockedControl = !!target?.closest(blockedSelector) || !!activeElement?.closest(blockedSelector)
      const key = event.key.toLowerCase()
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.altKey && !event.shiftKey && key === 's') {
        if (blockedControl && !inResultEditor) return
        if (reviewOpen) return
        // 没有结果草稿时把 Ctrl+S 交给 SQL 页签自己的「保存到查询」；有改动就优先保存修改。
        if (!inResultEditor && !hasEdits) return
        event.preventDefault()
        event.stopPropagation()
        if (saving) return
        if (!singleSelect || !writable || !capability?.canEnable) return
        void save()
        return
      }
      if (blockedControl || reviewOpen) return
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'p') {
        if (!singleSelect || !writable || !hasEdits || saving || editLocked) return
        event.preventDefault()
        event.stopPropagation()
        void openPreview()
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'n') {
        if (!singleSelect || !writable || !capability?.canInsert || editLocked || capabilityBusy || uncertainSave.current || staleResult) return
        event.preventDefault()
        event.stopPropagation()
        void addRow()
        return
      }
    }
    window.addEventListener('keydown', onResultKey, true)
    return () => window.removeEventListener('keydown', onResultKey, true)
  }, [active, saving, reviewOpen, singleSelect, writable, capability, hasEdits, editLocked, capabilityBusy, staleResult, uncertainSave, save, openPreview, addRow])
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
  // 保存前对比弹窗的数据：仅在弹窗打开时构建，避免每次网格渲染都为全部变更行生成整行快照。
  // 只展示「主键/唯一键列 + 有改动的列」：未修改列不进入对比表，显著减少弹窗首帧的节点量与打开耗时；
  // 没有可靠键列时退回全部列，保证缺键行/删除行仍可辨认。
  const reviewItems: SaveReviewItem[] = []
  const reviewColumns: string[] = []
  if (result && reviewOpen) {
    const keySet = new Set(keyColumns)
    const changedColumns = new Set<string>()
    for (const [key, patch] of Object.entries(changed)) {
      if (Object.hasOwn(deletedRows, key)) continue
      for (const column of Object.keys(patch)) changedColumns.add(column)
    }
    for (const draft of draftRows) for (const column of Object.keys(draft.values)) changedColumns.add(column)
    for (const column of result.columns) {
      if (!keySet.size || keySet.has(column) || changedColumns.has(column)) reviewColumns.push(column)
    }
    const specs = reviewColumns.map(column => ({ column, colIndex: result.columns.indexOf(column) }))
    const indexByKey = new Map<string, number>()
    result.rows.forEach((row, index) => {
      const key = rowKey(row, index)
      if (!indexByKey.has(key)) indexByKey.set(key, index)
    })
    const keyLabelOf = (row: (string | null)[], index: number) => keyColumns.length
      ? keyColumns.map(key => {
          const value = row[result.columns.indexOf(key)] ?? null
          return `${key}=${value === null ? 'NULL' : value}`
        }).join(' · ')
      : `第 ${index + 1} 行`
    for (const [key, patch] of Object.entries(changed)) {
      if (Object.hasOwn(deletedRows, key)) continue
      const index = indexByKey.get(key) ?? -1
      const row = index >= 0 ? result.rows[index] : undefined
      const blocked = !row || !rowLocatable(row)
      const cells = specs.map(({ column, colIndex }) => {
        const before = row ? row[colIndex] ?? null : null
        const modified = !!row && Object.hasOwn(patch, column)
        return {
          column,
          before,
          after: modified ? patch[column] : before,
          changed: modified,
          editable: !blocked && editableResultColumns.includes(column),
        }
      })
      reviewItems.push({ id: `update:${key}`, kind: 'update', keyLabel: row ? keyLabelOf(row, index) : key, cells, blocked })
    }
    draftRows.forEach((draft, index) => {
      const cells = specs.map(({ column }) => {
        const assigned = Object.hasOwn(draft.values, column)
        return {
          column,
          after: assigned ? draft.values[column] : undefined,
          absent: !assigned,
          editable: insertableResultColumns.includes(column),
        }
      })
      const keyPart = keyColumns.flatMap(key => draft.values[key] == null ? [] : [`${key}=${draft.values[key]}`]).join(' · ')
      reviewItems.push({ id: `insert:${draft.id}`, kind: 'insert', keyLabel: keyPart || `新行 ${index + 1}`, cells })
    })
    for (const [key, index] of Object.entries(deletedRows)) {
      const row = result.rows[index]
      if (!row) continue
      const cells = specs.map(({ column, colIndex }) => ({
        column,
        before: row[colIndex] ?? null,
        editable: false,
      }))
      reviewItems.push({ id: `delete:${key}`, kind: 'delete', keyLabel: keyLabelOf(row, index), cells, blocked: !rowLocatable(row) })
    }
  }
  const foot = resultFoot({ result, pane, busy, steps, activeStep })
  const summaryNode = foot.summary ? <>
    {foot.summary}
    {copiedRows?.length ? <span className="db-foot-copy-hint"><i>·</i><span>已复制 <b>{copiedRows.length}</b> 行</span></span> : null}
    {gridHint
      ? <span className="db-foot-hint db-muted db-query-result-hint" role="status" title={gridHint}><i>·</i><span>{gridHint}</span></span>
      : null}
  </> : undefined
  // 图表页签只按批次判断是否出现：若跟着当前结果变，点「结果1」时页签会凭空冒出并把其它页签挤位。
  const chartable = steps.some(step => (step.result?.columns.length || 0) > 0)
  // V8 卡头条目片段：详情·相似 / 版本·未保存 / ⋯ 与弹层；查询名称只在页签显示。
  const header = useSqlTabKnowledgeHeader({
    unavailable, similarHits, binding, onSimilar, dirty, meta, setMeta, remote, applyRemote,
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
      leading={leading}
      entryActions={header.entryActions}
      runFileAction={{ disabled: unavailable || !connection.live, disabledReason: !connection.live ? '连接未建立' : '当前查询不可用', onClick: () => setSqlFileOpen(true) }}
      headerContext={header.context}
      runAfter={<SqlSchemaSlot connection={connection} schema={schema} schemas={schemas} onSchemaChange={onSchemaChange} />}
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
      toolbarExtra={<SqlTableSlot connection={connection} schema={schema} cache={cache} picked={pickedTable} onPickTable={pickTable} onConnect={onConnect} />}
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
        summary={summaryNode}
        footNotice={gridSaveError ? <div className="db-result-save-error" role="alert">
          <span className="db-result-save-error-text" title={gridSaveError}><b>保存失败：</b>{gridSaveError}</span>
          {!uncertainSave.current && <button type="button" onClick={() => void save()} disabled={saving || editLocked}>重试</button>}
        </div> : undefined}
        exportActions={result?.columns.length ? <>
          {/* 查找入口已收进底栏「查找 Ctrl F」（v1.3）：头部动作组只留导出。 */}
          <ResultExportButtons result={result} />
        </> : null}
        leadingActions={<SqlTabResultLeadingActions editLocked={editLocked} capability={capability} maintenanceReason={maintenanceReason} saving={saving} capabilityBusy={capabilityBusy} hasEdits={hasEdits} canUndo={historyEnabled && (canUndoHistory || editingDirty)} canRedo={historyEnabled && canRedoHistory} onUndo={undoDraftAction} onRedo={redoDraftAction} addRow={addRow} save={save} discardEdits={discardEdits} uncertainSave={uncertainSave} showEditActions={singleSelect && writable && !!(capability?.canInsert || capability?.canUpdate || capability?.canDelete)} searchOpen={resultSearchOpen} onOpenSearch={() => setResultSearchOpen(open => !open)} />}
        actions={<SqlTabResultActions pagedResult={pagedResult} busy={busy} saving={saving} pageIndex={pageIndex} turnManualPage={turnManualPage} exporting={exportRows} exportAll={exportAll} cancelExport={cancelExport} singleSelect={singleSelect} capabilityBusy={capabilityBusy} maintenanceReason={maintenanceReason} copiedRowCount={copiedRows?.length || undefined} onPasteCopiedRow={() => void pasteCopiedRows()} previewCount={singleSelect && writable ? (Object.keys(changed).filter(key => !Object.hasOwn(deletedRows, key)).length + draftRows.length + Object.keys(deletedRows).length + (editingDirty ? 1 : 0)) : 0} onPreview={singleSelect && writable ? () => void openPreview() : undefined} viewMode={resultView} onViewModeChange={result?.columns.length ? switchResultView : undefined} />}
        message={steps.length ? <>
          {/* 操作回执（如「结果已删除」「请先选择原执行目标」）压成一行提示：完整逐条信息已在下方回执行里。 */}
          {message && <p className="db-sql-step-notice" role="status">{message}</p>}
          <SqlReceipts localSteps={steps} actions={(step, index) => sqlStepCanRetry(step) && !busy ? <div className="db-sql-step-actions">
            <button type="button" className="is-danger" onClick={() => retryOne(index)}>仅重试此条</button>
            {index < steps.length - 1 && <button type="button" onClick={() => continueFrom(index)}>从此条继续</button>}
          </div> : undefined} />
        </> : <pre className="db-cell-detail">{message}</pre>}
      >
        {(() => {
          const step = steps[activeStep]
          if (!step) return null
          if (result && result.columns.length) {
            return <>
              <QueryResultGrid
                ref={gridRef}
                viewMode={resultView}
                columnViews={columnViews.current}
                searchOpen={resultSearchOpen}
                onSearchOpenChange={setResultSearchOpen}
                valueContext={oracleContext}
                retainOracleRefs
                result={result} readOnly={staleResult || uncertainSave.current || !singleSelect || !writable || !capability?.canUpdate} allowInsert={!staleResult && !uncertainSave.current && !!singleSelect && writable && !!capability?.canInsert} primaryKeys={keyColumns} changed={changed} draftRows={draftRows} deletedRows={Object.values(deletedRows)} selected={cell} editing={editing} autoIncrement={identityResultColumns} editableColumns={editableResultColumns} insertableColumns={insertableResultColumns}
                onSelect={setCell} onHint={setGridHint} onRowsCopied={rememberCopiedRows} onApplyEdits={applyBatchEdits} onEditStart={pos => {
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
                onDraftChange={(id, column, value) => {
                  setEditing(undefined)
                  mutateDraft(current => ({ ...current, draftRows: current.draftRows.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row) }))
                }}
                onRowSelect={row => setCell({ row, col: 0 })}
                dialect={connection.dialect}
                catalog={!staleResult ? { connection, cache } : undefined}
                onCopyError={setGridHint}
                onRowsDelete={rows => deleteRows(rows)}
                canDeleteRows={ownsSnapshot(snapshotRef.current) && !uncertainSave.current && !!singleSelect && writable && !!capability?.canDelete}
                deleteHint={capability?.deleteReason || capability?.reason || maintenanceReason}
                emptyRetry={result.rows.length ? undefined : () => retryOne(activeStep)}
                extraMenu={pos => {
                  const column = result.columns[pos.col]
                  const cellValue = pos.row < 0 ? draftRows[-pos.row - 1]?.values[column] ?? null : result.rows[pos.row]?.[pos.col] ?? null
                  const allowed = ownsSnapshot(snapshotRef.current) && !uncertainSave.current && writable && (pos.row < 0 ? insertableResultColumns : editableResultColumns).includes(column) && (pos.row < 0 ? capability?.canInsert : capability?.canUpdate) && !isBinaryCell(result, pos.col, cellValue)
                  if (!allowed) return null
                  const updateDraftRowByRow = (row: number, updater: (values: Record<string, string | null>) => Record<string, string | null>) => {
                    mutateDraft(current => ({ ...current, draftRows: current.draftRows.map((draft, index) => -(index + 1) === row ? { ...draft, values: updater(draft.values) } : draft) }))
                  }
                  return <>
                    {pos.row < 0 && <button type="button" onClick={() => updateDraftRowByRow(pos.row, values => { const next = { ...values }; delete next[column]; return next })}><RotateCcw size={14} aria-hidden="true" />使用默认值</button>}
                    <button type="button" onClick={() => pos.row < 0 ? updateDraftRowByRow(pos.row, values => ({ ...values, [column]: null })) : commitCell(pos, null)}><CircleSlash size={14} aria-hidden="true" />设置为 NULL</button>
                    <button type="button" onClick={() => pos.row < 0 ? updateDraftRowByRow(pos.row, values => ({ ...values, [column]: '' })) : commitCell(pos, '')}><Quote size={14} aria-hidden="true" />设置为空字符串</button>
                  </>
                }}
                detailColumn={cell != null ? result.columns[cell.col] : undefined}
                detailValue={cell != null ? selectedCellValue() : undefined}
                detailEditable={ownsSnapshot(snapshotRef.current) && !uncertainSave.current && !!singleSelect && writable && cell != null && (cell.row < 0 ? !!capability?.canInsert && insertableResultColumns.includes(result.columns[cell.col] || '') : !!capability?.canUpdate && editableResultColumns.includes(result.columns[cell.col] || ''))}
                onDetailApply={text => {
                  if (!cell) return
                  if (cell.row < 0) {
                    const id = draftStoreRef.current.current.draftRows[-cell.row - 1]?.id
                    if (id) mutateDraft(current => ({ ...current, draftRows: current.draftRows.map(row => row.id === id ? { ...row, values: { ...row.values, [result.columns[cell.col]]: text } } : row) }))
                  } else commitCell(cell, text)
                }}
              />
              {reviewOpen && <SaveReviewPanel
                target={capability ? [capability.schema, capability.table].filter(Boolean).join('.') : ''}
                connection={connection.name}
                columns={reviewColumns}
                items={reviewItems}
                saving={saving}
                error={reviewError}
                onBack={() => { if (saving) return; setReviewOpen(false); setConfirmWrite(false); setReviewError(''); setGridHint('') }}
                onConfirm={() => void confirmSave()}
                onRevoke={revokeReviewItems}
                onRevertCell={revertReviewCell}
                onEditCell={editReviewCell}
              />}
            </>
          }
          return <pre className="db-cell-detail" aria-busy={step.status === 'pending' || step.status === 'running' || undefined}>{step.error || step.result?.message || (step.status === 'skipped' ? '未执行' : step.status === 'pending' || step.status === 'running' ? '执行中…' : '无结果集')}</pre>
        })()}
      </QueryResultFrame>}
    />
    {header.overlays}
    <SqlTabSaveDialog knowledge={knowledge} sql={sql} bridge={bridge} connection={connection} schema={schema}
      onSavedExperience={onSavedExperience} onBound={onBound} onTitle={onTitle} onCompareMerge={onCompareMerge} onOpenSimilar={onOpenSimilar} />
    {active && sqlFileOpen && <SqlFileImportDialog bridge={bridge} connection={connection} schema={schema} onClose={() => setSqlFileOpen(false)} />}
  </div>
}

const MemoSqlWorkspaceTab = memo(SqlWorkspaceTabContents, sameDisplayProps)
export function SqlWorkspaceTab(props: Parameters<typeof SqlWorkspaceTabContents>[0]) {
  return <MemoSqlWorkspaceTab {...useLiveCallbacks(props)} />
}
