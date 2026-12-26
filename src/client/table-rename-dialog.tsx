import { useState } from 'react'
import { ArrowRight, Pencil } from 'lucide-react'
import { normalizeEnvironment, type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import { structureStatusLabel } from '../shared/structure-outcome.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { renameTableNameError } from './table-structure-draft.ts'
import { useTableMaintenanceDialog } from './table-maintenance-dialog.ts'

/** 重命名表：先校验新表名并由服务端生成 RENAME 语句，确认后执行。 */
export function RenameTableDialog({ connection, schema, table, existingTableNames, bridge, onClose, onRenamed }: {
  connection: Connection
  schema: string
  table: string
  existingTableNames?: readonly string[]
  bridge: WorkspaceBridge
  onClose(): void
  onRenamed(nextName: string): void
}) {
  const environment = normalizeEnvironment(connection.environment)
  const [nextName, setNextName] = useState('')
  const [touched, setTouched] = useState(false)
  const nameError = renameTableNameError(table, nextName, existingTableNames)
  const targetName = nextName.trim()
  const { loading, ready, busy, halted, error, setError, outcome, preview, sqlText, runPreview, execute, close, backToEdit } = useTableMaintenanceDialog({
    bridge, connection, schema, table,
    unsupportedMessage: '当前连接不支持重命名表。',
    previewErrorFallback: '无法生成重命名语句',
    executeErrorFallback: '重命名表失败',
    clearPreviewOnFailure: true,
    onClose,
    onSuccess: () => onRenamed(targetName),
  })
  const canPreview = ready && !busy && !loading && !halted && !nameError
  const canSubmit = !busy && !halted && !!preview?.id
  const previewNow = () => void runPreview([{ kind: 'renameTable', name: targetName }], canPreview)
  const executeNow = () => void execute(false, { targetName })
  const environmentBadge = environment === 'unset' ? '未设置' : environment.toUpperCase()
  const dialectLabel = dialectCapabilities(connection.dialect).displayName || connection.dialect
  const showNameError = (touched || nextName.length > 0) && !!nameError

  const footer = <>
    {preview
      ? <>
        <button type="button" className="db-btn" disabled={busy} onClick={backToEdit}>返回编辑</button>
        <button type="button" className="db-primary" disabled={!canSubmit} onClick={executeNow}>
          {busy ? '正在重命名…' : '确认重命名'}
        </button>
      </>
      : <>
        <button type="button" className="db-btn" disabled={busy} onClick={close}>{halted ? '关闭' : '取消'}</button>
        {halted
          ? <button type="button" className="db-primary" disabled>确认重命名</button>
          : <button type="button" className="db-primary" disabled={!canPreview} onClick={previewNow}>
            {busy ? '正在生成…' : '预览重命名'}
          </button>}
      </>}
  </>

  return <DialogFrame
    title="重命名表"
    ariaLabel="重命名表"
    closeLabel="关闭重命名表"
    close={close}
    busy={busy}
    size="form"
    className="db-rename-dialog"
    icon={<Pencil size={16} aria-hidden="true"/>}
    badge={environmentBadge}
    context={<>{connection.name} · {schema}.{table} · {dialectLabel}</>}
    footer={footer}
    onSubmit={event => {
      event.preventDefault()
      if (preview) executeNow()
      else previewNow()
    }}
  >
    <div className="db-rename-body">
      {error && <ResourceError message={error}/>}
      {outcome && <div className="db-rename-outcome" role="status">
        <strong>{structureStatusLabel(outcome.status)}</strong>
        {outcome.message && <span> · {outcome.message}</span>}
      </div>}
      {!outcome && !preview && !halted && <>
        <div className="db-rename-current">
          <span>当前表</span>
          <code title={`${schema}.${table}`}>{schema}.{table}</code>
        </div>
        <label className="db-rename-field">
          <span>新表名</span>
          <input aria-label="新表名" value={nextName} disabled={busy} autoComplete="off" spellCheck={false}
            onBlur={() => setTouched(true)}
            onChange={event => { setNextName(event.target.value); setError('') }}/>
        </label>
        {showNameError && <p className="db-rename-error" role="alert">{nameError}</p>}
      </>}
      {preview && <>
        <div className="db-rename-summary">
          <div>
            <span>当前表</span>
            <code title={`${schema}.${table}`}>{schema}.{table}</code>
          </div>
          <ArrowRight size={14} strokeWidth={1.8} aria-hidden="true"/>
          <div>
            <span>重命名为</span>
            <code title={`${schema}.${targetName}`}>{schema}.{targetName}</code>
          </div>
        </div>
        <div className="db-rename-sql">
          <span>将执行</span>
          {sqlText
            ? <pre>{sqlText}</pre>
            : <p className="db-rename-sql-pending">未获取到重命名语句。</p>}
        </div>
      </>}
    </div>
  </DialogFrame>
}