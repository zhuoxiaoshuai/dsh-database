import React, { useEffect, useRef, useState } from 'react'
import { Play, Save, Square } from 'lucide-react'
import type { Connection, KnowledgeTabBinding, WorkspaceBridge } from '../../../shared/workbench.ts'
import type { KnowledgeItem } from '../../../shared/knowledge.ts'
import type { ConnectionWorkspaceBridge } from '../connection-workspace-bridge.ts'
import { ExecutionWorkbench } from './execution-workbench.tsx'
import { QueryResultFrame } from '../parts/layout/query-result-frame.tsx'
import { ResourceActions } from '../parts/controls/resource-actions.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { AiQueryFrame } from '../../ai-executions.tsx'
import { AiControlBar } from './ai-control-bar.tsx'
import { useExecutionDocument } from './use-execution-document.ts'
import { useDocumentResultBus } from '../../ai-query-bus.ts'
import { CommandQueriesPage } from '../knowledge/command-queries-page.tsx'
import { useCommandQuerySave } from '../knowledge/command-query-save.tsx'
import { bumpKnowledge, useKnowledgeRevision } from '../knowledge/knowledge-revision.ts'
import { useTabMemory, useTabUsage } from '../tab-host.tsx'
import { TabBackButton } from '../tab-back.tsx'
import type { NavigationItem, WorkspaceNavigation } from './workspace-navigation.ts'
import { newQueryTabId } from './object-list.ts'
import { nextQueryTabName, nextConnectionTabSequence } from '../../../shared/workbench-tabs.ts'
import { useWorkbenchConfirm, type ConfirmOptions } from '../parts/overlay/confirm.tsx'

export type CommandEditorProps = { value: string; disabled?: boolean; onChange(value: string): void; onRun(value: string): void; editorContext?: unknown }
export type CommandResultProps = { result?: any; command?: string; onUse?(text: string): void }
export type CommandRunContext = { source?: string }
export type CommandQueryOpen = (connectionId: string, text?: string, binding?: KnowledgeTabBinding) => void
export type CommandToolbarContext = {
  bridge: WorkspaceBridge
  connection: Connection
  text: string
  setText(text: string): void
  run(text: string, context?: CommandRunContext): void
  busy: boolean
  live: boolean
  active: boolean
}
export type CommandStep = {
  index: number
  text: string
  status: string
  result?: unknown
  error?: string
  executionId?: string
  [key: string]: unknown
}
export type CommandBatchConfig = {
  plan(text: string): CommandStep[]
  run(input: {
    steps: CommandStep[]
    signal: AbortSignal
    execute(command: string, signal: AbortSignal, context?: CommandRunContext): Promise<unknown>
    onChange(steps: CommandStep[]): void
  }): Promise<CommandStep[]>
  stepLabel(step: CommandStep): string
}

export type CommandSourceConfig = {
  sourceName: string
  Editor: React.ComponentType<CommandEditorProps>
  Result: React.ComponentType<CommandResultProps>
  runText(text: string, signal?: AbortSignal, context?: CommandRunContext): Promise<unknown>
  /** 手动命令台执行前的二次确认（只有需要提示的数据源实现）；返回 undefined 表示直接执行。 */
  confirmRun?(text: string): ConfirmOptions | undefined
  confirmDocumentRun?(text: string): boolean | Promise<boolean>
  hint?(text: string): string | undefined
  queryTabLabel?: string
  initialQuery?: string
  queryFooter?(setText: (value: string) => void): React.ReactNode
  editorContext?: unknown
  executionContext?: Record<string, string>
  executionContextKey?: string
  executionContextLabel?: string
  extra?: React.ReactNode
  /** 标准命令页工具栏扩展（如 Kafka「快速创建指令」），与执行/保存并排。 */
  toolbarActions?: React.ComponentType<CommandToolbarContext>
  /** 批量命令执行适配（Kafka 多命令）；不传时保持单条执行。 */
  batch?: CommandBatchConfig
  /** 标准结果头右侧附加动作（如 Kafka 导出服务器命令）。 */
  resultHeaderActions?(context: { text: string; busy: boolean; live: boolean }): React.ReactNode
}

