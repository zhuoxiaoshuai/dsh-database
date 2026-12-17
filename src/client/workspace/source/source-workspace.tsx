import React, { useEffect, useRef, useState } from 'react'
import { Play, Save, Square } from 'lucide-react'
import type { Connection } from '../../../shared/workbench.ts'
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
import { useTabMemory, useTabUsage } from '../tab-host.tsx'
import type { NavigationItem, WorkspaceNavigation } from './workspace-navigation.ts'
import { newQueryTabId } from './object-list.ts'
import { nextQueryTabName, nextConnectionTabSequence } from '../../../shared/workbench-tabs.ts'
import { useWorkbenchConfirm, type ConfirmOptions } from '../parts/overlay/confirm.tsx'

export type CommandEditorProps = { value: string; disabled?: boolean; onChange(value: string): void; onRun(value: string): void; editorContext?: unknown }
export type CommandResultProps = { result?: any; onUse?(text: string): void }

export type CommandSourceConfig = {
  sourceName: string
  Editor: React.ComponentType<CommandEditorProps>
  Result: React.ComponentType<CommandResultProps>
  runText(text: string, signal?: AbortSignal): Promise<unknown>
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
}

/** 命令台查询页签：正文在 tab runtime（草稿不落结构 store），结果按页签隔离并可由 executionId 恢复。 */
export function CommandQueryTab({ tab, connection, host, config, navigation, openCommandQuery }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  config: CommandSourceConfig
  navigation: WorkspaceNavigation
  openCommandQuery(connectionId: string, text?: string): void
  active: boolean
}) {
  const runtime = navigation.runtimeFor(tab.id)
  const initial = runtime.draft ?? config.initialQuery ?? ''
  return <DefaultManualQuery key={tab.id} bridge={host} connection={connection} value={initial}
    onChange={text => navigation.writeDraft(tab.id, text)}
    onUse={text => openCommandQuery(connection.id, text)}
    Result={config.Result} Editor={config.Editor} runText={config.runText} confirmRun={config.confirmRun} hint={config.hint} queryFooter={config.queryFooter} extra={config.extra}
    editorContext={config.editorContext} executionContextKey={config.executionContextKey || ''} />
}

function DefaultManualQuery({ bridge, connection, value: initialValue, onChange, onUse, Result, Editor, runText, confirmRun, hint, queryFooter, editorContext, executionContextKey, extra }: {
  bridge: ConnectionWorkspaceBridge
  connection: Connection
  value: string
  onChange(text: string): void
  onUse(text: string): void
  Result: React.ComponentType<CommandResultProps>
  Editor: React.ComponentType<CommandEditorProps>
  runText(text: string, signal?: AbortSignal): Promise<unknown>
  confirmRun?(text: string): ConfirmOptions | undefined
  hint?(text: string): string | undefined
  queryFooter?(setText: (value: string) => void): React.ReactNode
  editorContext?: unknown
  executionContextKey: string
  extra?: React.ReactNode
}) {
  const [queryText, setQueryTextState] = useState(initialValue)
  const setQueryText = (text: string) => { setQueryTextState(text); onChange(text) }
  const { confirm, confirmation } = useWorkbenchConfirm()
  const memory = useTabMemory<{ executionId?: string; generation?: string }>('command')
  const [resultGeneration, setResultGeneration] = useState<string | undefined>(memory.value?.generation)
  const [queryResult, setQueryResult] = useState<unknown>()
  const [queryError, setQueryError] = useState('')
  const [busy, setBusy] = useState(false)
  useTabUsage(queryResult, busy)
  const pending = useRef<{ controller: AbortController; sequence: number } | null>(null)
  const sequence = useRef(0)
  const requestIdentity = `${connection.id}\0${connection.generation || ''}\0${executionContextKey}`
  const requestIdentityRef = useRef(requestIdentity)
  requestIdentityRef.current = requestIdentity
  const runTextRef = useRef(runText)
  runTextRef.current = runText
  const [resultOpen, setResultOpen] = useState(true)
  const run = async (text: string) => {
    if (!connection.live || busy) return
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
      const reply = await runTextRef.current(text, controller.signal)
      if (current === sequence.current && requestIdentityRef.current === owner && !controller.signal.aborted) { setQueryResult(reply); setResultGeneration(connection.generation) }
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
    setQueryError('已停止本次请求；服务端操作可能仍在结束中。')
  }
  useEffect(() => {
    return () => { pending.current?.controller.abort(); pending.current = null; ++sequence.current; setBusy(false) }
  }, [connection.id, connection.generation, executionContextKey])
  useEffect(() => { if (queryResult) memory.save({ generation: resultGeneration, executionId: (queryResult as { executionId?: string }).executionId }) }, [queryResult, resultGeneration])
  useEffect(() => {
    const saved = memory.value
    if (!saved) return
    let alive = true
    setQueryError('结果已释放；请手动执行。')
    if (saved.executionId && bridge.executions) void bridge.executions('execution-get', { executionId: saved.executionId }).then((record: unknown) => {
      const value = record as { resultEnvelope?: { payload?: unknown } }
      if (alive && value.resultEnvelope?.payload) { setQueryResult(value.resultEnvelope.payload); setQueryError('') }
    }).catch(() => {})
    return () => { alive = false }
  }, [])
  useEffect(() => { setQueryResult(undefined); setQueryError(''); setBusy(false) }, [executionContextKey])
  const hintText = hint?.(queryText)
  const save = useCommandQuerySave(bridge, connection)
  return <>
    {confirmation}
    <ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={queryResult ? String(sequence.current) : queryError || undefined} resultOpen={resultOpen} onResultOpenChange={setResultOpen}
      toolbar={<div className="db-catalog-tools db-sql-toolbar"><ResourceActions items={[
        { id: 'run', label: '执行', icon: <Play size={14} />, priority: 'primary', disabled: busy || !connection.live, onClick: () => void run(queryText) },
        { id: 'save', label: '保存', icon: <Save size={14} />, disabled: busy || !queryText.trim(), onClick: () => save.open(queryText) },
        { id: 'stop', label: '停止', icon: <Square size={14} />, visible: busy, onClick: stop },
      ]} /></div>}
      editor={<div className="db-command-row"><Editor value={queryText} onChange={setQueryText} onRun={text => void run(text)} editorContext={editorContext} /></div>}
      result={<QueryResultFrame>{queryError ? <ResourceError message={queryError} /> : queryResult ? <Result result={queryResult} onUse={resultGeneration === connection.generation ? onUse : undefined} /> : undefined}</QueryResultFrame>} />
    {hintText && <p className="db-command-hint">{hintText}</p>}
    {queryFooter?.(setQueryText)}
    {save.dialog}
    {extra}
  </>
}

