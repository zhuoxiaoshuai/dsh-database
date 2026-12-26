import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Copy, FileText, LoaderCircle } from 'lucide-react'
import type { Connection, Result, WorkspaceBridge } from '../shared/workbench.ts'
import { executionTargetSchema } from '../shared/workbench.ts'
import { SQL_SCRIPT_MAX_BYTES, type SqlScriptPlan } from '../shared/sql-script-plan.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { copyText } from './workspace/parts/feedback/clipboard.ts'
import {
  countScriptLines, decodeScriptBytes, formatByteSize, formatClock, formatCount, formatDuration,
  SCRIPT_ENCODING_LABEL, SCRIPT_ENCODING_OPTIONS, type ScriptEncoding, type ScriptEncodingChoice,
} from './sql-file-import.ts'

type ReceiptStep = NonNullable<Result['steps']>[number]

type PickedScript = {
  name: string
  bytes: Uint8Array
  text: string
  encoding: ScriptEncoding
  lines: number
}

type Outcome = {
  ok: boolean
  steps: ReceiptStep[]
  message?: string
  effect?: string
  elapsedMs: number
  finishedAt: Date
}

type Phase = 'form' | 'running' | 'done' | 'failed'

function stepStatusText(step: ReceiptStep): string {
  if (step.status === 'succeeded') return step.affectedRows === undefined ? '成功' : `成功 · ${formatCount(step.affectedRows)} 行`
  if (step.status === 'failed') return '失败'
  if (step.status === 'unknown') return '结果未知'
  return '未执行'
}