/** 命令台查询页签：正文在 tab runtime（草稿不落结构 store），结果按页签隔离并可由 executionId 恢复。 */
export function CommandQueryTab({ tab, connection, host, config, navigation, openCommandQuery, active }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  config: CommandSourceConfig
  navigation: WorkspaceNavigation
  openCommandQuery: CommandQueryOpen
  active: boolean
}) {
  const runtime = navigation.runtimeFor(tab.id)
  const initial = runtime.draft ?? config.initialQuery ?? ''
  return <DefaultManualQuery key={tab.id} tabId={tab.id} navigation={navigation} active={active}
    binding={tab.binding} contentEpoch={tab.contentEpoch}
    bridge={host} connection={connection} value={initial}
    onChange={text => navigation.writeDraft(tab.id, text)}
    onUse={text => openCommandQuery(connection.id, text)}
    Result={config.Result} Editor={config.Editor} runText={config.runText} confirmRun={config.confirmRun} hint={config.hint} queryFooter={config.queryFooter} extra={config.extra}
    toolbarActions={config.toolbarActions} batch={config.batch} resultHeaderActions={config.resultHeaderActions}
    editorContext={config.editorContext} executionContextKey={config.executionContextKey || ''} />
}

function DefaultManualQuery({ bridge, connection, value: initialValue, onChange, onUse, Result, Editor, runText, confirmRun, hint, queryFooter, editorContext, executionContextKey, extra, tabId, navigation, active, binding, contentEpoch, toolbarActions, batch, resultHeaderActions }: {
  bridge: ConnectionWorkspaceBridge
  connection: Connection
  value: string
  onChange(text: string): void
  onUse(text: string): void
  Result: React.ComponentType<CommandResultProps>
  Editor: React.ComponentType<CommandEditorProps>
  runText(text: string, signal?: AbortSignal, context?: CommandRunContext): Promise<unknown>
  confirmRun?(text: string): ConfirmOptions | undefined
  hint?(text: string): string | undefined
  queryFooter?(setText: (value: string) => void): React.ReactNode
  editorContext?: unknown
  executionContextKey: string
  extra?: React.ReactNode
  tabId: string
  navigation: WorkspaceNavigation
  active: boolean
  binding?: KnowledgeTabBinding
  contentEpoch?: number
  toolbarActions?: React.ComponentType<CommandToolbarContext>
  batch?: CommandBatchConfig
  resultHeaderActions?: CommandSourceConfig['resultHeaderActions']
}) {
  const [queryText, setQueryTextState] = useState(initialValue)
  const queryTextRef = useRef(queryText)
  queryTextRef.current = queryText
  const setQueryText = (text: string) => { queryTextRef.current = text; setQueryTextState(text); onChange(text) }
  const { confirm, confirmation } = useWorkbenchConfirm()
  const memory = useTabMemory<{ executionId?: string; generation?: string; command?: string }>('command')
  const batchMemory = useTabMemory<{ steps?: CommandStep[]; active?: number; generation?: string }>('command-batch')
  const [resultGeneration, setResultGeneration] = useState<string | undefined>(batch ? batchMemory.value?.generation : memory.value?.generation)
  const [resultCommand, setResultCommand] = useState<string | undefined>(memory.value?.command)
  const [queryResult, setQueryResult] = useState<unknown>()
  const [steps, setSteps] = useState<CommandStep[]>(() => batch ? (batchMemory.value?.steps || []) : [])
  const [activeStep, setActiveStep] = useState(batchMemory.value?.active || 0)
  const [queryError, setQueryError] = useState('')
  const [busy, setBusy] = useState(false)
  const [remoteNotice, setRemoteNotice] = useState<{ title: string; version: number; item: KnowledgeItem }>()
  const [unavailable, setUnavailable] = useState(false)
  const revision = useKnowledgeRevision(connection.id)
  const [resultOpen, setResultOpen] = useState(true)
  const epochRef = useRef(contentEpoch || 0)
  const pending = useRef<{ controller: AbortController; sequence: number } | null>(null)
  const sequence = useRef(0)
  const requestIdentity = `${connection.id}\0${connection.generation || ''}\0${executionContextKey}`
  const requestIdentityRef = useRef(requestIdentity)
  requestIdentityRef.current = requestIdentity
  const runTextRef = useRef(runText)
  runTextRef.current = runText
  const hasBinding = !!binding?.entryId
  const savedTextRef = useRef(initialValue.trim())
  const dirty = queryText.trim() !== savedTextRef.current
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const remoteSeq = useRef(0)
  // 卸载或改绑后，旧读取不能再更新页签的版本和标题。
  useEffect(() => () => { remoteSeq.current++ }, [binding?.entryId, binding?.version])
  const save = useCommandQuerySave(bridge, connection, item => acceptSaved(item))
  useTabUsage(batch && steps.length ? steps : queryResult, busy || save.busy || save.boundBusy)
  const saveBoundRef = useRef<() => Promise<boolean>>(async () => false)

  function bindTabToItem(item: KnowledgeItem): void {
    savedTextRef.current = (item.text || '').trim()
    const stillDirty = queryTextRef.current.trim() !== savedTextRef.current
    navigation.patchTab(tabId, current => ({
      ...current,
      name: item.title || current.name,
      binding: { entryId: item.id, version: item.version, title: item.title },
      bindingConnectionId: connection.id,
      savedExperience: true,
      dirty: stillDirty,
    }))
  }

  function acceptSaved(item: KnowledgeItem): void {
    bindTabToItem(item)
    setRemoteNotice(undefined)
    setUnavailable(false)
    setQueryError('')
    save.clearBoundError()
    bumpKnowledge(connection.id)
  }

  function applyRemote(item: KnowledgeItem): void {
    const text = item.text || ''
    savedTextRef.current = text.trim()
    queryTextRef.current = text
    setQueryTextState(text)
    onChange(text)
    setRemoteNotice(undefined)
    setUnavailable(false)
    save.clearBoundError()
    navigation.patchTab(tabId, current => ({
      ...current,
      name: item.title || current.name,
      binding: { entryId: item.id, version: item.version, title: item.title },
      bindingConnectionId: connection.id,
      savedExperience: true,
      dirty: false,
      contentEpoch: (current.contentEpoch || 0) + 1,
    }))
  }

  async function checkRemote(): Promise<void> {
    if (!binding || !bridge.templates) return
    const seq = ++remoteSeq.current
    const owner = requestIdentityRef.current
    try {
      const raw = await bridge.templates('knowledge-get', { id: binding.entryId, connectionId: connection.id })
      if (seq !== remoteSeq.current || requestIdentityRef.current !== owner) return
      const item = raw as KnowledgeItem
      if (!item || !item.id) throw new Error('条目不存在。')
      if (item.version !== binding.version) {
        const textSame = (item.text || '').trim() === savedTextRef.current.trim()
        if (textSame) {
          // 仅改名（或同正文元数据更新）：换绑定并刷新页签名，不打断未保存的本地编辑。
          bindTabToItem(item)
          setRemoteNotice(undefined)
          setUnavailable(false)
          save.clearBoundError()
        } else if (dirtyRef.current) setRemoteNotice({ title: item.title, version: item.version, item })
        else applyRemote(item)
      } else {
        if (item.title && item.title !== binding.title) bindTabToItem(item)
        setRemoteNotice(undefined)
        setUnavailable(false)
      }
    } catch (caught) {
      if (seq !== remoteSeq.current || requestIdentityRef.current !== owner) return
      const message = caught instanceof Error ? caught.message : ''
      if (/不存在|已归档|不属于此连接|不属于当前连接/.test(message)) setUnavailable(true)
    }
  }

  async function saveBound(): Promise<boolean> {
    if (!binding || save.boundBusy || unavailable) return false
    const snapshot = queryTextRef.current
    if (!snapshot.trim() || snapshot.trim() === savedTextRef.current) return false
    const owner = requestIdentityRef.current
    try {
      const item = await save.updateBound({ text: snapshot, entryId: binding.entryId, version: binding.version, title: binding.title })
      if (requestIdentityRef.current !== owner) return false
      bindTabToItem(item)
      setRemoteNotice(undefined)
      setUnavailable(false)
      bumpKnowledge(connection.id)
      return queryTextRef.current === snapshot
    } catch {
      if (requestIdentityRef.current === owner) void checkRemote()
      return false
    }
  }
  saveBoundRef.current = saveBound

  useEffect(() => {
    navigation.patchTab(tabId, current => current.dirty === dirty ? current : { ...current, dirty })
  }, [dirty, navigation, tabId, binding?.entryId, binding?.version, queryText])

  useEffect(() => {
    const epoch = contentEpoch || 0
    if (epoch === epochRef.current) return
    epochRef.current = epoch
    setQueryTextState(initialValue)
    queryTextRef.current = initialValue
    savedTextRef.current = initialValue.trim()
    setRemoteNotice(undefined)
    setUnavailable(false)
    setQueryResult(undefined)
    setQueryError('')
    save.clearBoundError()
    setSteps([])
    setActiveStep(0)
  }, [contentEpoch])

  useEffect(() => {
    if (!active || !binding) return
    void checkRemote()
  }, [active, binding?.entryId, binding?.version, revision])

  useEffect(() => {
    if (!binding) return
    const handler = () => saveBoundRef.current()
    navigation.registerSaveHandle(tabId, handler)
    return () => navigation.registerSaveHandle(tabId, undefined)
  }, [binding?.entryId, tabId, navigation])

  const run = async (text: string, context?: CommandRunContext) => {
    if (!connection.live || pending.current) return
    if (batch) {
      let planned: CommandStep[]
      try { planned = batch.plan(text) } catch (caught) {
        setQueryError(caught instanceof Error ? caught.message : '命令无效。')
        setQueryResult(undefined); setSteps([]); setResultOpen(true)
        return
      }
      if (!connection.live || pending.current) return
      const controller = new AbortController()
      const current = ++sequence.current
      const owner = requestIdentity
      pending.current = { controller, sequence: current }
      setBusy(true); setQueryError(''); setResultOpen(true); setQueryResult(undefined); setSteps(planned); setActiveStep(0)
      setResultGeneration(connection.generation)
      try {
        const finalSteps = await batch.run({
          steps: planned, signal: controller.signal,
          execute: (command, signal) => runTextRef.current(command, signal, context),
          onChange: next => {
            if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) setSteps(next)
          },
        })
        if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) {
          setSteps(finalSteps)
          setResultGeneration(connection.generation)
        }
      } catch (caught) {
        if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) {
          setQueryError(caught instanceof Error ? caught.message : '执行失败。')
        }
      } finally {
        if (current === sequence.current && requestIdentityRef.current === owner) { pending.current = null; setBusy(false) }
      }
      return
    }
    if (busy) return
    const prompt = confirmRun?.(text)
    if (prompt && !await confirm(prompt)) return
    // 确认弹窗期间连接可能断开或已有另一次执行启动。
    if (!connection.live || pending.current) return
    const controller = new AbortController()
    const current = ++sequence.current
    const owner = requestIdentity
    pending.current = { controller, sequence: current }
    setBusy(true); setQueryError(''); setResultOpen(true)
    try {
      const reply = await runTextRef.current(text, controller.signal, context)
      if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) { setQueryResult(reply); setResultGeneration(connection.generation); setResultCommand(text) }
    } catch (caught) {
      if (current === sequence.current && requestIdentityRef.current === owner) {
        setQueryError(controller.signal.aborted ? '已停止本次请求；服务端操作可能仍在结束中。' : caught instanceof Error ? caught.message : '执行失败。')
        setQueryResult(undefined)
      }
    } finally {
      if (current === sequence.current && requestIdentityRef.current === owner) { pending.current = null; setBusy(false) }
    }
  }
  const stop = () => {
    if (!pending.current) return
    pending.current.controller.abort()
    pending.current = null
    ++sequence.current
    setBusy(false)
    if (batch && steps.length) {
      setSteps(previous => previous.map(step => step.status === 'pending'
        ? { ...step, status: 'skipped', error: '已停止，未派发。' }
        : step.status === 'running' ? { ...step, status: 'cancelled', error: '已停止本次请求；服务端操作可能仍在结束中。' } : step))
    } else {
      setQueryError('已停止本次请求；服务端操作可能仍在结束中。')
    }
  }
  useEffect(() => {
    return () => { pending.current?.controller.abort(); pending.current = null; ++sequence.current; setBusy(false) }
  }, [connection.id, connection.generation, executionContextKey])
  useEffect(() => {
    if (batch || !queryResult) return
    memory.save({ generation: resultGeneration, executionId: (queryResult as { executionId?: string }).executionId, command: resultCommand })
  }, [queryResult, resultGeneration, resultCommand, batch])
  useEffect(() => {
    if (batch) return
    const saved = memory.value
    if (!saved) return
    let alive = true
    setQueryError('结果已释放；请手动执行。')
    if (saved.command) setResultCommand(saved.command)
    if (saved.executionId && bridge.executions) void bridge.executions('execution-get', { executionId: saved.executionId }).then((record: unknown) => {
      const value = record as { resultEnvelope?: { payload?: unknown } }
      if (alive && value.resultEnvelope?.payload) { setQueryResult(value.resultEnvelope.payload); setQueryError('') }
    }).catch(() => {})
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (!batch || !steps.length) return
    batchMemory.save({
      steps: steps.map(step => ({
        ...step, result: undefined,
        error: step.error || (step.result ? '结果已释放，请手动执行。' : undefined),
      })),
      active: activeStep, generation: resultGeneration,
    })
  }, [steps, activeStep, resultGeneration, batch])
  useEffect(() => {
    if (!batch) return
    const saved = batchMemory.value
    if (!saved?.steps?.length || !bridge.executions) return
    let alive = true
    void Promise.all(saved.steps.map(step => step.executionId ? bridge.executions!('execution-get', { executionId: step.executionId }).catch(() => undefined) : undefined)).then(records => {
      if (!alive) return
      setSteps(previous => previous.length ? previous.map((step, index) => {
        if (step.result) return step
        const record = records[index] as { resultEnvelope?: { payload?: unknown } } | undefined
        return record?.resultEnvelope?.payload ? { ...step, result: record.resultEnvelope.payload, error: undefined } : step
      }) : previous)
    })
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (batch) return
    setSteps([]); setActiveStep(0)
    setQueryResult(undefined); setQueryError(''); setResultCommand(undefined); setBusy(false)
  }, [executionContextKey, batch])
  const hintText = hint?.(queryText)
  const ToolbarActions = toolbarActions
  const batchActive = !!batch && steps.length > 0
  const selectedStep = batchActive ? (steps[activeStep] || steps[0]) : undefined
  const succeededSteps = batchActive ? steps.filter(step => step.status === 'succeeded').length : 0
  const batchStatus = batchActive ? (busy ? '正在执行…' : steps.every(step => step.status === 'succeeded') ? '执行成功' : `${succeededSteps}/${steps.length} 成功`) : undefined
  const batchTabs = batch && batchActive && steps.length > 1 ? steps.map(step => ({ key: String(step.index), label: batch.stepLabel(step) })) : undefined
  const canUseResult = resultGeneration === connection.generation
  const headerActions = resultHeaderActions?.({ text: queryText, busy, live: connection.live === true })
  const resultBody = queryError ? <ResourceError message={queryError} />
    : batchActive ? (
      <div className="db-kafka-batch-result">
        {resultGeneration && !canUseResult && <p className="db-warning-note">这是原连接的结果快照，仅供查看。</p>}
        {selectedStep ? (selectedStep.result
          ? <><Result result={selectedStep.result} command={selectedStep.text} onUse={canUseResult ? onUse : undefined}/>{selectedStep.error && <ResourceError message={selectedStep.error}/>}</>
          : selectedStep.error ? <ResourceError message={selectedStep.error}/>
          : <p className="db-muted db-query-result-empty">{selectedStep.status === 'running' ? '正在执行…' : selectedStep.status === 'pending' ? '等待执行…' : '没有结果。'}</p>)
          : undefined}
      </div>
    )
    : queryResult ? <Result result={queryResult} command={resultCommand} onUse={canUseResult ? onUse : undefined} /> : undefined
  const saveDisabled = busy || save.busy || save.boundBusy || !queryText.trim() || (hasBinding && (!dirty || unavailable))
  return <>
    {confirmation}
    <ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={batchActive ? `batch-${activeStep}-${steps.map(step => step.status).join('')}` : queryResult ? String(sequence.current) : queryError || undefined} resultOpen={resultOpen} onResultOpenChange={setResultOpen}
      toolbar={<div className="db-catalog-tools db-sql-toolbar"><TabBackButton /><ResourceActions items={[
        { id: 'run', label: '执行', icon: <Play size={14} />, priority: 'primary', disabled: busy || !connection.live, onClick: () => void run(queryText) },
        { id: 'save', label: '保存', icon: <Save size={14} />, disabled: saveDisabled, onClick: () => { if (hasBinding) void saveBoundRef.current(); else save.open(queryText) } },
        { id: 'stop', label: '停止', icon: <Square size={14} />, visible: busy, onClick: stop },
      ]} />{ToolbarActions ? <ToolbarActions bridge={bridge} connection={connection} text={queryText} setText={setQueryText} run={(text, context) => void run(text, context)} busy={busy} live={connection.live === true} active={active} /> : null}</div>}
      editor={<div className="db-command-row"><Editor value={queryText} onChange={setQueryText} onRun={text => void run(text)} editorContext={editorContext} /></div>}
      result={<QueryResultFrame status={batchStatus} pane="result" onPaneChange={batchTabs ? () => {} : undefined} hideMessageTab resultTabs={batchTabs} activeResultTab={String(activeStep)} onResultTabChange={key => setActiveStep(Number(key) || 0)}
        exportActions={headerActions}
        secondaryHeader={save.boundError || remoteNotice || unavailable ? <>
          {save.boundError && <ResourceError message={save.boundError} />}
          {remoteNotice && <div className="db-info-note db-command-remote" role="status">条目已在别处更新到 v{remoteNotice.version}。{dirty ? '当前有未保存修改，刷新会覆盖。' : ''}<button type="button" className="db-text-button" onClick={() => applyRemote(remoteNotice.item)}>刷新</button></div>}
          {unavailable && <p className="db-warning-note">条目已归档或不存在，当前内容仅保留为草稿。</p>}
        </> : undefined}>{resultBody}</QueryResultFrame>} />
    {hintText && <p className="db-command-hint">{hintText}</p>}
    {queryFooter?.(setQueryText)}
    {save.dialog}
    {extra}
  </>
}

