import {ResourceActions} from '../workspace/parts/controls/resource-actions.tsx'
import {useCommandQuerySave} from '../workspace/knowledge/command-query-save.tsx'
import {useTabMemory,useTabUsage} from '../workspace/tab-host.tsx'
import React, { useEffect, useRef, useState } from 'react'
import { Play, Save, Square } from 'lucide-react'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
import type { CommandResultProps } from '../workspace/source/source-workspace.tsx'
import { ExecutionWorkbench } from '../workspace/source/execution-workbench.tsx'
import { QueryResultFrame, type QueryResultPane } from '../workspace/parts/layout/query-result-frame.tsx'
import { ResourceError } from '../workspace/parts/feedback/resource-error.tsx'
import { useWorkbenchConfirm } from '../workspace/parts/overlay/confirm.tsx'
import { KafkaCommandComposer } from './command-builder.tsx'
import { KafkaShellExportTrigger } from './shell-export.tsx'
import { KafkaCommandEditor, type KafkaEditorApi } from './editor.tsx'
import { kafkaParameterHint, type KafkaNames } from './completion.ts'
import { createKafkaBatch, kafkaStepLabel, kafkaWriteSummary, runKafkaBatch, type KafkaStep } from '../../shared/kafka-batch.ts'

type ManualQueryProps = {
  bridge: ConnectionWorkspaceBridge
  connection: Connection
  value: string
  onChange(text: string): void
  onUse(text: string): void
  Result: React.ComponentType<CommandResultProps>
  editorContext?: unknown
}

