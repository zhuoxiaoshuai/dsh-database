import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Clock, FileCode2, History, Play, Save, Square, Terminal, Zap } from 'lucide-react'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
import type { NavigationItem, WorkspaceNavigation } from '../workspace/source/workspace-navigation.ts'
import type { CommandSourceConfig } from '../workspace/source/source-workspace.tsx'
import { useTabMemory, useTabUsage } from '../workspace/tab-host.tsx'
import { useCommandQuerySave } from '../workspace/knowledge/command-query-save.tsx'
import { ResourceError } from '../workspace/parts/feedback/resource-error.tsx'
import { KafkaCommandEditor, type KafkaEditorApi } from './editor.tsx'
import { KafkaShellExportTrigger } from './shell-export.tsx'
import { QuickCreateDialog } from './quick-create.tsx'
import { createKafkaBatch, kafkaStepLabel, kafkaWriteSummary, runKafkaBatch, type KafkaStep } from '../../shared/kafka-batch.ts'

function timeText(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value || '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

type ConsoleProps = {
  tab: NavigationItem
  connection: Connection
  bridge: ConnectionWorkspaceBridge
  navigation: WorkspaceNavigation
  openCommandQuery(connectionId: string, text?: string): void
  config: CommandSourceConfig
  active?: boolean
}

type HistoryRow = {
  executionId: string
  command: string
  source: 'quick' | 'manual'
  createdAt: string
  elapsedMs?: number
  status: string
 }

const TEMPLATES: { label: string; command: string }[] = [
  { label: '列出 Topic', command: 'TOPICS' },
  { label: '读取最新消息', command: 'PEEK "orders" PARTITION 0 FROM LATEST LIMIT 20' },
  { label: '查看 Topic', command: 'DESCRIBE "orders"' },
  { label: '列出消费组', command: 'GROUPS' },
]

function statusLabel(status: string): string {
  if (status === 'succeeded' || status === 'success' || status === 'ok') return '成功'
  if (status === 'failed' || status === 'error') return '失败'
  if (status === 'running') return '执行中'
  if (status === 'unknown') return '结果未知'
  return status || '—'
}

function historyRow(record: Record<string, any>): HistoryRow {
  const command = String(record.executedSql || record.sql || record.documentText || record.title || record.operation || '')
  const sourceRaw = record.draft?.source ?? record.context?.source
  return {
    executionId: String(record.executionId || ''),
    command,
    source: sourceRaw === 'quick-create' ? 'quick' : 'manual',
    createdAt: String(record.createdAt || ''),
    elapsedMs: typeof record.resultMeta?.elapsedMs === 'number' ? record.resultMeta.elapsedMs : undefined,
    status: String(record.status || ''),
  }
}

export function KafkaConsole({ tab, connection, bridge, navigation, openCommandQuery, config, active = true }: ConsoleProps): React.ReactElement {
  const initial = navigation.runtimeFor(tab.id)?.draft ?? config.initialQuery ?? ''
  const [text, setTextState] = useState(initial)
  const textRef = useRef(initial)
  const setText = useCallback((next: string) => { textRef.current = next; setTextState(next); navigation.writeDraft(tab.id, next) }, [navigation, tab.id])
  const editor = useRef<KafkaEditorApi | null>(null)
  const memory = useTabMemory<{ steps: KafkaStep[]; active: number; generation?: string }>('kafka-console')
  const [steps, setSteps] = useState<KafkaStep[]>(memory.value?.steps || [])
  const [activeStep, setActiveStep] = useState(memory.value?.active || 0)
  const [pane, setPane] = useState<'result' | 'history'>('result')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRows, setHistoryRows] = useState<HistoryRow[]>([])
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [quickOpen, setQuickOpen] = useState(false)
  const [resultGeneration, setResultGeneration] = useState<string | undefined>(memory.value?.generation)
  const pending = useRef<AbortController | null>(null)
  const serial = useRef(0)
  const mounted = useRef(true)
  const quickRef = useRef(false)
  const save = useCommandQuerySave(bridge, connection)
  const hasSelection = false
  const current = useRef({ connection, config })
  current.current = { connection, config }
  useTabUsage(steps, busy)

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ++serial.current; pending.current?.abort() } }, [])
  useEffect(() => { if (!connection.live) pending.current?.abort() }, [connection.live])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!active) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setQuickOpen(open => !open) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])
  useEffect(() => {
    if (!steps.length) return
    memory.save({ steps: steps.map(step => ({ ...step, result: undefined, error: step.error || '结果已释放，请手动执行。' })), active: activeStep, generation: resultGeneration })
  }, [steps, activeStep, resultGeneration])
  useEffect(() => {
    const saved = memory.value
    if (!saved?.steps?.length || !bridge.executions) return
    let alive = true
    void Promise.all(saved.steps.map(step => step.executionId ? bridge.executions!('execution-get', { executionId: step.executionId }).catch(() => undefined) : undefined)).then(records => {
      if (!alive) return
      setSteps(previous => previous.map((step, index) => {
        const record = records[index] as { resultEnvelope?: { payload?: Record<string, unknown> } } | undefined
        return record?.resultEnvelope?.payload ? { ...step, result: record.resultEnvelope.payload as never, error: undefined } : step
      }))
    })
    return () => { alive = false }
  }, [])
  const loadHistory = useCallback(async () => {
    if (!bridge.executions) { setHistoryError('当前环境不支持读取命令历史。'); return }
    setHistoryBusy(true); setHistoryError('')
    try {
      const reply = await bridge.executions('execution-list', { connectionId: connection.id }) as { items?: Record<string, unknown>[] } | Record<string, unknown>[]
      const items = Array.isArray(reply) ? reply : (reply?.items || [])
      setHistoryRows(items.map(historyRow).filter(row => row.command).slice(0, 50))
    } catch (caught) { setHistoryError(caught instanceof Error ? caught.message : '读取历史失败。') }
    finally { setHistoryBusy(false) }
  }, [bridge, connection.id])
  const openHistory = () => { setPane('history'); setHistoryOpen(true); void loadHistory() }

  const runWithText = async (sourceText: string, quick = false) => {
    if (pending.current || !connection.live) return
    const snapshotText = sourceText || editor.current?.read().text || textRef.current
    let planned: KafkaStep[]
    try {
      planned = createKafkaBatch(snapshotText)
      if (kafkaWriteSummary(planned).length && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '命令无效。'); setPane('result'); return
    }
    if (!planned.length) { setError('请输入 Kafka 命令。'); setPane('result'); return }
    const controller = new AbortController(), runSerial = ++serial.current
    const binding = connection
    const owns = () => mounted.current && serial.current === runSerial
    pending.current = controller
    setBusy(true); setError(''); setPane('result'); setHistoryOpen(false)
    quickRef.current = quick
    try {
      setResultGeneration(binding.generation); setSteps(planned); setActiveStep(0)
      await runKafkaBatch({
        steps: planned, signal: controller.signal,
        execute: async (command, signal) => {
          const now = current.current.connection
          if (signal.aborted || !owns() || !now.live || now.id !== binding.id || now.generation !== binding.generation) throw Object.assign(new Error('执行已停止或连接已变化。'), { effect: 'none' })
          const runner = config.runText as (text: string, signal?: AbortSignal, context?: Record<string, string>) => Promise<unknown>
          return runner(command, signal, quickRef.current ? { source: 'quick-create' } : {}) as Promise<any>
        },
        onChange: next => { if (owns()) setSteps(next) },
      })
    } catch (caught) { if (owns()) setError(caught instanceof Error ? caught.message : '执行失败。') }
    finally { if (owns()) { pending.current = null; setBusy(false) } }
  }
  const stop = () => { pending.current?.abort(); setBusy(false) }
  const fillFromQuick = (command: string) => { setText(command.endsWith('\n') ? command : `${command}\n`); setPane('result'); setTimeout(() => (document.querySelector('.db-kfk-console-editor .cm-content') as HTMLElement | null)?.focus(), 0) }
  const executeFromQuick = (command: string) => { setText(command.endsWith('\n') ? command : `${command}\n`); void runWithText(command, true) }
  const selected = steps[activeStep]
  const ResultComponent = config.Result
  const status = busy ? '正在执行…' : steps.length ? `${steps.filter(step => step.status === 'succeeded').length}/${steps.length} 成功` : ''

  const selectHistoryTab = () => { setPane('history'); setHistoryOpen(true); void loadHistory() }
  const fillHistory = (row: HistoryRow) => {
    setText(row.command.endsWith('\n') ? row.command : `${row.command}\n`); setPane('result'); setHistoryOpen(false)
    setTimeout(() => (document.querySelector('.db-kfk-console-editor .cm-content') as HTMLElement | null)?.focus(), 0)
  }

  return <div className="db-kfk-root db-kfk-console db-kfk-query-page">
    <div className="db-kfk-console-head">
      <div className="db-kfk-console-title">
        <span className="db-kfk-title-ic"><Terminal size={19} strokeWidth={1.9} aria-hidden="true"/></span>
        <h3>Kafka 命令台</h3>
        <span className="db-kfk-pill">{connection.name || connection.id}</span>
        <span className={`db-kfk-pill ${connection.environment === 'sit' ? 'warn' : ''}`}>{connection.environment === 'sit' ? 'SIT' : (connection.environment || 'PROD').toUpperCase()}</span>
      </div>
      <div className="db-kfk-console-actions">
        <button type="button" className="db-kfk-btn ghost sm" onClick={() => { if (historyOpen && pane === 'history') { setPane('result'); setHistoryOpen(false) } else openHistory() }}><History size={14} aria-hidden="true"/>历史</button>
        <button type="button" className="db-kfk-btn ghost sm" disabled={busy || !text.trim()} onClick={() => save.open(text)}><Save size={14} aria-hidden="true"/>保存</button>
        {busy && <button type="button" className="db-kfk-btn sm" onClick={stop}><Square size={13} aria-hidden="true"/>停止</button>}
        <button type="button" className="db-kfk-btn primary sm" aria-label={hasSelection ? '执行选中' : '执行'} disabled={busy || !connection.live} onClick={() => void runWithText('')}><Play size={14} aria-hidden="true"/>{busy ? '执行中…' : '执行'} <kbd aria-hidden="true" style={{ font: '500 10.5px var(--db-mono)', opacity: .8 }}>⌘↵</kbd></button>
      </div>
    </div>
    <div className="db-kfk-console-bar">
      <button type="button" className="db-kfk-btn sm" onClick={() => setQuickOpen(true)}><Zap size={13} aria-hidden="true"/>快速创建 <kbd aria-hidden="true" style={{ font: '500 10.5px var(--db-mono)', opacity: .7 }}>⌘K</kbd></button>
      <details className="db-kfk-menu-wrap">
        <summary className="db-kfk-btn sm" style={{ listStyle: 'none' }}>常用模板 ▾</summary>
        <div className="db-kfk-menu">{TEMPLATES.map(item => <button type="button" key={item.label} onClick={event => { setText(item.command); event.currentTarget.closest('details')?.removeAttribute('open') }}><FileCode2 size={13} aria-hidden="true"/>{item.label}</button>)}</div>
      </details>
      <span className="grow"/>
      <KafkaShellExportTrigger text={text} connection={connection} disabled={busy || !connection.live}/>
    </div>
    <div className={`db-kfk-console-cards${pane === 'result' && selected?.result ? ' is-result' : ''}`}>
      <section className="db-kfk-console-card">
        <div className="db-kfk-console-card-head"><Terminal size={14} aria-hidden="true"/><span>编辑器</span><span className="grow"/><span style={{ fontSize: 11, color: 'var(--kfk-ink3)' }}>{hasSelection ? '执行选中' : '⌘↵ 执行'}</span></div>
        <div className="db-kfk-console-editor">
          {!text.trim() && <div className="db-kfk-console-empty">
            <span className="big-ic"><Zap size={20} aria-hidden="true"/></span>
            <b>输入 Kafka 命令，或快速创建</b>
            <span>按换行或分号分隔，依次执行，失败即停止。</span>
            <div className="db-kfk-quickcards">
              <button type="button" className="db-kfk-quickcard" onClick={() => setQuickOpen(true)}><b>PEEK</b><span>读取消息</span></button>
              <button type="button" className="db-kfk-quickcard" onClick={() => { setQuickOpen(true) }}><b>DESCRIBE</b><span>Topic 详情</span></button>
              <button type="button" className="db-kfk-quickcard" onClick={() => { setQuickOpen(true) }}><b>GROUP</b><span>消费进度</span></button>
            </div>
            <button type="button" className="db-kfk-linkbtn" onClick={() => (document.querySelector('.db-kfk-console-editor .cm-content') as HTMLElement | null)?.focus()}>或直接输入命令</button>
          </div>}
          <KafkaCommandEditor value={text} onChange={setText} onRun={next => void runWithText(next)} editorContext={config.editorContext} apiRef={editor} onLimit={message => { setError(message); setPane('result') }}/>
        </div>
      </section>
      <section className="db-kfk-console-card">
        <div className="db-kfk-console-card-head"><FileCode2 size={14} aria-hidden="true"/><span>结果</span><span className="grow"/>{status && <span role="status" style={{ fontSize: 11.5, color: 'var(--kfk-ink3)' }}>{status}</span>}</div>
        <div className="db-kfk-console-result">
          <div className="db-kfk-result-tabs" role="tablist" aria-label="执行结果">
            {steps.map((step, index) => <button key={step.index} type="button" role="tab" aria-selected={pane === 'result' && activeStep === index} className={`db-kfk-result-tab${pane === 'result' && activeStep === index ? ' on' : ''}`} onClick={() => { setPane('result'); setActiveStep(index) }}>结果 {step.index + 1} · {step.text.split(/\s/, 1)[0]} · {kafkaStepLabel(step.status)}</button>)}
            {steps.length > 0 && <button type="button" role="tab" aria-selected={pane === 'history'} className={`db-kfk-result-tab${pane === 'history' ? ' on' : ''}`} onClick={selectHistoryTab}>历史</button>}
          </div>
          <div className="db-kfk-result-body">
            {pane === 'history' ? <>
              {historyBusy && <div className="db-kfk-empty"><span>正在读取历史…</span></div>}
              {historyError && <ResourceError message={historyError}/>}
              {!historyBusy && !historyError && historyRows.length === 0 && <div className="db-kfk-empty"><span className="db-kfk-empty-ic"><Clock size={20} aria-hidden="true"/></span><b>暂无命令历史</b><span>执行过的命令会出现在这里。</span></div>}
              {historyRows.length > 0 && <div className="db-kfk-history" role="table" aria-label="命令历史">
                <div className="db-kfk-history-row head" role="row"><span>最近命令</span><span>来源</span><span className="hide-sm">时间</span><span className="hide-sm">耗时</span><span>状态</span><span>操作</span></div>
                {historyRows.map(row => <div className="db-kfk-history-row" role="row" key={row.executionId}>
                  <span className="cmd" title={row.command}>{row.command}</span>
                  <span><span className={`db-kfk-pill sm ${row.source === 'quick' ? 'blue' : ''}`}>{row.source === 'quick' ? '快速创建' : '手输'}</span></span>
                  <span className="muted hide-sm">{timeText(row.createdAt)}</span>
                  <span className="muted hide-sm">{row.elapsedMs != null ? `${row.elapsedMs} ms` : '—'}</span>
                  <span><span className={`db-kfk-pill sm ${statusLabel(row.status) === '成功' ? 'ok' : statusLabel(row.status) === '失败' ? 'warn' : ''}`}>{statusLabel(row.status)}</span></span>
                  <button type="button" className="fill" onClick={() => fillHistory(row)}>重新填入</button>
                </div>)}
              </div>}
            </> : <>
              {steps.length > 0 && resultGeneration !== connection.generation && <div className="db-kfk-lagd-alert amber" role="status"><span>这是原连接的结果快照，仅供查看。</span></div>}
              {error && <ResourceError message={error}/>}
              {selected && selected.result && (selected.result as { kind?: string }).kind !== 'peek' && <div className="db-kfk-res-banner"><span className="dot" aria-hidden="true"/><b>{kafkaStepLabel(selected.status) === '成功' ? '执行成功' : statusLabel(selected.status)}</b><span>{selected.text.split(/\s/, 1)[0]}</span><span className="time">{selected.text.slice(0, 60)}</span></div>}
              {selected && <details className="db-kafka-executed-command db-kfk-executed"><summary>本次执行命令 · {kafkaStepLabel(selected.status)}</summary><pre>{selected.text}</pre></details>}
              {selected?.result ? <ResultComponent result={selected.result as never} onUse={resultGeneration === connection.generation ? (value => openCommandQuery(connection.id, value)) : undefined}/>
                : selected ? (selected.error || error ? <ResourceError message={selected.error || error}/> : <div className="db-kfk-empty"><span className="db-kfk-empty-ic"><Terminal size={20} aria-hidden="true"/></span><span>{busy ? '正在执行…' : kafkaStepLabel(selected.status)}</span></div>)
                  : !error ? <div className="db-kfk-empty"><span className="db-kfk-empty-ic"><Terminal size={20} aria-hidden="true"/></span><b>执行后在此显示结果</b><span>输入命令或从快速创建开始。</span></div> : null}
              {selected?.error && selected.result && <ResourceError message={selected.error}/>}
            </>}
          </div>
        </div>
      </section>
    </div>
    <QuickCreateDialog connection={connection} open={quickOpen} onClose={() => setQuickOpen(false)} onFill={fillFromQuick} onExecute={executeFromQuick}/>
    {save.dialog}
    {config.extra}
  </div>
}