/** 命令源对象列表（全工作台唯一对象页签内，内容跟随浏览连接）；对象/查询分类放在 tab runtime。 */
export function CommandObjectListTab({ connection, host, config, active, overview, openCommandQuery, showQueries = true, hideScopeHead = false, onOpenConnection }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  config: CommandSourceConfig
  active: boolean
  overview(active: boolean, onUse: (text: string) => void): React.ReactNode
  openCommandQuery: CommandQueryOpen
  /** 为 false 时不渲染「对象 / 查询」分类行，直接显示对象总览（如 Redis）。 */
  showQueries?: boolean
  /** 无执行目标行时也隐藏顶部分类/返回占位行（如 Kafka，查询入口在左侧树）。 */
  hideScopeHead?: boolean
  /** 连接行可点击跳转时提供（复用宿主浏览上下文切换）。 */
  onOpenConnection?: () => void
}) {
  const memory = useTabMemory<'objects' | 'queries'>('command-scope')
  const [scope, setScope] = useState<'objects' | 'queries'>(showQueries ? (memory.value || 'objects') : 'objects')
  const changeScope = (next: 'objects' | 'queries') => { memory.save(next); setScope(next) }
  const queriesActive = showQueries && scope === 'queries'
  const scopeTabs = showQueries ? <div className="db-object-scope-tabs" role="tablist" aria-label="对象分类">
    <button type="button" role="tab" aria-selected={scope === 'objects'} className={scope === 'objects' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => changeScope('objects')}>对象</button>
    <button type="button" role="tab" aria-selected={scope === 'queries'} className={scope === 'queries' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => changeScope('queries')}>查询</button>
  </div> : null
  return <div className="db-source-overview">
    {config.executionContextLabel ? <div className="db-context-line-row">
      <TabBackButton />
      {onOpenConnection
        ? <button type="button" className="db-context-line db-context-line-button" aria-label="当前执行目标，点击定位到连接" title="定位到连接" onClick={onOpenConnection}>{config.executionContextLabel}</button>
        : <p className="db-context-line" aria-label="当前执行目标">{config.executionContextLabel}</p>}
    </div> : hideScopeHead ? null : <div className="db-object-scope-head">
      <TabBackButton />
      {scopeTabs}
    </div>}
    <div className="db-object-scope">
      {config.executionContextLabel && scopeTabs}
      <div className="db-object-scope-body">
        {queriesActive
          ? <CommandQueriesPage bridge={host} connection={connection} active={active && queriesActive} sourceName={config.sourceName} onOpen={(text: string, item?: KnowledgeItem) => openCommandQuery(connection.id, item?.text ?? text, item ? { entryId: item.id, version: item.version, title: item.title } : undefined)} onNew={() => openCommandQuery(connection.id)} />
          : overview(active && !queriesActive, text => openCommandQuery(connection.id, text))}
      </div>
    </div>
    </div>
}

