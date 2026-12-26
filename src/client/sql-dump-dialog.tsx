import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Download, LoaderCircle, Search } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import { SQL_DUMP_MAX_ROWS, type SqlDumpOptions } from '../shared/sql-dump.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { formatByteSize, formatClock, formatCount, formatDuration } from './sql-file-import.ts'
import { checkState, toggleIds } from './selection-model.ts'
import { SelectionCheckbox } from './workspace/parts/controls/selection-checkbox.tsx'
import {
  downloadDumpBlob, runSqlDump, type SqlDumpProgress, type SqlDumpResult, type SqlDumpTableItem,
} from './sql-dump-runner.ts'

type Phase = 'form' | 'running' | 'done' | 'failed'

export function SqlDumpDialog({ bridge, connection, schema, tables, initialSelection, onClose }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  tables: SqlDumpTableItem[]
  initialSelection?: string[]
  onClose(): void
}) {
  const isOracle = connection.dialect === 'oracle' || connection.dialect === 'oceanbase-oracle'
  const isSqlServer = connection.dialect === 'sqlserver'
  const ddlGenerated = connection.dialect === 'postgresql' || isSqlServer
  const available = useMemo(() => tables.filter(table => table.name), [tables])
  const [picked, setPicked] = useState<Set<string>>(() => new Set(
    (initialSelection?.length ? initialSelection : available.map(table => table.name)).filter(name => available.some(table => table.name === name)),
  ))
  const [query, setQuery] = useState('')
  const [data, setData] = useState(true)
  const [multiRow, setMultiRow] = useState(true)
  const [dropTable, setDropTable] = useState(true)
  const [skipLarge, setSkipLarge] = useState(true)
  const [phase, setPhase] = useState<Phase>('form')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<SqlDumpProgress>()
  const [result, setResult] = useState<SqlDumpResult>()
  const [elapsed, setElapsed] = useState(0)
  const abortRef = useRef<AbortController>()
  const disposed = useRef(false)
  const startedAt = useRef(0)
  useEffect(() => () => { disposed.current = true; abortRef.current?.abort() }, [])
  useEffect(() => {
    if (phase !== 'running') return
    const timer = setInterval(() => { if (!disposed.current) setElapsed(Date.now() - startedAt.current) }, 250)
    return () => clearInterval(timer)
  }, [phase])

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return keyword ? available.filter(table => table.name.toLowerCase().includes(keyword)) : available
  }, [available, query])
  const visiblePicked = visible.filter(table => picked.has(table.name)).length
  const visibleState = checkState(visiblePicked, visible.length)
  const visibleAll = visibleState === 'checked'
  const selected = available.filter(table => picked.has(table.name))
  const totalRows = selected.reduce((sum, table) => sum + (Number.isFinite(table.rows) ? Number(table.rows) : 0), 0)
  const knownBytes = selected.some(table => Number.isFinite(table.sizeBytes))
  const totalBytes = selected.reduce((sum, table) => sum + (Number.isFinite(table.sizeBytes) ? Number(table.sizeBytes) : 0), 0)
  const overLimit = selected.some(table => Number.isFinite(table.rows) && Number(table.rows) > SQL_DUMP_MAX_ROWS)

  const toggle = (name: string) => {
    if (phase !== 'form') return
    setPicked(previous => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }
  const toggleVisible = (checked: boolean) => {
    if (phase !== 'form') return
    setPicked(previous => toggleIds(previous, visible.map(table => table.name), checked))
  }

  const close = () => { if (phase !== 'running') onClose() }

  const start = async () => {
    if (!selected.length || phase === 'running') return
    const controller = new AbortController()
    abortRef.current = controller
    startedAt.current = Date.now()
    setError('')
    setResult(undefined)
    setProgress(undefined)
    setElapsed(0)
    setPhase('running')
    const options: SqlDumpOptions = { structure: true, data, multiRow: multiRow && !isOracle, dropTable, skipLarge }
    try {
      const output = await runSqlDump({
        bridge, connection, schema, tables: selected, options, signal: controller.signal,
        onProgress: next => { if (!disposed.current) setProgress(next) },
      })
      if (disposed.current) return
      setResult(output)
      setElapsed(Date.now() - startedAt.current)
      setPhase('done')
      downloadDumpBlob(output.blob, output.file)
    } catch (reason) {
      if (disposed.current) return
      setError(reason instanceof Error ? reason.message : '导出失败。')
      setElapsed(Date.now() - startedAt.current)
      setPhase('failed')
    } finally {
      if (abortRef.current === controller) abortRef.current = undefined
    }
  }

  const optionsBlock = <div className="db-iop-opts-col">
    <label className="db-iop-check"><input type="checkbox" checked={data} disabled={phase !== 'form'} onChange={event => setData(event.target.checked)} />导出数据</label>
    <label className={`db-iop-check${isOracle ? ' is-disabled' : ''}`}>
      <input type="checkbox" checked={isOracle ? false : multiRow} disabled={isOracle || phase !== 'form'} onChange={event => setMultiRow(event.target.checked)} />每条 INSERT 多行
      {isOracle && <span className="db-iop-tag">不适用</span>}
    </label>
    <label className="db-iop-check"><input type="checkbox" checked={dropTable} disabled={phase !== 'form'} onChange={event => setDropTable(event.target.checked)} />{isSqlServer ? 'DROP TABLE（存在时）' : 'DROP TABLE IF EXISTS'}</label>
    <label className="db-iop-check"><input type="checkbox" checked={skipLarge} disabled={phase !== 'form'} onChange={event => setSkipLarge(event.target.checked)} />跳过 &gt; 256 KiB 单值</label>
  </div>

  let body: ReactNode
  let footer: ReactNode
  if (phase === 'form') {
    body = <>
      <div className="db-iop-search">
        <Search size={14} aria-hidden="true" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索表名…" aria-label="搜索表名" />
      </div>
      <div className="db-iop-list is-scroll">
        <div className="db-iop-list-head">
          <label>
            <SelectionCheckbox checked={visibleAll} indeterminate={visibleState === 'mixed'} disabled={!visible.length} onChange={toggleVisible} />全选当前
          </label>
          <span>{visible.length} 张表</span>
        </div>
        {visible.map(table => <label className={`db-iop-item db-iop-pick-row${picked.has(table.name) ? '' : ' is-dim'}`} key={table.name}>
          <SelectionCheckbox checked={picked.has(table.name)} onChange={() => toggle(table.name)} />
          <span className="db-iop-item-main">
            <span className="db-iop-item-name">{table.name}</span>
            <span className="db-iop-item-meta">
              <span className="db-iop-badge">{ddlGenerated ? '生成 DDL' : '实际 DDL'}</span>
              {Number.isFinite(table.rows) ? `${formatCount(Number(table.rows))} 行` : ''}
              {Number.isFinite(table.rows) && Number.isFinite(table.sizeBytes) ? ' · ' : ''}
              {Number.isFinite(table.sizeBytes) ? formatByteSize(Number(table.sizeBytes)) : ''}
            </span>
          </span>
        </label>)}
        {!visible.length && <div className="db-iop-empty">{available.length ? '没有匹配的表。' : '当前没有可导出的表。'}</div>}
      </div>
      {optionsBlock}
      {overLimit && <p className="db-iop-warn">已选表中有超过 {formatCount(SQL_DUMP_MAX_ROWS)} 行的表；达到上限后会停止，并在文件头注明。</p>}
      <p className="db-iop-summary">已选 <b>{picked.size}</b> 张表 · 预计 <b>{formatCount(totalRows)}</b> 行{knownBytes ? <> · <b>{formatByteSize(totalBytes)}</b></> : null}</p>
    </>
    footer = <>
      <span className="db-iop-summary db-dialog-lead">{selected.length ? `结构${data ? ' + 数据' : ''}` : '请选择要导出的表'}</span>
      <Button onClick={close}>取消</Button>
      <Button variant="primary" disabled={!selected.length} onClick={() => void start()}>导出 {selected.length} 张表</Button>
    </>
  } else if (phase === 'running') {
    const percent = progress ? Math.max(4, Math.round((progress.tableIndex / Math.max(1, progress.tableCount)) * 100)) : 4
    body = <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <LoaderCircle size={14} className="db-spin" aria-hidden="true" />
          <span>正在导出 · {progress?.table ?? schema}</span>
          <span className="db-iop-run-time">已用 {formatDuration(elapsed)}</span>
        </div>
        <div className="db-iop-progress"><i style={{ width: `${percent}%` }} /></div>
      </div>
      <p className="db-iop-summary">已导出 {progress?.tableIndex ?? 0} / {selected.length} 张表 · {formatCount(progress?.rows ?? 0)} 行</p>
    </>
    footer = <>
      <span className="db-dialog-lead">最多 {formatCount(SQL_DUMP_MAX_ROWS)} 行 · 100 MiB</span>
      <Button onClick={() => abortRef.current?.abort()}>取消导出</Button>
    </>
  } else if (phase === 'done') {
    const output = result!
    body = <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <CheckCircle2 size={14} className="is-ok" aria-hidden="true" />
          <span className="is-ok">导出完成</span>
          <span className="db-iop-run-file" title={output.file}>{output.file}</span>
          <span className="db-iop-run-time">{formatDuration(elapsed)}</span>
        </div>
        <div className="db-iop-progress"><i style={{ width: '100%' }} /></div>
      </div>
      <p className="db-iop-ok-note">已生成 {output.file}，已保存到下载目录。</p>
      {output.truncated && <p className="db-iop-warn">达到 {output.truncated === 'rows' ? `${formatCount(SQL_DUMP_MAX_ROWS)} 行` : '100 MiB'} 上限，文件已在头注释中注明截断。</p>}
      <p className="db-iop-summary"><b>{output.tables}</b> 张表 · <b>{formatCount(output.rows)}</b> 行 · <b>{formatByteSize(output.bytes)}</b></p>
    </>
    footer = <>
      <span className="db-dialog-lead">完成于 {formatClock(new Date(startedAt.current + elapsed))}</span>
      <Button onClick={() => downloadDumpBlob(output.blob, output.file)}><Download size={13} aria-hidden="true" />下载</Button>
      <Button variant="primary" onClick={close}>完成</Button>
    </>
  } else {
    body = <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <AlertTriangle size={14} className="is-err" aria-hidden="true" />
          <span className="is-err">导出失败</span>
          <span className="db-iop-run-time">{formatDuration(elapsed)}</span>
        </div>
      </div>
      {error && <ResourceError message={error} />}
    </>
    footer = <>
      <span className="db-dialog-lead">未生成文件</span>
      <Button variant="primary" onClick={close}>关闭</Button>
    </>
  }

  return <DialogFrame
    title="导出 SQL"
    context={`${connection.name}${schema ? ` · ${schema}` : ''}`}
    size="form"
    className="db-dump-dialog"
    close={close}
    busy={phase === 'running'}
    footer={footer}
  >
    {body}
  </DialogFrame>
}