export function SqlFileImportDialog({ bridge, connection, schema, onClose, onExecuted }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema?: string
  onClose(): void
  onExecuted?(): void
}) {
  const isSqlite = connection.dialect === 'sqlite'
  const isOracle = connection.dialect === 'oracle' || connection.dialect === 'oceanbase-oracle'
  const isSqlServer = connection.dialect === 'sqlserver'
  const readOnly = connection.readOnly === true
  const baseTarget = isSqlite ? 'main' : (schema?.trim() || executionTargetSchema(connection) || '')
  const targets = useMemo(() => {
    if (isSqlite) return ['main']
    const list = Array.isArray(connection.databases) ? connection.databases.filter(name => typeof name === 'string' && name) : []
    return baseTarget && !list.includes(baseTarget) ? [baseTarget, ...list] : list
  }, [connection.databases, baseTarget, isSqlite])

  const [target, setTarget] = useState(baseTarget)
  const [encodingChoice, setEncodingChoice] = useState<ScriptEncodingChoice>('auto')
  const [file, setFile] = useState<PickedScript>()
  const [plan, setPlan] = useState<SqlScriptPlan>()
  const [planning, setPlanning] = useState(false)
  const [error, setError] = useState('')
  const [tx, setTx] = useState<'unit' | 'whole'>('whole')
  const [phase, setPhase] = useState<Phase>('form')
  const [outcome, setOutcome] = useState<Outcome>()
  const [elapsed, setElapsed] = useState(0)
  const [copied, setCopied] = useState(false)

  const planSeq = useRef(0)
  const fileRef = useRef<PickedScript>()
  fileRef.current = file
  const abortRef = useRef<AbortController>()
  const disposed = useRef(false)
  useEffect(() => () => { disposed.current = true; abortRef.current?.abort() }, [])

  useEffect(() => {
    if (phase !== 'running') return
    const timer = setInterval(() => setElapsed(value => value + 250), 250)
    return () => clearInterval(timer)
  }, [phase])

  const requestPlan = async (text: string, planTarget: string) => {
    const seq = ++planSeq.current
    setPlanning(true)
    setError('')
    try {
      const reply = await bridge.sourceRequest?.(connection, 'sql-script-plan', { sql: text, schema: planTarget }) as SqlScriptPlan | undefined
      if (disposed.current || planSeq.current !== seq) return
      if (!reply || typeof reply !== 'object' || !Array.isArray(reply.units) || !reply.counts) throw new Error('预检结果无效。')
      setPlan(reply)
      setTx(reply.transaction === 'unit' ? 'unit' : 'whole')
    } catch (reason) {
      if (disposed.current || planSeq.current !== seq) return
      setPlan(undefined)
      setError(reason instanceof Error ? reason.message : 'SQL 文件预检失败。')
    } finally {
      if (!disposed.current && planSeq.current === seq) setPlanning(false)
    }
  }

  const decodeAndPlan = async (name: string, bytes: Uint8Array, choice: ScriptEncodingChoice) => {
    setOutcome(undefined)
    setPhase('form')
    setPlan(undefined)
    setError('')
    setCopied(false)
    let decoded: { text: string; encoding: ScriptEncoding }
    try {
      decoded = decodeScriptBytes(bytes, choice)
    } catch (reason) {
      const previous = fileRef.current
      setFile({ name, bytes, text: '', encoding: previous?.encoding ?? 'utf-8', lines: 0 })
      setError(reason instanceof Error ? reason.message : '无法解码文件。')
      return
    }
    const next: PickedScript = { name, bytes, text: decoded.text, encoding: decoded.encoding, lines: countScriptLines(decoded.text) }
    setFile(next)
    await requestPlan(decoded.text, target)
  }

  const pick = async (picked: File | undefined) => {
    if (!picked || phase === 'running') return
    if (picked.size > SQL_SCRIPT_MAX_BYTES) {
      planSeq.current += 1
      setFile(undefined)
      setPlan(undefined)
      setOutcome(undefined)
      setPlanning(false)
      setPhase('form')
      setError(`文件超过 ${SQL_SCRIPT_MAX_BYTES / 1024 / 1024} MiB 上限，请拆分后重试。`)
      return
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await picked.arrayBuffer())
    } catch {
      if (!disposed.current) setError('无法读取文件。')
      return
    }
    if (disposed.current) return
    setEncodingChoice('auto')
    await decodeAndPlan(picked.name, bytes, 'auto')
  }

  const changeEncoding = (next: ScriptEncodingChoice) => {
    if (phase === 'running') return
    setEncodingChoice(next)
    const current = fileRef.current
    if (current) void decodeAndPlan(current.name, current.bytes, next)
  }

  const changeTarget = (next: string) => {
    setTarget(next)
    const current = fileRef.current
    if (current?.text) void requestPlan(current.text, next)
  }

  const blocked = !!plan && plan.issues.length > 0
  const canStart = !!plan && !!file?.text && !blocked && !planning && !error && phase === 'form' && (isSqlite || !!target)

  const start = async () => {
    if (!canStart || !plan || !file) return
    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = Date.now()
    setOutcome(undefined)
    setError('')
    setElapsed(0)
    setCopied(false)
    setPhase('running')
    try {
      const result = await bridge.executeManual?.(connection, plan.sql, controller.signal, {
        ...(target ? { schema: target } : {}),
        ...(isOracle && tx === 'unit' ? { commitEach: true } : {}),
      })
      if (disposed.current) return
      if (!result) throw new Error('当前连接不支持执行 SQL。')
      const steps: ReceiptStep[] = result.steps?.length
        ? result.steps
        : plan.units.map((unit, index) => ({
            index, sql: unit.sql, status: 'succeeded' as const,
            ...(plan.units.length === 1 && result.affectedRows !== undefined ? { affectedRows: result.affectedRows } : {}),
          }))
      setOutcome({ ok: true, steps, elapsedMs: Date.now() - startedAt, finishedAt: new Date() })
      setPhase('done')
      onExecuted?.()
    } catch (reason) {
      if (disposed.current) return
      const failure = reason as { message?: string; steps?: ReceiptStep[]; effect?: string }
      setOutcome({
        ok: false,
        steps: Array.isArray(failure?.steps) ? failure.steps : [],
        message: failure?.message || '执行失败。',
        ...(failure?.effect ? { effect: failure.effect } : {}),
        elapsedMs: Date.now() - startedAt,
        finishedAt: new Date(),
      })
      setPhase('failed')
      onExecuted?.()
    } finally {
      if (abortRef.current === controller) abortRef.current = undefined
    }
  }

  const close = () => { if (phase !== 'running') onClose() }

  const receiptText = (result: Outcome): string => {
    const header = `运行 SQL 文件：${file?.name ?? ''}`
    const meta = `目标：${target} · 完成于 ${formatClock(result.finishedAt)}`
    const stats = plan ? `执行单元 ${plan.counts.units} · 读取 ${plan.counts.read} · 写入 ${plan.counts.write} · DDL ${plan.counts.ddl}` : ''
    const lines = result.steps.map(step => `${isSqlServer ? `GO ${step.index + 1}` : `第 ${plan?.units[step.index]?.line ?? '?'} 行`} · ${stepStatusText(step)} · ${step.sql}${step.message ? ` · ${step.message}` : ''}`)
    return [header, meta, stats, ...lines].filter(Boolean).join('\n')
  }

  const copyReceipt = async () => {
    if (!outcome) return
    const ok = await copyText(receiptText(outcome))
    if (ok) { setCopied(true); setTimeout(() => { if (!disposed.current) setCopied(false) }, 2000) }
  }

  const stats = plan ? (
    <div className={`db-iop-stats${blocked || phase === 'running' ? ' is-dim' : ''}`}>
      <div className="db-iop-stat"><span>{isSqlServer ? 'GO 批次' : '执行单元'}</span><b>{plan.counts.units}</b></div>
      <div className="db-iop-stat is-read"><span>读取</span><b>{plan.counts.read}</b></div>
      <div className="db-iop-stat is-write"><span>写入</span><b>{plan.counts.write}</b></div>
      <div className="db-iop-stat is-ddl"><span>DDL</span><b>{plan.counts.ddl}</b></div>
    </div>
  ) : null

  const fileCard = (disabled: boolean) => (
    <div className="db-iop-card">
      <div className="db-iop-file">
        <label className={`db-iop-pick${disabled ? ' is-disabled' : ''}`}>
          <FileText size={14} aria-hidden="true" /><span>选择文件…</span>
          <input type="file" accept=".sql,text/plain" disabled={disabled} aria-label="选择 SQL 文件" onChange={event => { const next = event.target.files?.[0]; event.target.value = ''; void pick(next) }} />
        </label>
        {file
          ? <div className="db-iop-file-meta">
              <span className="db-iop-file-name" title={file.name}>{file.name}</span>
              <span className="db-iop-file-sub">{formatByteSize(file.bytes.length)}{file.text ? ` · ${file.lines} 行 · ${SCRIPT_ENCODING_LABEL[file.encoding]}` : ''}</span>
            </div>
          : <div className="db-iop-file-meta db-muted">未选择文件</div>}
      </div>
    </div>
  )

  const receiptList = outcome?.steps.length ? (
    <div className="db-iop-list">
      {outcome.steps.map(step => (
        <div className="db-iop-item" key={step.index}>
          <div className="db-iop-item-main">
            <span className={`db-iop-item-name${step.status === 'failed' ? ' is-failed' : ''}`} title={step.sql}>{step.sql}</span>
            <span className="db-iop-item-meta">{isSqlServer ? `GO ${step.index + 1}` : `第 ${plan?.units[step.index]?.line ?? '?'} 行`} · {stepStatusText(step)}{step.status === 'failed' && step.message ? ` · ${step.message}` : ''}</span>
          </div>
        </div>
      ))}
    </div>
  ) : null

  let body: ReactNode
  let footer: ReactNode
  if (phase === 'form') {
    body = <>
      {fileCard(planning)}
      <label className="db-iop-field">
        <span>目标数据库</span>
        <select value={isSqlite ? 'main' : target} disabled={isSqlite || planning} aria-label="目标数据库" onChange={event => changeTarget(event.target.value)}>
          {(targets.length ? targets : [target]).filter(Boolean).map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      {file && <label className="db-iop-field">
        <span>编码</span>
        <select value={encodingChoice} disabled={planning} aria-label="文件编码" onChange={event => changeEncoding(event.target.value as ScriptEncodingChoice)}>
          {SCRIPT_ENCODING_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>}
      {!isSqlite && !readOnly && !isOracle && <label className="db-iop-check"><input type="checkbox" checked readOnly disabled />遇错即停</label>}
      {isOracle && !readOnly && <div className="db-iop-field">
        <span>提交方式</span>
        <div className="db-iop-opts">
          <label><input type="radio" name="db-sqlfile-tx" checked={tx === 'unit'} onChange={() => setTx('unit')} />每个执行单元提交</label>
          <label><input type="radio" name="db-sqlfile-tx" checked={tx === 'whole'} onChange={() => setTx('whole')} />整段提交</label>
        </div>
      </div>}
      {error && <ResourceError message={error}/>}
      {planning && <p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在预检…</p>}
      {blocked && <p className="db-iop-warn">{plan!.issues.map(issue => issue.message).join(' ')}</p>}
      {stats}
    </>
    footer = <>
      <span className={`db-dialog-lead${blocked ? ' is-warn' : ''}`}>{blocked ? '预检未通过' : plan?.lead ?? ''}</span>
      <Button onClick={close}>取消</Button>
      <Button variant="primary" disabled={!canStart} onClick={() => void start()}>开始执行</Button>
    </>
  } else if (phase === 'running') {
    body = <>
      {fileCard(true)}
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <LoaderCircle size={14} className="db-spin" aria-hidden="true" />
          <span>正在执行 · {target}</span>
          <span className="db-iop-run-time">已用 {formatDuration(elapsed)}</span>
        </div>
        <div className="db-iop-progress is-indeterminate"><i /></div>
      </div>
      {stats}
    </>
    footer = <>
      <span className="db-dialog-lead">已提交部分不回滚</span>
      <Button onClick={() => abortRef.current?.abort()}>取消执行</Button>
    </>
  } else {
    const result = outcome!
    body = <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          {result.ok
            ? <><CheckCircle2 size={14} className="is-ok" aria-hidden="true" /><span className="is-ok">执行完成</span></>
            : <><AlertTriangle size={14} className="is-err" aria-hidden="true" /><span className="is-err">执行失败</span></>}
          <span className="db-iop-run-file" title={file?.name}>{file?.name}</span>
          <span className="db-iop-run-time">{formatDuration(result.elapsedMs)}</span>
        </div>
        <div className="db-iop-progress"><i className={result.ok ? '' : 'is-err'} style={{ width: '100%' }} /></div>
      </div>
      {!result.ok && result.message && <p className="db-iop-warn">{result.message}</p>}
      {stats}
      {receiptList}
    </>
    footer = result.ok
      ? <>
          <span className="db-dialog-lead">{copied ? '回执已复制' : `完成于 ${formatClock(result.finishedAt)}`}</span>
          <Button onClick={() => void copyReceipt()}><Copy size={13} aria-hidden="true" />复制回执</Button>
          <Button variant="primary" onClick={close}>完成</Button>
        </>
      : <>
          <span className="db-dialog-lead">已提交部分不回滚</span>
          <Button variant="primary" onClick={close}>关闭</Button>
        </>
  }

  return <DialogFrame
    title="运行 SQL 文件"
    context={`${connection.name} · ${isSqlite ? 'main' : target || baseTarget}${readOnly ? ' · 只读' : ''}`}
    size="form"
    className="db-sqlfile-dialog"
    close={close}
    busy={phase === 'running'}
    footer={footer}
  >
    {body}
  </DialogFrame>
}