/** 命令源 AI 页签：每个连接唯一 AI 页签，内部 useExecutionDocument 即连接 id+generation 唯一一份。 */
export function CommandAiTab({ connection, host, config, createCommandQuery }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  config: CommandSourceConfig
  createCommandQuery(connectionId: string, text?: string): void
}) {
  const requestIdentity = `${connection.id}\0${connection.generation || ''}\0${config.executionContextKey || ''}`
  const requestIdentityRef = useRef(requestIdentity)
  requestIdentityRef.current = requestIdentity
  const [aiResultOpen, setAiResultOpen] = useState(true)
  const document = useExecutionDocument(host, connection, config.executionContext || {}, config.executionContextKey || '')
  const results = useDocumentResultBus({ bridge: host, connection, document: document.document, unsaved: document.unsaved })
  const currentDocument = useRef(document); currentDocument.current = document
  const runDocument = async () => {
    const text = document.text, owner = requestIdentity
    if (config.confirmDocumentRun && !await config.confirmDocumentRun(text)) return
    if (requestIdentityRef.current !== owner || currentDocument.current.text !== text) return
    setAiResultOpen(true)
    void currentDocument.current.run().then(results.accept)
  }
  useEffect(() => { if (document.error) setAiResultOpen(true) }, [document.error])
  const editor = (value: string, onChange: (text: string) => void, onRun: (text: string) => void, disabled = false) => <div className="db-command-row"><config.Editor disabled={disabled} value={value} onChange={onChange} onRun={onRun} editorContext={config.editorContext} /></div>
  const result = (value: unknown, readOnly = false) => <config.Result result={value} onUse={readOnly ? undefined : text => createCommandQuery(connection.id, text)} />
  return <AiQueryFrame bridge={host} connection={connection} subject="ai">
    <div className="db-catalog-tools db-sql-toolbar"><AiControlBar saveState={document.saveState} pending={document.controlling} controller={document.confirmedController} connectionName={connection.name} target={config.sourceName}
      onTakeover={() => void document.takeOver().catch(() => {})} onReturnAi={() => void document.returnToAi().catch(() => {})} />{document.saveFailed && <button type="button" onClick={document.retrySave}>重试保存</button>}</div>
    <ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={results.current?.executionId} resultOpen={aiResultOpen} onResultOpenChange={setAiResultOpen}
      toolbar={<div className="db-catalog-tools db-sql-toolbar"><ResourceActions items={[{ id: 'run', label: '执行当前内容', icon: <Play size={14} />, priority: 'primary', disabled: document.busy || !connection.live, onClick: runDocument }]} /></div>}
      editor={editor(document.text, document.edit, runDocument)}
      result={<QueryResultFrame secondaryHeader={<>{document.error && <ResourceError message={document.error} />}{results.stale && results.current && <details className="db-result-snapshot"><summary>上次执行结果 · {Object.values(results.current.identity.context).join(' · ') || config.sourceName}</summary><pre>{results.current.identity.executedSql}</pre></details>}</>}>{results.current ? result(results.current.result, results.stale) : undefined}</QueryResultFrame>} />
    {config.extra}
  </AiQueryFrame>
}

