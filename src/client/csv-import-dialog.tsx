import { useMemo, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import { CSV_MAX_BYTES, CsvError, parseCsv, type CsvDelimiter, type CsvTable } from '../shared/csv.ts'
import {
  CSV_IMPORT_BATCH_SIZE, autoMapColumns, buildCsvImportRows, chunkRows,
  type CsvImportColumn, type CsvMapping,
} from './csv-import.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { executeDmlOp, runDmlSubmission } from './execute-dml.ts'

type Phase = 'ready' | 'running' | 'done'
type Failure = { batch: number; total: number; message: string; effect: 'none' | 'unknown' }
type Outcome = { imported: number; total: number; failure?: Failure }

const PREVIEW_ROWS = 10
const DELIMITERS: { value: '' | CsvDelimiter; label: string }[] = [
  { value: '', label: '自动识别' },
  { value: ',', label: '逗号 ,' },
  { value: '\t', label: '制表符 Tab' },
  { value: ';', label: '分号 ;' },
]

export function CsvImportDialog({
  bridge, connection, schema, table, columns, batchSize = CSV_IMPORT_BATCH_SIZE, ensure, isCurrent, onClose, onImported,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  table: string
  columns: CsvImportColumn[]
  batchSize?: number
  ensure(): Promise<{ ok: boolean; reason: string }>
  isCurrent(): boolean
  onClose(): void
  onImported(imported: number): void
}) {
  const [selection, setSelection] = useState<{ name: string; token: symbol; reading: boolean }>()
  const latestSelection = useRef<symbol>()
  const importing = useRef(false)
  const [raw, setRaw] = useState('')
  const [delimiter, setDelimiter] = useState<'' | CsvDelimiter>('')
  const [parsed, setParsed] = useState<CsvTable>()
  const [mapping, setMapping] = useState<CsvMapping>([])
  const [emptyAsNull, setEmptyAsNull] = useState(true)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [phase, setPhase] = useState<Phase>('ready')
  const [progress, setProgress] = useState({ batch: 0, total: 0 })
  const [outcome, setOutcome] = useState<Outcome>()

  const rebuild = (text: string, nextDelimiter: '' | CsvDelimiter, nextWarning = '') => {
    setRaw(text)
    setError('')
    setWarning(nextWarning)
    setOutcome(undefined)
    setPhase('ready')
    try {
      const next = parseCsv(text, nextDelimiter ? { delimiter: nextDelimiter } : {})
      setParsed(next)
      setMapping(autoMapColumns(next.header, columns))
    } catch (reason) {
      setParsed(undefined)
      setMapping([])
      setError(reason instanceof CsvError ? reason.message : reason instanceof Error ? reason.message : '无法解析 CSV。')
    }
  }

  const pick = async (file: File | undefined) => {
    if (!file || importing.current) return
    const token = Symbol()
    latestSelection.current = token
    setParsed(undefined)
    setRaw('')
    setWarning('')
    setMapping([])
    setPhase('ready')
    setOutcome(undefined)
    setError('')
    if (file.size > CSV_MAX_BYTES) {
      setSelection({ name: file.name, token, reading: false })
      setError(`文件超过 ${CSV_MAX_BYTES / 1024 / 1024} MiB 上限，请拆分后再导入。`)
      return
    }
    setSelection({ name: file.name, token, reading: true })
    try {
      const text = await file.text()
      if (latestSelection.current !== token) return
      const warning = text.includes('\uFFFD') ? '文件里出现无法解码的字符，可能不是 UTF-8；请另存为 UTF-8 后重试。' : ''
      rebuild(text, delimiter, warning)
    } catch (reason) {
      if (latestSelection.current === token) setError(reason instanceof Error ? reason.message : '无法读取 CSV 文件。')
    } finally {
      if (latestSelection.current === token) setSelection({ name: file.name, token, reading: false })
    }
  }

  const changeDelimiter = (next: '' | CsvDelimiter) => {
    if (importing.current || selection?.token !== latestSelection.current || selection?.reading) return
    setDelimiter(next)
    if (raw) rebuild(raw, next)
  }

  const prepared = useMemo(() => {
    if (!parsed) return { rows: [], error: '请先选择 CSV 文件。' }
    return buildCsvImportRows(parsed, mapping, columns, { emptyAsNull })
  }, [parsed, mapping, columns, emptyAsNull])
  const batches = useMemo(() => chunkRows(prepared.rows, batchSize), [prepared.rows, batchSize])
  const mapped = mapping.filter((target): target is string => !!target)
  const start = () => runDmlSubmission(importing, async () => {
    if (phase !== 'ready' || selection?.token !== latestSelection.current
      || selection?.reading || !prepared.rows.length || prepared.error) return
    setError('')
    setPhase('running')
    setProgress({ batch: 0, total: batches.length })
    setOutcome(undefined)
    let gate
    try {
      gate = await ensure()
    } catch (reason) {
      gate = { ok: false, reason: reason instanceof Error ? reason.message : '无法开启维护。' }
    }
    if (!gate.ok) {
      setError(gate.reason)
      setPhase('ready')
      return
    }
    let imported = 0
    for (let index = 0; index < batches.length; index += 1) {
      setProgress({ batch: index + 1, total: batches.length })
      try {
        await executeDmlOp(bridge, connection, schema, table, { kind: 'insert', rows: batches[index] }, isCurrent)
        imported += batches[index].length
      } catch (reason) {
        const effect = (reason as { effect?: 'none' | 'unknown' })?.effect ?? 'none'
        const message = reason instanceof Error ? reason.message : '导入失败。'
        setOutcome({ imported, total: prepared.rows.length, failure: { batch: index + 1, total: batches.length, message, effect } })
        setPhase('done')
        onImported(imported)
        return
      }
    }
    setOutcome({ imported, total: prepared.rows.length })
    setPhase('done')
    onImported(imported)
  })

  const busy = phase === 'running'
  const close = () => { if (!importing.current) onClose() }
  const footer = phase === 'done'
    ? <Button variant="primary" onClick={close}>关闭</Button>
    : <>
      <Button disabled={busy} onClick={close}>取消</Button>
      <Button variant="primary" disabled={busy || selection?.reading || !prepared.rows.length || !!prepared.error} onClick={() => void start()}>
        {busy ? (progress.batch ? `正在导入 ${progress.batch}/${progress.total} 批…` : '正在开启维护…') : '开始导入'}
      </Button>
    </>
  return <DialogFrame title="导入 CSV" size="wide" close={close} busy={busy} context={`${schema}.${table}`} footer={footer}>
    <div className="db-csv-pick">
      <label className="db-csv-file">
        <span>CSV 文件</span>
        <input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => void pick(event.target.files?.[0])} />
      </label>
      <label className="db-csv-delimiter">分隔符
        <select value={delimiter} disabled={busy || !raw} onChange={event => changeDelimiter(event.target.value as '' | CsvDelimiter)}>
          {DELIMITERS.map(item => <option key={item.value || 'auto'} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <label className="db-csv-null"><input type="checkbox" checked={emptyAsNull} disabled={busy} onChange={event => { if (!importing.current) setEmptyAsNull(event.target.checked) }} />空单元格按 NULL</label>
    </div>
    {selection && <p className="db-info-note">{selection.name}{selection.reading ? ' · 正在读取…' : parsed ? ` · ${parsed.rows.length} 行 · ${batches.length} 批（每批最多 ${batchSize} 行）` : ''}</p>}
    {error && <ResourceError message={error}/>}
    {warning && <p className="db-warning-note">{warning}</p>}
    {parsed && <div className="db-csv-map">
      <table className="db-grid"><thead><tr><th>CSV 列</th><th>目标字段</th></tr></thead><tbody>
        {parsed.header.map((name, index) => <tr key={`${index}:${name}`}>
          <td title={name}>{name || <span className="db-muted">（空列名）</span>}</td>
          <td><select value={mapping[index] === undefined ? '' : mapping[index] === null ? 'ignore' : `column:${mapping[index]}`} disabled={busy} onChange={event => {
            if (importing.current) return
            const value = event.target.value
            if (value) setMapping(old => old.map((target, position) => position === index ? (value === 'ignore' ? null : value.slice('column:'.length)) : target))
          }}>
            {mapping[index] === undefined && <option value="" disabled>选择目标字段</option>}
            <option value="ignore">忽略</option>
            {columns.map(column => <option key={column.name} value={`column:${column.name}`} disabled={column.allowed === false}>{column.name}{column.allowed === false ? '（不可写）' : ''}</option>)}
          </select></td>
        </tr>)}
      </tbody></table>
    </div>}
    {parsed && !prepared.error && <div className="db-csv-preview">
      <p className="db-info-note">前 {Math.min(PREVIEW_ROWS, prepared.rows.length)} 行预览 · 已映射 {mapped.length} 列</p>
      <div className="db-grid-scroll"><table className="db-grid"><thead><tr>{mapped.map(name => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>{prepared.rows.slice(0, PREVIEW_ROWS).map((row, index) => <tr key={index}>{mapped.map(name => <td key={name}>{row[name] === null ? <span className="db-muted">NULL</span> : row[name]}</td>)}</tr>)}</tbody></table></div>
    </div>}
    {parsed && prepared.error && <ResourceError message={prepared.error}/>}
    {prepared.rows.length > 0 && !prepared.error && <p className="db-info-note">每批一个事务、一次确认；批次之间不原子，失败即停，已提交的批次会保留。</p>}
    {busy && progress.batch > 0 && <p className="db-info-note" role="status">正在导入第 {progress.batch}/{progress.total} 批…</p>}
    {outcome && <div className={outcome.failure ? 'db-warning-note' : 'db-info-note'} role="status">
      {outcome.failure
        ? <>已提交 {outcome.imported}/{outcome.total} 行；第 {outcome.failure.batch}/{outcome.failure.total} 批失败：{outcome.failure.message}
          {outcome.failure.effect === 'unknown' ? ' 本批结果未知，请刷新核对，不要直接重试。' : outcome.imported > 0
            ? ` 请只把失败行及之后的数据另存为 CSV 再导入，避免重复已提交的 ${outcome.imported} 行。`
            : ' 请修正数据后重试。'}</>
        : <>已导入 {outcome.imported} 行。</>}
    </div>}
  </DialogFrame>
}
