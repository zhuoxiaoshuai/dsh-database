import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileText, LoaderCircle } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import { CSV_MAX_BYTES, CsvError, parseCsv, type CsvDelimiter, type CsvTable } from '../shared/csv.ts'
import {
  CSV_ENCODING_LABEL, CSV_ENCODING_OPTIONS, CSV_IMPORT_BATCH_SIZE,
  autoMapColumns, buildCsvImportRows, chunkRows, decodeCsvBytes, formatByteSize, formatClock,
  precheckCsvRows, remainingCsvBytes, remainingCsvName,
  type CsvEncoding, type CsvEncodingChoice, type CsvImportColumn, type CsvMapping,
} from './csv-import.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { executeDmlOp, runDmlSubmission } from './execute-dml.ts'

const PREVIEW_ROWS = 5
const DURATION_FORMAT = new Intl.NumberFormat('en-US')
type Phase = 'ready' | 'running' | 'failed' | 'stopped' | 'done'

type Failure = {
  /** 0 起始批次下标 */
  batchIndex: number
  total: number
  message: string
  effect: 'none' | 'unknown'
  signature: string
}

type Outcome = {
  imported: number
  total: number
  committedBatches: number
  failure?: Failure
  cancelled?: boolean
  retriedBatch?: number
  elapsedMs: number
  finishedAt: Date
}

type Progress = {
  batchIndex: number
  total: number
  startRow: number
  endRow: number
  imported: number
  retrying: boolean
}