/** 命令页签构造：新查询永远新建页签，不覆盖旧页签；文本写入 tab runtime。 */
export function createCommandQueryTab(navigation: WorkspaceNavigation, connection: Connection, text = '', connectionNameOf?: (connectionId: string) => string | undefined): NavigationItem {
  return openQueryTab(navigation, connection, { kind: 'query', schema: '', text, connectionNameOf })
}

export function openQueryTab(navigation: WorkspaceNavigation, connection: Connection, options: {
  kind: 'sql' | 'query'
  schema: string
  text: string
  title?: string
  binding?: NavigationItem['binding']
  fromTabId?: string
  connectionNameOf?: (connectionId: string) => string | undefined
}): NavigationItem {
  const { kind, schema, text, binding, fromTabId, connectionNameOf } = options
  const previous = navigation.currentTabs()
  const names = previous.map(item => item.name || '')
  const { name } = nextQueryTabName(connection.name, 1, names)
  const id = newQueryTabId()
  const resolveConnectionName = connectionNameOf ?? (connectionId => connectionId === connection.id ? connection.name : undefined)
  const sequence = nextConnectionTabSequence(previous, { connectionId: connection.id, connectionName: connection.name }, resolveConnectionName)
  const tab: NavigationItem = {
    id, kind, name: options.title || name, sequence,
    ownerConnectionId: connection.id,
    target: { connectionId: connection.id, schema },
    ...(binding ? { binding, bindingConnectionId: connection.id, savedExperience: true, dirty: false } : {}),
  }
  navigation.writeDraft(id, text)
  navigation.open(tab, { fromTabId })
  return tab
}

export { newQueryTabId }