/** 命令源对象列表（全工作台唯一对象页签内，内容跟随浏览连接）；对象/查询分类放在 tab runtime。 */
export function CommandObjectListTab({ connection, host, config, active, overview, openCommandQuery }: {
  connection: Connection
  host: ConnectionWorkspaceBridge
  config: CommandSourceConfig
  active: boolean
  overview(active: boolean, onUse: (text: string) => void): React.ReactNode
  openCommandQuery(connectionId: string, text?: string): void
}) {
  const memory = useTabMemory<'objects' | 'queries'>('command-scope')
  const [scope, setScope] = useState<'objects' | 'queries'>(memory.value || 'objects')
  const changeScope = (next: 'objects' | 'queries') => { memory.save(next); setScope(next) }
  return <div className="db-source-overview">
    {config.executionContextLabel && <p className="db-context-line" aria-label="当前执行目标">{config.executionContextLabel}</p>}
    <div className="db-object-scope">
      <div className="db-object-scope-tabs" role="tablist" aria-label="对象分类">
        <button type="button" role="tab" aria-selected={scope === 'objects'} className={scope === 'objects' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => changeScope('objects')}>对象</button>
        <button type="button" role="tab" aria-selected={scope === 'queries'} className={scope === 'queries' ? 'db-text-button is-active' : 'db-text-button'} onClick={() => changeScope('queries')}>查询</button>
      </div>
      <div className="db-object-scope-body">
        {scope === 'queries'
          ? <CommandQueriesPage bridge={host} connection={connection} active={active && scope === 'queries'} sourceName={config.sourceName} onOpen={(text: string) => openCommandQuery(connection.id, text)} onNew={() => openCommandQuery(connection.id)} />
          : overview(active && scope === 'objects', text => openCommandQuery(connection.id, text))}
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
  const previous = navigation.currentTabs()
  const names = previous.map(item => item.name || '')
  const { name } = nextQueryTabName(connection.name, 1, names)
  const id = newQueryTabId()
  const resolveConnectionName = connectionNameOf ?? (connectionId => connectionId === connection.id ? connection.name : undefined)
  const sequence = nextConnectionTabSequence(previous, { connectionId: connection.id, connectionName: connection.name }, resolveConnectionName)
  const tab: NavigationItem = { id, kind: 'query', name, sequence, ownerConnectionId: connection.id, target: { connectionId: connection.id, schema: '' } }
  navigation.writeDraft(id, text)
  navigation.open(tab)
  return tab
}

export { newQueryTabId }