function formatCount(value: number): string {
  return DURATION_FORMAT.format(value)
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

function delimiterLabel(delimiter: CsvDelimiter): string {
  return delimiter === '\t' ? 'Tab' : delimiter
}

function isDuplicateFailure(message: string): boolean {
  return /duplicate|unique|重复键|违反唯一|ORA-00001|1062|23505|2627|2601/i.test(message)
}

function errorText(reason: unknown, fallback: string): string {
  if (reason instanceof CsvError) return reason.message
  if (reason instanceof Error) return reason.message || fallback
  return fallback
}

/**
 * CSV 导入：编码自动识别/手选、保守预检、100 行一批独立提交；
 * 失败保留已提交批次，支持重试本批与按原编码另存剩余行。
 */
export function CsvImportDialog({ bridge, connection, schema, table, columns, batchSize = CSV_IMPORT_BATCH_SIZE, ensure, isCurrent, onClose, onImported }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  table: string
  columns: CsvImportColumn[]
  batchSize?: number
  ensure: () => Promise<{ ok: true } | { ok: false; reason: string }>
  isCurrent: () => boolean
  onClose(): void
  onImported: (imported: number) => void
}) {
  const [meta, setMeta] = useState<{ name: string; size: number; token: symbol; reading: boolean }>()
  const [encodingChoice, setEncodingChoice] = useState<CsvEncodingChoice>('auto')
  const [encoding, setEncoding] = useState<CsvEncoding>()
  const [delimiter, setDelimiter] = useState<'' | CsvDelimiter>('')
  const [raw, setRaw] = useState('')
  const [parsed, setParsed] = useState<CsvTable>()
  const [mapping, setMapping] = useState<CsvMapping>([])
  const [emptyAsNull, setEmptyAsNull] = useState(true)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [savedNote, setSavedNote] = useState('')
  const [phase, setPhase] = useState<Phase>('ready')
  const [progress, setProgress] = useState<Progress>()
  const [outcome, setOutcome] = useState<Outcome>()
  const [cancelRequested, setCancelRequested] = useState(false)

  const bytesRef = useRef<{ token: symbol; bytes: Uint8Array }>()
  const latestSelection = useRef<symbol>()
  const importing = useRef(false)
  const cancelRef = useRef(false)
  const startedAtRef = useRef(0)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false; cancelRef.current = true }, [])

  const running = phase === 'running'

  const applyText = (text: string, nextEncoding: CsvEncoding, nextDelimiter: '' | CsvDelimiter, nextWarning = '') => {
    setRaw(text)
    setEncoding(nextEncoding)
    setWarning(nextWarning)
    setError('')
    setSavedNote('')
    setOutcome(undefined)
    setPhase('ready')
    try {
      const next = parseCsv(text, nextDelimiter ? { delimiter: nextDelimiter } : {})
      setParsed(next)
      setMapping(autoMapColumns(next.header, columns))
    } catch (reason) {
      setParsed(undefined)
      setMapping([])
      setError(errorText(reason, 'CSV 解析失败。'))
    }
  }

  const decodeBytes = (bytes: Uint8Array, choice: CsvEncodingChoice, nextDelimiter: '' | CsvDelimiter) => {
    setEncodingChoice(choice)
    try {
      const decoded = decodeCsvBytes(bytes, choice)
      const nextWarning = decoded.text.includes('\uFFFD') ? '文件里出现无法解码的字符，可能不是所选编码；请换一种编码后重试。' : ''
      applyText(decoded.text, decoded.encoding, nextDelimiter, nextWarning)
    } catch (reason) {
      setEncoding(undefined)
      setParsed(undefined)
      setMapping([])
      setRaw('')
      setWarning('')
      setError(errorText(reason, '无法解码 CSV 文件。'))
    }
  }

  const chooseFile = async (picked: File | undefined) => {
    if (!picked || importing.current) return
    const token = Symbol()
    latestSelection.current = token
    bytesRef.current = undefined
    setMeta({ name: picked.name, size: picked.size, token, reading: false })
    setEncodingChoice('auto'); setEncoding(undefined); setDelimiter(''); setRaw(''); setParsed(undefined); setMapping([])
    setError(''); setWarning(''); setSavedNote(''); setOutcome(undefined); setProgress(undefined); setPhase('ready')
    if (picked.size > CSV_MAX_BYTES) {
      setError(`文件超过 ${CSV_MAX_BYTES / 1024 / 1024} MiB 上限，请拆分后再导入。`)
      return
    }
    setMeta({ name: picked.name, size: picked.size, token, reading: true })
    try {
      const buffer = await picked.arrayBuffer()
      if (!alive.current || latestSelection.current !== token) return
      const bytes = new Uint8Array(buffer)
      bytesRef.current = { token, bytes }
      decodeBytes(bytes, 'auto', '')
    } catch (reason) {
      if (alive.current && latestSelection.current === token) setError(errorText(reason, '读取 CSV 文件失败。'))
    } finally {
      if (alive.current && latestSelection.current === token) {
        setMeta(previous => previous && previous.token === token ? { ...previous, reading: false } : previous)
      }
    }
  }

  const changeEncoding = (choice: CsvEncodingChoice) => {
    if (running || !bytesRef.current || meta?.token !== latestSelection.current) { setEncodingChoice(choice); return }
    decodeBytes(bytesRef.current.bytes, choice, delimiter)
  }

  const changeDelimiter = (next: '' | CsvDelimiter) => {
    setDelimiter(next)
    if (!raw || !encoding) return
    applyText(raw, encoding, next, warning)
  }

  const precheck = useMemo(() => parsed
    ? precheckCsvRows(parsed, mapping, columns, { emptyAsNull })
    : undefined, [parsed, mapping, columns, emptyAsNull])
  const prepared = useMemo(() => {
    if (!parsed) return { rows: [], error: '' }
    if (precheck && precheck.totalErrors > 0) return { rows: [], error: '' }
    return buildCsvImportRows(parsed, mapping, columns, { emptyAsNull })
  }, [parsed, mapping, columns, emptyAsNull, precheck])
  const batches = useMemo(() => chunkRows(prepared.rows, batchSize), [prepared.rows, batchSize])
  const totalRows = prepared.rows.length
  const mappedCount = mapping.filter(Boolean).length
  const signatureOf = () => JSON.stringify({ mapping, emptyAsNull, delimiter, encodingChoice })

  const finish = (next: Outcome, nextPhase: Phase) => {
    if (!alive.current) return
    setOutcome(next); setPhase(nextPhase); setProgress(undefined)
  }

  const runBatches = async (startIndex: number, alreadyImported: number, alreadyBatches: number, retrying: boolean, signature: string) => {
    let imported = alreadyImported
    let committedBatches = alreadyBatches
    const retriedBatch = retrying ? startIndex : undefined
    for (let index = startIndex; index < batches.length; index += 1) {
      if (cancelRef.current) {
        finish({ imported, total: totalRows, committedBatches, cancelled: true, elapsedMs: Date.now() - startedAtRef.current, finishedAt: new Date() }, 'stopped')
        onImported(imported)
        return
      }
      const startRow = index * batchSize + 1
      const endRow = Math.min((index + 1) * batchSize, totalRows)
      setProgress({ batchIndex: index + 1, total: batches.length, startRow, endRow, imported, retrying: retrying && index === startIndex })
      try {
        await executeDmlOp(bridge, connection, schema, table, { kind: 'insert', rows: batches[index] }, isCurrent)
      } catch (reason) {
        const effect = (reason as { effect?: 'none' | 'unknown' })?.effect === 'unknown' ? 'unknown' : 'none'
        const message = errorText(reason, '导入失败。')
        finish({
          imported, total: totalRows, committedBatches,
          failure: { batchIndex: index, total: batches.length, message, effect, signature },
          retriedBatch, elapsedMs: Date.now() - startedAtRef.current, finishedAt: new Date(),
        }, 'failed')
        onImported(imported)
        return
      }
      imported += batches[index].length
      committedBatches = index + 1
    }
    finish({ imported, total: totalRows, committedBatches, retriedBatch, elapsedMs: Date.now() - startedAtRef.current, finishedAt: new Date() }, 'done')
    onImported(imported)
  }

  const begin = (fromRetry: boolean) => runDmlSubmission(importing, async () => {
    const signature = signatureOf()
    const failure = outcome?.failure
    if (fromRetry) {
      if (phase !== 'failed' || !failure || failure.effect !== 'none' || failure.signature !== signature) return
    } else {
      if (phase !== 'ready' || !meta || meta.token !== latestSelection.current || meta.reading) return
      if (!prepared.rows.length || prepared.error || (precheck?.totalErrors ?? 0) > 0 || error) return
    }
    setError(''); setSavedNote(''); setCancelRequested(false); cancelRef.current = false
    if (!fromRetry) startedAtRef.current = Date.now()
    setProgress(undefined)
    setPhase('running')
    let gate: { ok: true } | { ok: false; reason: string }
    try {
      gate = await ensure()
    } catch (reason) {
      gate = { ok: false, reason: errorText(reason, '无法开启维护模式。') }
    }
    if (!alive.current) return
    if (!gate.ok) {
      setError(gate.reason)
      setPhase(fromRetry ? 'failed' : 'ready')
      return
    }
    if (fromRetry && failure) await runBatches(failure.batchIndex, outcome!.imported, outcome!.committedBatches, true, signature)
    else await runBatches(0, 0, 0, false, signature)
  })

  const cancelRunning = () => {
    cancelRef.current = true
    setCancelRequested(true)
  }

  const saveRemaining = () => {
    if (!parsed || !encoding || !outcome || !meta) return
    try {
      const bytes = remainingCsvBytes(parsed, outcome.imported, encoding)
      const fileName = remainingCsvName(meta.name)
      const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'text/csv' }))
      const link = document.createElement('a')
      link.href = url; link.download = fileName
      document.body.appendChild(link); link.click(); link.remove()
      URL.revokeObjectURL(url)
      setSavedNote(`${fileName} · 剩余 ${formatCount(outcome.total - outcome.imported)} 行 · 保持 ${CSV_ENCODING_LABEL[encoding]} 编码`)
    } catch (reason) {
      setError(errorText(reason, '另存剩余行失败。'))
    }
  }

  const remainingRows = outcome ? Math.max(0, outcome.total - outcome.imported) : 0
  const retryable = phase === 'failed' && outcome?.failure?.effect === 'none' && outcome.failure.signature === signatureOf()

  const leadText = phase === 'ready'
    ? (precheck && precheck.totalErrors > 0 ? '修正源文件后重新选择' : '每批一个事务')
    : phase === 'running' ? '每批独立提交'
      : phase === 'done' ? `完成于 ${outcome ? formatClock(outcome.finishedAt) : ''}`
        : `已提交 ${outcome?.committedBatches ?? 0} 批 · ${formatCount(outcome?.imported ?? 0)} 行`

  const footer = phase === 'ready' ? <>
    <span className={`db-dialog-lead${precheck && precheck.totalErrors > 0 ? ' is-err' : ''}`}>{leadText}</span>
    <Button disabled={running} onClick={onClose}>取消</Button>
    <Button variant="primary" disabled={running || !!error || !meta || meta.reading || !parsed || !!prepared.error || (precheck?.totalErrors ?? 0) > 0 || totalRows === 0} onClick={() => void begin(false)}>开始导入</Button>
  </> : phase === 'running' ? <>
    <span className="db-dialog-lead">{leadText}</span>
    <Button disabled={cancelRequested} onClick={cancelRunning}>{cancelRequested ? '正在取消…' : '取消导入'}</Button>
  </> : phase === 'failed' ? <>
    <span className="db-dialog-lead">{leadText}</span>
    <Button onClick={onClose}>关闭</Button>
    <Button disabled={remainingRows === 0} onClick={saveRemaining}>另存剩余行（{formatCount(remainingRows)} 行）</Button>
    <Button variant="primary" disabled={!retryable} onClick={() => void begin(true)}>重试本批</Button>
  </> : phase === 'stopped' ? <>
    <span className="db-dialog-lead">{leadText}</span>
    <Button onClick={onClose}>关闭</Button>
    <Button disabled={remainingRows === 0} onClick={saveRemaining}>另存剩余行（{formatCount(remainingRows)} 行）</Button>
  </> : <>
    <span className="db-dialog-lead is-ok">{leadText}</span>
    <Button variant="primary" onClick={onClose}>完成</Button>
  </>

  const mappedColumns = parsed ? parsed.header.map((_, index) => mapping[index] ? columns.find(column => column.name === mapping[index]) : undefined) : []
  const picked = meta && meta.token === latestSelection.current
  const encodingSelectValue = encodingChoice
  const fileCard = <div className="db-iop-card">
    <div className="db-iop-file">
      <FileText size={15} aria-hidden="true" />
      <div className="db-iop-file-meta">
        <span className="db-iop-file-name">{meta ? meta.name : '尚未选择文件'}</span>
        {meta && <span className="db-iop-file-sub">
          {formatByteSize(meta.size)}
          {parsed ? ` · ${formatCount(parsed.rows.length)} 行` : ''}
          {meta.reading ? ' · 读取中…' : ''}
        </span>}
      </div>
      <label className={`db-iop-pick${running ? ' is-disabled' : ''}`}>
        选择 CSV 文件…
        <input type="file" accept=".csv,text/csv" aria-label="选择 CSV 文件" disabled={running} onChange={event => { const next = event.target.files?.[0]; event.target.value = ''; void chooseFile(next) }} />
      </label>
    </div>
  </div>

  return <DialogFrame
    title="导入 CSV"
    ariaLabel={`导入 CSV 到 ${table}`}
    context={`${connection.name} / ${schema} / ${table}`}
    close={onClose}
    busy={running}
    size="form"
    className="db-csv-dialog"
    footer={footer}
  >
    {phase === 'ready' && <>
      {fileCard}
      <label className="db-iop-field"><span>编码</span>
        <select value={encodingSelectValue} disabled={running || !picked || !bytesRef.current} aria-label="CSV 编码" onChange={event => changeEncoding(event.target.value as CsvEncodingChoice)}>
          {CSV_ENCODING_OPTIONS.map(option => <option key={option.value} value={option.value}>
            {option.value === 'auto' ? (encoding ? `自动（${CSV_ENCODING_LABEL[encoding]}）` : '自动') : option.label}
          </option>)}
        </select>
      </label>
      <label className="db-iop-field"><span>分隔符</span>
        <select value={delimiter} disabled={running || !raw} aria-label="CSV 分隔符" onChange={event => changeDelimiter(event.target.value as '' | CsvDelimiter)}>
          <option value="">自动{parsed ? `（${delimiterLabel(parsed.delimiter)}）` : ''}</option>
          <option value=",">逗号 ,</option>
          <option value=";">分号 ;</option>
          <option value={'\t'}>制表符 Tab</option>
        </select>
      </label>
      {warning && <p className="db-iop-warn" role="status">{warning}</p>}
      {error && <ResourceError message={error} />}
      {precheck && (precheck.totalErrors > 0
        ? <div className="db-iop-precheck is-err">
            <div className="db-iop-precheck-head">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>预检未通过 · {formatCount(precheck.totalErrors)} 条错误</span>
              {precheck.totalErrors > precheck.errors.length && <span className="db-iop-precheck-side">仅显示前 {precheck.errors.length} 条</span>}
            </div>
            <div className="db-iop-precheck-list">
              {precheck.errors.map((item, index) => <div className="db-iop-precheck-item" key={`${item.row}:${item.column}:${index}`} title={item.message}>
                <span className="db-iop-precheck-row">{item.row > 0 ? `第 ${item.row} 行` : '—'}</span>
                <span className="db-iop-precheck-col">{item.column || '—'}</span>
                <span className="db-iop-precheck-msg">{item.message}</span>
              </div>)}
            </div>
          </div>
        : <div className="db-iop-precheck is-ok">
            <div className="db-iop-precheck-head">
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>预检通过 · {formatCount(precheck.rowCount)} 行 · 0 个错误</span>
              <span className="db-iop-precheck-side">{batches.length} 批 · 每批 {batchSize} 行</span>
            </div>
          </div>)}
      {parsed && <div className="db-iop-card db-csv-map-card">
        <div className="db-iop-card-head">
          <span>列映射 <span className="db-iop-card-cnt">{mappedCount} / {parsed.header.length}</span></span>
          <label className="db-iop-check db-csv-null">
            <input type="checkbox" checked={emptyAsNull} onChange={event => setEmptyAsNull(event.target.checked)} />
            空单元格按 NULL
          </label>
        </div>
        <div className="db-csv-map-scroll">
          <table className="db-csv-map-table">
            <tbody>
              {parsed.header.map((header, index) => <tr key={`${header}:${index}`}>
                <td title={header}>{header}</td>
                <td>
                  <select
                    value={mapping[index] === undefined ? '' : (mapping[index] || '__ignore__')}
                    aria-label={`${header} 的目标字段`}
                    onChange={event => {
                      const next = [...mapping]
                      const value = event.target.value
                      next[index] = value === '' || value === '__ignore__' ? null : value
                      setMapping(next)
                    }}
                  >
                    {mapping[index] === undefined && <option value="" disabled>请选择…</option>}
                    <option value="__ignore__">忽略此列</option>
                    {columns.map(column => {
                      const used = mapping.includes(column.name) && mapping[index] !== column.name
                      return <option key={column.name} value={column.name} disabled={column.allowed === false || used}>
                        {column.name}{column.required ? ' · 必填' : ''}{column.allowed === false ? '（不可写）' : ''}
                      </option>
                    })}
                  </select>
                </td>
                <td>{mappedColumns[index]?.required ? <span className="db-iop-badge is-warn">必填</span> : null}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </div>}
      {parsed && prepared.error && <ResourceError message={prepared.error} />}
      {parsed && !precheck?.totalErrors && !prepared.error && parsed.rows.length > 0 && <div className="db-iop-card db-csv-preview">
        <div className="db-iop-card-head"><span>前 {PREVIEW_ROWS} 行预览</span></div>
        <div className="db-csv-preview-scroll">
          <table className="db-csv-preview-table">
            <thead><tr>{parsed.header.map((header, index) => <th key={`${header}:${index}`} title={header}>{header}</th>)}</tr></thead>
            <tbody>
              {parsed.rows.slice(0, PREVIEW_ROWS).map((row, rowIndex) => <tr key={rowIndex}>
                {parsed.header.map((_, cellIndex) => <td key={cellIndex} title={row[cellIndex] ?? ''}>{row[cellIndex] ?? ''}</td>)}
              </tr>)}
            </tbody>
          </table>
        </div>
      </div>}
    </>}

    {phase === 'running' && <div className="db-iop-run">
      <div className="db-iop-run-top">
        <LoaderCircle size={14} className="db-spin" aria-hidden="true" />
        <span>{progress
          ? `${progress.retrying ? '正在重试第' : '正在导入 · 第'} ${progress.batchIndex} / ${progress.total} 批（第 ${progress.startRow}–${progress.endRow} 行）`
          : (cancelRequested ? '正在取消…' : '正在开启维护…')}</span>
        <span className="db-iop-run-time">{formatCount(progress?.imported ?? 0)} / {formatCount(totalRows)} 行</span>
      </div>
      {progress
        ? <div className="db-iop-progress"><i style={{ width: `${Math.max(2, Math.min(99, Math.round(((progress.batchIndex - 1) + 0.5) / progress.total * 100)))}%` }} /></div>
        : <div className="db-iop-progress is-indeterminate"><i /></div>}
    </div>}

    {phase === 'failed' && outcome?.failure && (() => {
      const failure = outcome.failure
      const unknown = failure.effect === 'unknown'
      const startRow = failure.batchIndex * batchSize + 1
      const endRow = Math.min((failure.batchIndex + 1) * batchSize, outcome.total)
      return <>
        <div className="db-iop-run">
          <div className="db-iop-run-top">
            <span className="db-iop-badge is-err">失败</span>
            <span>第 {failure.batchIndex + 1} / {failure.total} 批</span>
            <span className="db-iop-run-time">已提交 {outcome.committedBatches} 批 · {formatCount(outcome.imported)} 行</span>
          </div>
          <div className="db-iop-progress"><i className="is-err" style={{ width: `${Math.round(outcome.committedBatches / failure.total * 100)}%` }} /></div>
        </div>
        <p className="db-iop-run-sub db-csv-fail-msg">
          <b>{failure.message}</b><br />
          {unknown
            ? `第 ${failure.batchIndex + 1} 批结果未知，请刷新核对，不要直接重试。`
            : `第 ${failure.batchIndex + 1} 批已回滚，已提交的 ${outcome.committedBatches} 批（${formatCount(outcome.imported)} 行）保留。`}
        </p>
        {!unknown && <p className="db-iop-warn">{isDuplicateFailure(failure.message)
          ? `修正第 ${startRow}–${endRow} 行的重复键后可重试本批。`
          : `修正第 ${startRow}–${endRow} 行后可重试本批。`}</p>}
        {error && <ResourceError message={error} />}
        {savedNote && <p className="db-iop-ok-note" role="status">已另存 {savedNote}</p>}
      </>
    })()}

    {phase === 'stopped' && outcome && <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <AlertTriangle size={14} className="is-warn" aria-hidden="true" />
          <span className="is-warn">已停止</span>
          <span className="db-iop-run-time">已提交 {outcome.committedBatches} 批 · {formatCount(outcome.imported)} 行</span>
        </div>
        <div className="db-iop-progress"><i style={{ width: `${Math.max(2, Math.min(100, Math.round(outcome.committedBatches / Math.max(1, batches.length) * 100)))}%` }} /></div>
        <span className="db-iop-run-sub">剩余 {formatCount(remainingRows)} 行未导入。</span>
      </div>
      {error && <ResourceError message={error} />}
      {savedNote && <p className="db-iop-ok-note" role="status">已另存 {savedNote}</p>}
    </>}

    {phase === 'done' && outcome && <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <CheckCircle2 size={14} className="is-ok" aria-hidden="true" />
          <span className="is-ok">导入完成</span>
          <span className="db-iop-run-file">{meta?.name}</span>
          <span className="db-iop-run-time">{formatDuration(outcome.elapsedMs)}</span>
        </div>
        <div className="db-iop-progress"><i style={{ width: '100%' }} /></div>
        <span className="db-iop-run-sub">
          {outcome.committedBatches} / {batches.length} 批已提交 · 共 {formatCount(outcome.imported)} 行
          {outcome.retriedBatch !== undefined ? ` · 第 ${outcome.retriedBatch + 1} 批重试后成功` : ''}
        </span>
      </div>
      <div className="db-iop-stats">
        <div className="db-iop-stat"><span>已写入行</span><b>{formatCount(outcome.imported)}</b></div>
        <div className="db-iop-stat is-read"><span>提交批次</span><b>{outcome.committedBatches}</b></div>
        <div className="db-iop-stat is-write"><span>失败批次</span><b>0</b></div>
        <div className="db-iop-stat is-ddl"><span>每批行数</span><b>{batchSize}</b></div>
      </div>
    </>}
  </DialogFrame>
}