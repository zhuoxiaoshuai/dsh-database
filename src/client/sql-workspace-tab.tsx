import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import {IconButton} from './workspace/parts/controls/button.tsx'
import {BookMarked,Check,Pin,PinOff,Plus,Trash2,X} from 'lucide-react'
import {useWorkspaceVisible,useWorkspaceUsage} from './workspace/parts/retained-workspace.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { UnknownGridNotice } from './sql/unknown-grid-notice.tsx'
import { SqlReceipts } from './sql/sql-receipts.tsx'
import { SqlRunWorkspace } from './sql-run-workspace.tsx'
import { SaveExperienceDialog } from './save-experience-dialog.tsx'
import { publishExperienceFromSql } from '../shared/publish-experience.ts'
import { formatSqlParseIssue, type SqlParseIssue } from '../shared/sql-parse-issue.ts'
import { isBinaryCell } from './data-grid.tsx'
import { QueryResultFrame, type QueryResultPane } from './workspace/parts/layout/query-result-frame.tsx'
import { ResultSetTabs } from './sql-result-section.tsx'
import { NoticeToast } from './workspace/parts/feedback/notice-toast.tsx'
import { QueryResultGrid } from './query-result-grid.tsx'
import { useOracleResultRefs } from './oracle-value-panel.tsx'
import { TableStructurePane } from './table-structure-pane.tsx'
import { SqlPickersSlot } from './sql-pickers-slot.tsx'
import { resultFoot, RESULT_FOOT_CLASS, RESULT_FOOT_KEEP } from './sql-result-foot.tsx'
import { ConfirmWriteDialog } from './confirm-write-dialog.tsx'
import { useWorkbenchConfirm } from './workspace/parts/overlay/confirm.tsx'
import { executeDmlOp } from './execute-dml.ts'
import { useGridSave } from './sql/use-grid-save.ts'
import { useTabExecution } from './sql/use-tab-execution.ts'
import { useQueryMaintenance } from './sql/use-query-maintenance.ts'
import { canReplaySqlRun, type SqlRunSnapshot} from './sql/run-snapshot.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { createSqlBatch, resultTabLabel, runSqlBatch, resolveRunStatements, summarizeBatchOutcome, type SqlStep } from '../shared/sql-batch.ts'
import { executionTargetSchema, canManualWrite, environmentLabel, normalizeEnvironment, type Connection, type KnowledgeTabBinding, type Result, type WorkspaceBridge } from '../shared/workbench.ts'
import { classifyManualSql, stripLeadingComments, wrapExplainSql } from '../shared/sql-text.ts'
import { gridDraftOperations, commitCellChange, applySavedEdits, rowKey as gridRowKey, selectedCellValue as gridSelectedCellValue, type CellChanges } from './editable-grid-state.ts'
import { SQL_SPLIT_RATIO_DEFAULT } from './sql-pane-layout.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../shared/limits.ts'
import { ResultExportButtons } from './results.tsx'
import { archiveResultSet, type ArchivedResultSet } from './sql/result-sets.ts'
import { ArchivedResultView } from './sql/archived-result-view.tsx'
import type { SimilarHit } from './sql/knowledge-dialogs.tsx'