export function KafkaQueryWorkspace({ bridge, connection, value, onChange, onUse, Result, editorContext }: ManualQueryProps) {
  const memory=useTabMemory<{steps:KafkaStep[];active:number;generation?:string}>('kafka-query')
  const editor = useRef<KafkaEditorApi | null>(null)
  const [hasSelection, setHasSelection] = useState(false), [selectionText, setSelectionText] = useState(''), [busy, setBusy] = useState(false), [stopping, setStopping] = useState(false)
  const [steps, setSteps] = useState<KafkaStep[]>(memory.value?.steps || []), [active, setActive] = useState(memory.value?.active || 0), [pane, setPane] = useState<QueryResultPane>('result')
  const [mode, setMode] = useState<'query' | 'build'>('query')
  const [buildReady, setBuildReady] = useState(false)
  const [error, setError] = useState(''), [resultOpen, setResultOpen] = useState(true), [resultKey, setResultKey] = useState('')
  const save = useCommandQuerySave(bridge, connection)
  const [resultGeneration,setResultGeneration]=useState(memory.value?.generation)
  const pending = useRef<AbortController | null>(null), serial = useRef(0), mounted = useRef(true)
  const current = useRef({ bridge, connection, value }); current.current = { bridge, connection, value }
  const { confirm, confirmation, cancel } = useWorkbenchConfirm()
  const cancelConfirm = useRef(cancel); cancelConfirm.current = cancel
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; ++serial.current; pending.current?.abort(); cancelConfirm.current() }
  }, [])
  useEffect(() => { if (!connection.live) { pending.current?.abort(); cancelConfirm.current() } }, [connection.live])
  const run = async () => {
    if (pending.current || !current.current.connection.live) return
    const snapshot = editor.current?.read() || { text: current.current.value, selection: '', from: 0, to: 0 }
    const text = snapshot.selection.length ? snapshot.selection : snapshot.text
    let planned: KafkaStep[]
    try {
      planned = createKafkaBatch(text)
      if (snapshot.selection.length) planned = planned.map(step => ({ ...step, from: step.from + snapshot.from, to: step.to + snapshot.from }))
      if (kafkaWriteSummary(planned).length && current.current.connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
    } catch (caught) { setError(caught instanceof Error ? caught.message : '命令无效。'); setResultOpen(true); setResultKey(`error-${++serial.current}`); return }
    const controller = new AbortController(), runSerial = ++serial.current
    const binding = current.current.connection, executor = current.current.bridge.executeText
    const owns = () => mounted.current && serial.current === runSerial
    pending.current = controller; setBusy(true); setStopping(false); setError('')
    try {
      if (!executor) throw new Error('Kafka 执行通道不可用。')
      const writes = kafkaWriteSummary(planned)
      if (writes.length) {
        const label = planned.length === 1 ? planned[0].text.split(/\s/, 1)[0].toUpperCase() : 'Kafka 写操作'
        const accepted = await confirm({ title: `确认 ${label}`, body: <><p>{binding.name} · SIT · 本次 {planned.length} 条命令，其中 {writes.length} 条写操作</p><pre className="db-kafka-write-summary">{writes.join('\n\n')}</pre><p>依次执行，失败即停止；已成功操作不会回滚。写入结果未知时请先核对，勿直接重试。</p></>, confirmLabel: `执行 ${label}`, danger: true })
        if (!accepted || controller.signal.aborted || !owns()) return
        const latest = editor.current?.read()
        if (!latest || latest.text !== snapshot.text || latest.selection !== snapshot.selection || current.current.connection.id !== binding.id || current.current.connection.generation !== binding.generation || !current.current.connection.live) throw new Error('确认期间查询内容、选区或连接已变化，请重新执行。')
      }
      if (controller.signal.aborted || !owns()) return
      setResultGeneration(binding.generation);setSteps(planned); setActive(0); setPane('result'); setResultOpen(true); setResultKey(`run-${runSerial}`)
      await runKafkaBatch({ steps: planned, signal: controller.signal,
        execute: (command, signal) => {
          const now = current.current.connection
          if (signal.aborted || !owns() || !now.live || now.id !== binding.id || now.generation !== binding.generation) throw Object.assign(new Error('执行已停止或连接已变化。'), { effect: 'none' })
          return executor(binding, command, {}, signal)
        },
        onChange: next => { if (owns()) setSteps(next) },
      })
    } catch (caught) { if (owns()) setError(caught instanceof Error ? caught.message : '执行失败。') }
    finally { if (owns()) { pending.current = null; setBusy(false); setStopping(false) } }
  }
  const stop = () => { pending.current?.abort(); cancelConfirm.current(); setStopping(true) }
  useTabUsage(steps,busy)
  useEffect(()=>{if(steps.length)memory.save({steps:steps.map(step=>({...step,result:undefined,error:step.error || '结果已释放，请手动执行。'})),active,generation:resultGeneration})},[steps,active,resultGeneration])
  useEffect(()=>{const saved=memory.value;if(!saved||!bridge.executions)return;let alive=true;void Promise.all(saved.steps.map(step=>step.executionId?bridge.executions!('execution-get',{executionId:step.executionId}).catch(()=>undefined):undefined)).then(records=>{if(alive)setSteps(previous=>previous.map((step,index)=>{const record=records[index] as {resultEnvelope?:{payload?:Record<string,any>}}|undefined;return record?.resultEnvelope?.payload?{...step,result:record.resultEnvelope.payload,error:undefined}:step}))});return()=>{alive=false}},[])

  const selected = steps[active]
  const running = steps.findIndex(step => step.status === 'running')
  const summary = busy ? (stopping ? '正在停止，等待当前操作回执…' : running >= 0 ? `正在执行 ${running + 1}/${steps.length}` : '等待执行确认…')
    : steps.length ? `${steps.filter(step => step.status === 'succeeded').length}/${steps.length} 成功${steps.some(step => step.status === 'unknown') ? ' · 有结果未知，请核验' : ''}` : ''
  return <div className="db-kfk-query-page">
    <header className="db-kfk-query-head">
      <div className="db-kfk-query-title">
        <h3>查询工作台</h3>
        <span className="db-kfk-query-meta">{mode === 'build'
          ? `${connection.name} · ${connection.environment.toUpperCase()} · 仅生成草稿，不直接执行`
          : `${connection.name} · ${connection.live ? '只读 · 临时消费组' : '未连接'}`}</span>
      </div>
      <div className="db-kfk-query-tabs" role="tablist" aria-label="查询工作台模式">
        <button type="button" role="tab" aria-label="查询模式" aria-selected={mode === 'query'} className={mode === 'query' ? 'is-active' : ''} onClick={() => setMode('query')}>查询</button>
        <button type="button" role="tab" aria-label="构建模式" aria-selected={mode === 'build'} className={mode === 'build' ? 'is-active' : ''} onClick={() => { setBuildReady(true); setMode('build') }}>构建</button>
        <span className="db-kfk-query-hint" aria-hidden="true">{mode === 'build' ? '⌘ Enter 生成' : '⌘ Enter 运行'}</span>
      </div>
    </header>
    <div className="db-kfk-mode-pane" hidden={mode !== 'query'}>
      <ExecutionWorkbench className="db-sql-run-workspace db-command-console" resultKey={resultKey} resultOpen={resultOpen} onResultOpenChange={setResultOpen}
        toolbar={<div className="db-catalog-tools db-sql-toolbar db-kfk-query-toolbar">
          <ResourceActions items={[
            {id:'run',label:busy?'执行中…':hasSelection?'执行选中':'执行全部',priority:'primary',icon:<Play size={14}/>,disabled:busy||!connection.live,onClick:()=>void run()},
            {id:'save',label:'保存',icon:<Save size={14}/>,disabled:busy||!value.trim(),onClick:()=>save.open(value)},
            {id:'stop',label:'停止',icon:<Square size={14}/>,visible:busy,disabled:stopping,onClick:stop},
          ]}/>
          <KafkaShellExportTrigger text={selectionText || value} connection={connection} disabled={busy || !connection.live} />
        </div>}
        editor={<div className="db-command-row"><KafkaCommandEditor value={value} onChange={onChange} onRun={() => void run()} editorContext={editorContext} apiRef={editor} onSelectionChange={selection => { setHasSelection(!!selection.length); setSelectionText(selection) }} onLimit={message => { setError(message); setResultOpen(true) }} /></div>}
        result={<QueryResultFrame pane={pane} onPaneChange={setPane} activeResultTab={String(active)} onResultTabChange={key => setActive(Number(key))}
          resultTabs={steps.map(step => ({ key: String(step.index), label: `结果 ${step.index + 1} · ${step.text.split(/\s/, 1)[0]} · ${kafkaStepLabel(step.status)}` }))}
          summary={summary && <span role="status">{summary}</span>}
          secondaryHeader={<>{steps.length>0&&resultGeneration!==connection.generation&&<p>这是原连接的结果快照，仅供查看。</p>}{error && <ResourceError message={error} />}{selected && <details className="db-kafka-executed-command"><summary>本次执行命令 · {kafkaStepLabel(selected.status)}</summary><pre>{selected.text}</pre></details>}</>}
          message={<div className="db-kafka-batch-messages">{steps.map(step => <section key={step.index}><strong>{step.index + 1}. {step.text.split(/\s/, 1)[0]} · {kafkaStepLabel(step.status)}</strong>{step.executionId && <small>执行 ID：{step.executionId}</small>}{step.error && <p>{step.error}</p>}{step.status === 'unknown' && <p>操作可能已经生效，请核对目标后再决定是否重新提交。</p>}</section>)}</div>}>
          {selected?.result ? <><Result key={`${resultKey}:${selected.index}`} result={selected.result} onUse={resultGeneration===connection.generation?onUse:undefined} />{selected.error && <ResourceError message={selected.error} />}</>
            : selected ? <p className={selected.status === 'failed' || selected.status === 'unknown' ? 'db-error' : 'db-muted'}>{selected.error || kafkaStepLabel(selected.status)}</p> : undefined}
        </QueryResultFrame>} />
    </div>
    {buildReady && <div className="db-kfk-mode-pane" hidden={mode !== 'build'}>
      <KafkaCommandComposer bridge={bridge} connection={connection} names={(editorContext as KafkaNames) || { topics: [], groups: [] }}/>
    </div>}
    {mode === 'query' && <p className="db-command-hint">{`${hasSelection ? '执行选中内容' : '执行全部命令'} · 按换行或分号分隔，依次执行，失败即停止。${kafkaParameterHint(value)}`}</p>}
    {confirmation}
    {save.dialog}
  </div>
}