function SqlWorkspaceTabContents({
  bridge, connection, schema, schemas, cache, initialSql, tabId, tabName, savedExperience, binding, contentEpoch, templateReloadKey, active = true, onStatus, onSql, onSavedExperience, onBound, onTitle, onDirty, onSaveHandle, onCloseTab, onCompareMerge, onOpenSimilar, onSimilar, onSchemaChange, connections, onConnectionChange,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  /** 页签可切换的连接；切换即改页签自己的目标，不动左侧树。 */
  connections?: readonly Connection[]
  onConnectionChange?(connectionId: string): void
  schema: string
  schemas: string[]
  cache: SchemaCache
  initialSql: string
  tabId?: string
  tabName?: string
  savedExperience?: boolean
  /** 与经验条目的绑定；有绑定时保存直接写回条目，不再弹保存弹窗。 */
  binding?: KnowledgeTabBinding
  /** 外部动作（合并改绑）用递增序号强制刷新正文与绑定镜像。 */
  contentEpoch?: number
  templateReloadKey?: number
  active?: boolean
  onStatus(status: { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }): void
  onSql(sql: string): void
  onSavedExperience(): void
  /** 保存成功后的回执：原地绑定/更新页签，不关闭也不跳转。 */
  onBound?(binding: KnowledgeTabBinding): void
  /** 绑定页签头部的标题输入：提交后立刻镜像到页签名（脏点由本地差异决定）。 */
  onTitle?(title: string): void
  /** 把脏状态抬到页签条，供脏点与关闭确认使用。 */
  onDirty?(dirty: boolean): void
  /** 关闭确认里「保存并关闭」需要的保存句柄。 */
  onSaveHandle?(handler: (() => Promise<boolean>) | undefined): void
  /** 只读横幅里的「关闭页签」。 */
  onCloseTab?(): void
  /** 保存弹窗里命中相似条目时，另存为新条目并直接打开对比页（target=新条目，source=相似条目）。 */
  onCompareMerge?(templateId: string, similarId: string): void
  /** 命中完全相同的条目时，直接打开已有条目查看。 */
  onOpenSimilar?(templateId: string): void
  /** 绑定页签的「相似 N」：带上当前比对结果，由工作区统一弹相似列表。 */
  onSimilar?(entryId: string, hits: SimilarHit[]): void
  onSchemaChange(schema: string): void
}) {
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
  const [picked, setPicked] = useState('')
  const [showStructure, setShowStructure] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState('')
  const [saveDefaultName, setSaveDefaultName] = useState('')
  const [saveNameHint, setSaveNameHint] = useState('')
  const [saveParseHint, setSaveParseHint] = useState('')
  const [saveNameLoading, setSaveNameLoading] = useState(false)
  const [saveSimilar, setSaveSimilar] = useState<{ id: string; title: string; exact?: boolean }[]>([])
  const [similarHits, setSimilarHits] = useState<SimilarHit[]>([])
  const [dirty, setDirty] = useState(!savedExperience && !binding)
  // 绑定态：标题/简介/标签是条目的镜像，脏判断全都基于「当前值 vs 上次确认落盘值」。
  const [title, setTitle] = useState(binding ? (tabName || binding.title) : '')
  const [meta, setMeta] = useState({ summary: '', tags: '' })
  const [savedMeta, setSavedMeta] = useState({ summary: '', tags: '' })
  const [savedTitle, setSavedTitle] = useState(binding?.title || '')
  const [remote, setRemote] = useState<{ title: string; version: number; item: { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] } }>()
  const [unavailable, setUnavailable] = useState(false)
  const metaLoaded = useRef(false)
  const remoteSeq = useRef(0)
  // 绑定页签的脏判断只看「当前正文 vs 上次落盘正文」，与 updatedAt 无关。
  const lastSavedSql = useRef(initialSql)
  const savingRef = useRef(false)
  const dirtyRef = useRef(false)
  dirtyRef.current = !!binding && (sql !== lastSavedSql.current || title !== savedTitle
    || meta.summary !== savedMeta.summary || meta.tags !== savedMeta.tags)
  const onSqlRef = useRef(onSql)
  onSqlRef.current = onSql
  const contentRef = useRef({ sql, title, meta })
  contentRef.current = { sql, title, meta }
  const writable = canManualWrite(connection.environment)
  const [changed, setChanged] = useState<Record<string, Record<string, string | null>>>({})
  const [draftRows, setDraftRows] = useState<{ id: string; values: Record<string, string | null> }[]>([])
  const workspaceVisible=useWorkspaceVisible();active=active&&workspaceVisible
  const [editing, setEditing] = useState<{ row: number; col: number }>()
  const [gridHint, setGridHint] = useState('')
  const gridSave = useGridSave()
  const { saving, confirmWrite, setConfirmWrite, uncertainSave, unknownWrite } = gridSave
  // E §4 I3：busy 是渲染态，同一个事件循环里的第二次点击读到的仍是旧值；
  // 进入异步前先同步置位，才能拦住连按产生的第二次执行。
  const executionLock = useRef(false)
  // 弹窗打开时就要显示与落盘一致的解析名（含去重序号），不能等保存完才补。
  useEffect(() => {
    if (!saveOpen) return
    const controller = new AbortController()
    let alive = true
    setSaveNameLoading(true)
    setSaveDefaultName('')
    setSaveNameHint('')
    setSaveParseHint('')
    setSaveSimilar([])
    void bridge.templates?.('knowledge-template-preview', { sql, dialect: connection.dialect, connectionId: connection.id }, controller.signal).then(raw => {
      if (!alive) return
      const result = raw as { generatedTitle?: string; generatedBase?: string; similar?: { id: string; title: string; exact?: boolean }[]; draft?: { parseIssue?: SqlParseIssue } }
      const generated = result.generatedTitle || ''
      setSaveDefaultName(generated)
      setSaveSimilar((result.similar || []).slice(0, 3))
      setSaveNameHint(generated && result.generatedBase && generated !== result.generatedBase ? `查询里已有同名条目，保存时会改成「${generated}」。` : '')
      // 保存前就把解析不出来的位置摊开，用户能当场改，而不是保存完再回来找。
      setSaveParseHint(result.draft?.parseIssue ? formatSqlParseIssue(result.draft.parseIssue) : '')
    }).catch(() => undefined).finally(() => { if (alive) setSaveNameLoading(false) })
    return () => { alive = false; controller.abort() }
  }, [saveOpen, sql, bridge, connection.id, connection.dialect])
  const verificationRead = useRef<{ sql: string; schema: string }>()
  // A hidden tab keeps its execution identity until its target changes or it closes.
  const viewIdentity = JSON.stringify([connection.id, connection.generation, schema, tabId])
  const saveOwner = useRef('')
  saveOwner.current = JSON.stringify([viewIdentity, binding?.entryId, binding?.version, contentEpoch])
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
  /** 陈旧结果提示改为浮动通知（用户 2026-11-15）：不占一行、可手动关闭；陈旧条件解除后重置。 */
  const [staleNoticeClosed, setStaleNoticeClosed] = useState(false)
  useEffect(() => { if (!staleResult) setStaleNoticeClosed(false) }, [staleResult])
  const [archived, setArchived] = useState<ArchivedResultSet[]>([])
  // 当前结果与归档由同一页签共同持有：只统计一次， pending/ dirty 仍保护整个页签。
  const workspacePayload = useMemo(() => [steps, archived], [steps, archived])
  useWorkspaceUsage(workspacePayload, busy || saving, Object.keys(changed).length > 0 || draftRows.length > 0)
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
  useEffect(() => { onSqlRef.current(sql); setDirty(binding ? sql !== lastSavedSql.current : true) }, [sql])
  useEffect(() => {
    if (!binding) return
    setDirty(sql !== lastSavedSql.current || title !== savedTitle
      || meta.summary !== savedMeta.summary || meta.tags !== savedMeta.tags)
  }, [title, meta.summary, meta.tags, savedTitle, savedMeta.summary, savedMeta.tags, binding])
  useEffect(() => { onDirty?.(binding ? dirty : false) }, [dirty, binding, onDirty])
  // 版本检查：干净静默刷新；脏只出横幅，绝不自动覆盖。条目归档/不存在时转只读。
  const checkRemote = async () => {
    if (!binding || !bridge.templates) return
    const seq = ++remoteSeq.current
    try {
      const raw = await bridge.templates('knowledge-template-get', { id: binding.entryId, connectionId: connection.id })
      if (seq !== remoteSeq.current) return
      const item = raw as { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] }
      if (!item || !item.id) throw new Error('条目不存在')
      const remoteMeta = { summary: item.summary || '', tags: (item.tags || []).join(', ') }
      if (!metaLoaded.current) {
        metaLoaded.current = true
        setMeta(remoteMeta); setSavedMeta(remoteMeta)
        if (!title.trim()) setTitle(item.title)
      }
      if (item.version !== binding.version) {
        if (dirtyRef.current) setRemote({ title: item.title, version: item.version, item })
        else applyRemote(item)
      }
      setUnavailable(false)
    } catch (error) {
      if (seq !== remoteSeq.current) return
      const message = error instanceof Error ? error.message : ''
      // 只有宿主明确回答「条目不存在 / 已归档 / 不属于此连接」才转只读。
      // 网络抖动、超时、回执不完整都不等于条目被归档：一次轮询失败就把正文锁死，用户只剩「另存为」。
      if (/不存在|已归档|不属于此连接|不属于当前连接/.test(message)) setUnavailable(true)
      else if (message) onStatus({ message: `条目状态未确认：${message}` })
    }
  }
  const applyRemote = (item: { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] }) => {
    const text = item.originalSql || ''
    setSql(text); lastSavedSql.current = text
    setTitle(item.title); setSavedTitle(item.title)
    const nextMeta = { summary: item.summary || '', tags: (item.tags || []).join(', ') }
    setMeta(nextMeta); setSavedMeta(nextMeta); metaLoaded.current = true
    setRemote(undefined); setUnavailable(false)
    onStatus({ message: '条目已在别处更新，已刷新' })
    onTitle?.(item.title)
    onBound?.({ entryId: item.id, version: item.version, title: item.title })
  }
  useEffect(() => {
    if (!active || !binding) return
    void checkRemote()
  }, [active, binding?.entryId, binding?.version, templateReloadKey])
  // 绑定页签的「相似 N」：只读比对当前落盘正文，按版本/外部刷新重算，不用每次敲键都打请求。
  useEffect(() => {
    if (!active || !binding || !bridge.templates || unavailable) { setSimilarHits([]); return }
    const controller = new AbortController()
    let alive = true
    const timer = window.setTimeout(() => {
      void bridge.templates!('knowledge-template-preview', { sql: lastSavedSql.current, dialect: connection.dialect, connectionId: connection.id }, controller.signal)
        .then(raw => {
          if (!alive) return
          const hits = ((raw as { similar?: SimilarHit[] }).similar || []).filter(hit => hit.id !== binding.entryId)
          setSimilarHits(hits.slice(0, 9))
        })
        .catch(() => { if (alive) setSimilarHits([]) })
    }, 600)
    return () => { alive = false; window.clearTimeout(timer); controller.abort() }
  }, [active, binding?.entryId, binding?.version, templateReloadKey, unavailable, bridge, connection.id, connection.dialect])
  useEffect(() => {
    if (!binding) return
    onSaveHandle?.(() => saveRef.current())
    return () => onSaveHandle?.(undefined)
  }, [binding?.entryId])
  // 合并改绑等外部动作：递增 contentEpoch 才刷新正文，避免用户输入被父级同步覆盖。
  useEffect(() => {
    if (!contentEpoch) return
    setSql(initialSql); lastSavedSql.current = initialSql
    metaLoaded.current = false
    if (binding) { setTitle(binding.title); setSavedTitle(binding.title) }
    setDirty(false); setRemote(undefined); setUnavailable(false)
  }, [contentEpoch])
  const parseTags = (value: string) => value.split(/[,，\s]+/).map(tag => tag.trim()).filter(Boolean)
  /**
   * 保存动作的核心逻辑：API 调用 + 镜像更新。saveBound / saveAsNew 的共同骨架。
   * 入口前置（不可用、脏、保存中）由调用方裁决，performSave 只负责 saveBusy/savingRef/sql.trim 这个通用闸门。
   */
  const performSave = async (mode: 'update' | 'create', extra: Record<string, unknown>,
    versionFallback: number, okLabel: string, failLabel: string): Promise<boolean> => {
    if (saveBusy || savingRef.current || !sql.trim()) return false
    const owner = saveOwner.current
    const requested = { sql, title, savedTitle: title.trim() || binding!.title, summary: meta.summary, tags: meta.tags }
    savingRef.current = true
    setSaveBusy(true)
    setSaveError('')
    try {
      const raw = await bridge.templates!('knowledge-template-publish', {
        sql: requested.sql,
        dialect: connection.dialect,
        connectionId: connection.id,
        schema: schema || undefined,
        title: requested.savedTitle,
        summary: requested.summary,
        tags: parseTags(requested.tags),
        ...extra,
      })
      if (owner !== saveOwner.current) return true
      const saved = raw as { id: string; title: string; version: number; summary?: string; tags?: string[]; parseIssue?: SqlParseIssue }
      const current = contentRef.current
      const acceptTitle = current.title === requested.title
      const acceptSummary = current.meta.summary === requested.summary
      const acceptTags = current.meta.tags === requested.tags
      const nextSavedTitle = acceptTitle ? saved.title || requested.savedTitle : requested.savedTitle
      const nextMeta = {
        summary: acceptSummary && typeof saved.summary === 'string' ? saved.summary : current.meta.summary,
        tags: acceptTags && Array.isArray(saved.tags) ? saved.tags.join(', ') : current.meta.tags,
      }
      const nextSavedMeta = {
        summary: acceptSummary && typeof saved.summary === 'string' ? saved.summary : requested.summary,
        tags: acceptTags && Array.isArray(saved.tags) ? saved.tags.join(', ') : requested.tags,
      }
      lastSavedSql.current = requested.sql
      if (acceptTitle) setTitle(nextSavedTitle)
      setSavedTitle(nextSavedTitle)
      setMeta(nextMeta); setSavedMeta(nextSavedMeta)
      setDirty(current.sql !== requested.sql || current.title !== nextSavedTitle
        || nextMeta.summary !== nextSavedMeta.summary || nextMeta.tags !== nextSavedMeta.tags)
      setRemote(undefined); setUnavailable(false)
      if (acceptTitle && nextSavedTitle !== current.title) onTitle?.(nextSavedTitle)
      // 用户 2026-11-23：解析不出来也允许保存，但要把「哪条语句、哪一行、哪里不对」说清楚，别让用户猜。
      const issue = saved.parseIssue ? formatSqlParseIssue(saved.parseIssue) : ''
      onStatus({ message: issue ? `${okLabel}《${nextSavedTitle}》v${saved.version}；${issue}，修好后重新保存即可恢复解析` : `${okLabel}《${nextSavedTitle}》v${saved.version}` })
      onBound?.({
        entryId: saved.id || (mode === 'update' ? binding!.entryId : ''),
        version: saved.version ?? versionFallback,
        title: nextSavedTitle,
      })
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : failLabel
      setSaveError(message)
      onStatus({ failed: true, message })
      if (mode === 'update') void checkRemote()
      return false
    } finally { savingRef.current = false; setSaveBusy(false) }
  }
  const saveBound = async (expectedVersion = binding?.version || 0): Promise<boolean> => {
    // 编辑器快捷键与窗口监听可能同时触发，用同步标记保证一次按键只写一次。
    if (!binding || unavailable) return false
    if (sql === lastSavedSql.current && title === savedTitle
      && meta.summary === savedMeta.summary && meta.tags === savedMeta.tags) return false
    return performSave('update', {
      publishAction: 'newVersion',
      targetId: binding.entryId,
      expectedVersion,
    }, expectedVersion + 1, '已保存到', '保存失败')
  }
  const saveRef = useRef(saveBound)
  saveRef.current = saveBound
  const saveAsNew = async (): Promise<boolean> => {
    if (!binding) return false
    return performSave('create', {
      publishAction: 'create',
    }, 1, '已另存为', '另存失败')
  }
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        if (!sql.trim()) { onStatus({ failed: true, message: '没有可保存的 SQL' }); return }
        if (saveBusy || unavailable) return
        // 监听器只在 [active, sql, saveBusy, binding, unavailable] 变化时重挂，
        // 而 saveBound 还捕获了 title/meta/savedTitle/savedMeta——只改标题时这里拿到的是过期闭包，
        // 会静默不保存或把旧标题写回去。键盘路径必须走渲染期刷新的 saveRef。
        if (binding) { void saveRef.current(); return }
        setSaveError('')
        setSaveOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, sql, saveBusy, binding, unavailable])
  const pickTable = (name: string) => {
    setPicked(name)
    setShowStructure(!!name)
  }
  const insertTemplateSql = (text: string) => {
    const chunk = text.trim()
    if (!chunk) return
    setSql(prev => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${chunk}` : chunk))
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
      setMessage(outcome.message)
    } finally {
      if (running.current === controller) running.current = null
      if (seq === runSeq.current) setBusy(false)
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
  const deleteSelected = async () => {
    const snapshot = snapshotRef.current
    const view = viewRef.current
    if (!ownsSnapshot(snapshot)) return
    if (uncertainSave.current) return
    if (!result || !capability?.canDelete || cell == null || cell.row < 0) return
    const gate = await ensureMaintenance(snapshot)
    if (!ownsSnapshot(snapshot) || viewRef.current !== view) return
    if (!gate.ok) { setGridHint(gate.reason); return }
    // rowKey 只用于保存成功后把该行从当前视图移除，不参与写入 SQL 的生成。
    gridSave.prepare([{ kind: 'delete', rowKey: rowKey(result.rows[cell.row], cell.row), values: {}, original: sourceObject(result.rows[cell.row]) }], () => ownsSnapshot(snapshot))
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
    // 提交过程会逐条清空 changed/draftRows，先留副本供成功后原地合并。
    const savedEdits = {
      step: activeStep,
      changed,
      drafts: draftRows,
      deletedKeys: gridSave.saveOps.current.filter(op => op.kind === 'delete').map(op => op.rowKey).filter((key): key is string => !!key),
    }
    const savedCount = Object.values(changed).reduce((sum, patch) => sum + Object.keys(patch).length, 0)
      + draftRows.length + savedEdits.deletedKeys.length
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
        setChanged({}); setDraftRows([]); setEditing(undefined)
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
   * 只清 sql/steps 会留下幽灵脏状态——useWorkspaceUsage 一直报脏，32MB 驱逐永远跳过该页签，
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
  const hasEdits = Object.keys(changed).length > 0 || draftRows.length > 0
  const editLocked = saving || !singleSelect || !writable
  // 「单表 select *」由服务端按 DEFAULT_QUERY_PAGE_SIZE 自动分页：页脚提供翻页，避免只看到第 1 页却毫无提示。
  const pagedResult = result?.paged === true && steps.length === 1 ? result : undefined
  const pageIndex = pagedResult?.page ?? 0
  const turnManualPage = (delta: number) => {
    if (busy || saving || !pagedResult) return
    if (hasEdits) { setGridHint('本页有未保存修改，请先保存或撤销后再翻页。'); return }
    if (delta < 0 ? pageIndex <= 0 : !pagedResult.truncated) return
    const original = replaySnapshot()
    if (!original) return
    const next = steps.map((step, index) => index === activeStep ? { ...step, status: 'pending' as const, error: undefined, result: undefined } : step)
    void runBatch(next, { only: activeStep, target: original.schema, page: pageIndex + delta })
  }
  const foot = resultFoot({ result, pane, busy, steps, activeStep })
  return <div className="db-sql-tab" ref={tabRef}>
    {confirmation}
    {staleResult && !staleNoticeClosed && <NoticeToast tone="warn"
      text={`原目标 ${resultSnapshot?.schema} 的结果仅供查看；网格草稿已冻结，请撤销修改并在当前目标重新查询。`}
      onClose={() => setStaleNoticeClosed(true)} />}
    {unknownWrite && <UnknownGridNotice snapshot={unknownWrite} connection={connection} onOpenTarget={() => onSchemaChange(unknownWrite.schema)} onRefresh={discardEdits} />}
    {binding && <div className="db-knowledge-tab-head">
      <BookMarked size={14} aria-hidden />
      <input
        className="db-knowledge-tab-title"
        aria-label="条目标题"
        value={title}
        disabled={unavailable}
        onChange={event => { setTitle(event.target.value); onTitle?.(event.target.value) }}
      />
      <span className="db-muted">v{binding.version}</span>
      {!unavailable && !!similarHits.length && <button type="button" className="db-text-button" aria-label={`相似 ${similarHits.length}`}
        onClick={() => onSimilar?.(binding.entryId, similarHits)}>相似 {similarHits.length}</button>}
      {dirty && <span className="db-knowledge-dirty" role="status" aria-label="有未保存修改" />}
      <details className="db-knowledge-tab-meta">
        <summary>{meta.summary || meta.tags ? `${meta.summary || '无简介'}${meta.tags ? ` · ${meta.tags}` : ''}` : '简介与标签'}</summary>
        <label>简介<input aria-label="条目简介" value={meta.summary} disabled={unavailable} onChange={event => setMeta(old => ({ ...old, summary: event.target.value }))} /></label>
        <label>标签<input aria-label="条目标签" value={meta.tags} disabled={unavailable} onChange={event => setMeta(old => ({ ...old, tags: event.target.value }))} /></label>
      </details>
    </div>}
    {unavailable && <div className="db-knowledge-banner" role="alert">
      <span>条目已归档、已并入或不存在，页签已转为只读。</span>
      <button type="button" className="db-text-button" onClick={() => void saveAsNew()}>另存为新条目</button>
      {onCloseTab && <button type="button" className="db-text-button" onClick={onCloseTab}>关闭页签</button>}
    </div>}
    {remote && !unavailable && <div className="db-knowledge-banner" role="alert">
      <span>《{remote.title}》已在别处更新到 v{remote.version}。</span>
      <button type="button" className="db-text-button" onClick={() => applyRemote(remote.item)}>重新加载（丢弃我的修改）</button>
      <button type="button" className="db-text-button" onClick={() => void saveBound(remote.version)}>覆盖保存（以我的为准）</button>
      <button type="button" className="db-text-button" onClick={() => void saveAsNew()}>另存为新条目</button>
    </div>}
    {saveError && !saveOpen && <p className="db-error" role="alert">{saveError}</p>}
    <SqlRunWorkspace
      className="db-sql-run-workspace"
      connection={connection}
      schema={schema}
      cache={cache}
      sql={sql}
      // 结果收起时恢复条给出「N 行」提示：打开已有结果不自动展开，但不能让人以为结果丢了。
      resultHint={result && result.columns.length ? `${result.rows.length} 行` : undefined}
      onChange={setSql}
      onSelectionChange={setSelection}
      onCursorChange={offset => { cursorRef.current = offset }}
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
      canSave={!unavailable}
      toolbarEnd={!dirty ? <span className="db-muted db-toolbar-status">{binding ? `已保存到《${binding.title}》` : savedExperience ? '已保存到查询' : undefined}</span> : undefined}
      toolbarExtra={<>
        <IconButton
          className="db-sql-keep-result"
          label={keepResults ? '保留上次结果：已开启' : '保留上次结果：已关闭'}
          aria-pressed={keepResults}
          onClick={() => setKeepResults(value => !value)}
        >{keepResults ? <Pin size={15} /> : <PinOff size={15} />}</IconButton>
        <SqlPickersSlot
          bridge={bridge}
          connection={connection}
          connections={connections}
          onConnectionChange={onConnectionChange}
          schema={schema}
          schemas={schemas}
          cache={cache}
          onSchemaChange={onSchemaChange}
          picked={picked}
          onPickTable={pickTable}
          templateReloadKey={templateReloadKey}
          onInsert={insertTemplateSql}
        />
      </>}
      editorExtra={showStructure && picked ? <TableStructurePane onClose={() => setShowStructure(false)} cache={cache} connection={connection} schema={schema} table={picked} /> : undefined}
      resultFrame={viewingSet ? <ArchivedResultView key={viewingSet.id} set={viewingSet} connection={connection} valueContext={viewingSet.owner === JSON.stringify([connection.id, connection.generation]) ? oracleContext : undefined} catalog={viewingSet.owner === JSON.stringify([connection.id, connection.generation]) ? { connection, cache } : undefined} secondaryHeader={resultSetTabs} pane={pane} onPaneChange={setPane} /> : <QueryResultFrame
        keepFoot={RESULT_FOOT_KEEP}
        footClassName={RESULT_FOOT_CLASS}
        pane={pane}
        onPaneChange={setPane}
        secondaryHeader={resultSetTabs}
        status={foot.status}
        summaryView={<div className="db-result-summary-pane">
          <dl>
            <div><dt>返回行数</dt><dd>{result ? result.rows.length : '—'}</dd></div>
            <div><dt>执行耗时</dt><dd>{result ? `${result.elapsedMs} ms` : '—'}</dd></div>
            <div><dt>影响行数</dt><dd>{result?.affectedRows ?? '—'}</dd></div>
          </dl>
          {/* 只汇总本次执行已有数据，不新增取数能力。 */}
          <p className="db-result-summary-note">统计来自本次执行结果，为工作台增强（非 Navicat 功能）。</p>
        </div>}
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
        exportActions={result?.columns.length ? <ResultExportButtons result={result} /> : null}
        actions={<>
          {pagedResult && <>
            <button type="button" className="db-maintenance-small" aria-label="上一页" title={pagedResult.message} disabled={busy || saving || pageIndex <= 0} onClick={() => turnManualPage(-1)}>上一页</button>
            <span className="db-muted" title={pagedResult.message}>第 {pageIndex + 1} 页 · 每页 {DEFAULT_QUERY_PAGE_SIZE} 行</span>
            <button type="button" className="db-maintenance-small" aria-label="下一页" title={pagedResult.message} disabled={busy || saving || !pagedResult.truncated} onClick={() => turnManualPage(1)}>下一页</button>
          </>}
          {/* 维护入口已删除：默认开启，只在检查中与开启不了时给出真实原因。 */}
          {singleSelect && (capabilityBusy
            ? <span className="db-muted">正在检查维护能力…</span>
            : maintenanceReason ? <span title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span> : null)}
          {/* 为什么绕开公共控件 ResourceActions（workspace/parts/controls/resource-actions.tsx）：
              它按设计把 danger 项强制留在「更多」菜单里（候选过滤 `!danger` 才允许直出），
              而「删除行」必须直出成常驻按钮，否则数据编辑工具条就少一个动作。
              该控件另有对象页 / 知识库 / Redis 三个调用方，改它的候选规则会外溢到那些页面，
              所以在结果页脚直出四个 IconButton —— 这四处不是重复实现，删之前先看这段。 */}
          {/* 新增行 / 删除行排在保存左侧：实现不变式，无设计出处（D55）。设计 main-v2#L1372-1374
              只把维护动作画在「更多」菜单里，从未定义常驻工具条的顺序与图标形态。 */}
          <IconButton data-db-action="row-add" label="新增行" disabled={editLocked || !capability?.canInsert} onClick={() => void addRow()}>
            <Plus size={14} strokeWidth={1.7} aria-hidden="true" />
          </IconButton>
          <IconButton data-db-action="row-delete" label="删除行" disabled={editLocked || !capability?.canDelete || cell == null || cell.row < 0} onClick={() => void deleteSelected()}>
            <Trash2 size={14} strokeWidth={1.7} aria-hidden="true" />
          </IconButton>
          <IconButton data-db-action="row-save" label="保存修改" disabled={editLocked || !hasEdits} onClick={() => void save()}>
            <Check size={14} strokeWidth={1.7} aria-hidden="true" />
          </IconButton>
          {/* 撤销修改不参与 editLocked：staleResult / 上次写入未知时它是唯一退路，禁掉就把人锁死在冻结草稿里，
              只在没有可撤销内容时置灰。 */}
          <IconButton data-db-action="row-discard" label={uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销修改'} disabled={saving || !hasEdits} onClick={discardEdits}>
            <X size={14} strokeWidth={1.7} aria-hidden="true" />
          </IconButton>
          {gridHint && <span className="db-muted db-query-result-hint" role="status" title={gridHint}>{gridHint}</span>}
        </>}
        message={steps.length ? <>
          {/* 操作回执（如「结果已删除」）要盖在回执列表之上，否则多结果删一条后回执会被剩余步骤回执挤掉。 */}
          {message && <pre className="db-cell-detail">{message}</pre>}
          <SqlReceipts localSteps={steps} catalog={!staleResult ? { connection, cache } : undefined} actions={(step, index) => step.status === 'failed' && !busy ? <div className="db-sql-step-actions">
            <button type="button" onClick={() => retryOne(index)}>仅重试此条</button>
            {index < steps.length - 1 && <button type="button" onClick={() => continueFrom(index)}>从此条继续</button>}
          </div> : undefined} />
        </> : <pre className="db-cell-detail">{message}</pre>}
      >
        {(() => {
          const step = steps[activeStep]
          if (!step) return null
          if (result && result.columns.length) {
            return <QueryResultGrid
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
              onEditCommit={(pos, value) => commitCell(pos, value)} onEditCancel={() => setEditing(undefined)}
              onDraftChange={(id, column, value) => { setDraftRows(old => old.map(row => row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row)); setEditing(undefined) }}
              onRowSelect={row => setCell({ row, col: 0 })}
              dialect={connection.dialect}
              catalog={!staleResult ? { connection, cache } : undefined}
              onCopyError={setGridHint}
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
    {confirmWrite && <ConfirmWriteDialog
      busy={saving}
      error={gridHint}
      onCancel={() => { if (!saving) { setConfirmWrite(false); setGridHint('') } }}
      onConfirm={() => void confirmSave()}
    />}
    <SaveExperienceDialog
      open={saveOpen}
      busy={saveBusy || saveNameLoading}
      error={saveError}
      success={saveSuccess}
      defaultName={saveDefaultName}
      nameHint={saveNameHint}
      parseHint={saveParseHint}
      similar={saveSimilar}
      onCancel={() => { setSaveOpen(false); setSaveError(''); setSaveSuccess('') }}
      onCompareMerge={similarId => {
        if (!sql.trim() || saveBusy) return
        setSaveBusy(true)
        setSaveError('')
        setSaveSuccess('')
        // 先另存为新条目，再带着它和相似条目打开对比页；不能走自动合并，否则没有对比对象。
        void bridge.templates!('knowledge-template-publish', {
          sql,
          dialect: connection.dialect,
          connectionId: connection.id,
          schema: schema || undefined,
          title: saveDefaultName || '未命名',
          titleSource: saveDefaultName ? 'auto' : 'user',
          publishAction: 'create',
        }).then(raw => {
          const saved = raw as { id: string; title?: string; version?: number }
          setSaveBusy(false)
          setSaveOpen(false)
          try {
            onSavedExperience()
            onBound?.({ entryId: saved.id, version: saved.version ?? 1, title: saved.title || saveDefaultName || '未命名' })
            onCompareMerge?.(saved.id, similarId)
          } catch { /* 跳转失败不影响已保存 */ }
        }).catch(e => { setSaveBusy(false); setSaveError(e instanceof Error ? e.message : '保存失败') })
      }}
      onOpenSimilar={id => { setSaveOpen(false); onOpenSimilar?.(id) }}
      onConfirm={name => {
        setSaveBusy(true)
        setSaveError('')
        setSaveSuccess('')
        void publishExperienceFromSql(bridge, {
          sql,
          dialect: connection.dialect,
          connectionId: connection.id,
          schema: schema || undefined,
          title: name,
          // 没改解析名仍按 auto 存；手改过才算用户标题，避免以后补解析把用户名字覆盖。
          titleSource: name === saveDefaultName ? 'auto' : 'user',
        }).then(outcome => {
          lastSavedSql.current = sql
          setDirty(false)
          // 保存成功后直接关闭弹框；不再停在弹框里等用户点「关闭」。
          setSaveOpen(false)
          setSaveSuccess('')
          try {
            onSavedExperience()
            onBound?.({ entryId: outcome.id, version: outcome.version, title: outcome.title })
          } catch { /* 绑定失败不影响已保存 */ }
        }).catch(e => setSaveError(e instanceof Error ? e.message : '保存失败')).finally(() => setSaveBusy(false))
      }}
    />
  </div>
}

const MemoSqlWorkspaceTab = memo(SqlWorkspaceTabContents, sameDisplayProps)
export function SqlWorkspaceTab(props: Parameters<typeof SqlWorkspaceTabContents>[0]) {
  return <MemoSqlWorkspaceTab {...useLiveCallbacks(props)} />
}
