import { useState } from 'react'
import { ArrowRight, Pencil } from 'lucide-react'
import { normalizeEnvironment, type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import { structureStatusLabel } from '../shared/structure-outcome.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { tableCommentValueError } from './table-structure-draft.ts'
import { useTableMaintenanceDialog } from './table-maintenance-dialog.ts'

/** 修改表注释：先校验内容并由服务端生成 COMMENT 语句，确认后执行。 */
export function TableCommentDialog({ connection, schema, table, comment, bridge, onClose, onSaved }: {
  connection: Connection
  schema: string
  table: string
  comment: string
  bridge: WorkspaceBridge
  onClose(): void
  onSaved(nextComment: string): void
}) {
  const environment = normalizeEnvironment(connection.environment)
  const [value, setValue] = useState(comment)
  const { loading, ready, busy, halted, error, setError, outcome, preview, sqlText, runPreview, execute, close, backToEdit } = useTableMaintenanceDialog({
    bridge, connection, schema, table,
    unsupportedMessage: '当前连接不支持修改表注释。',
    previewErrorFallback: '无法生成注释修改语句',
    executeErrorFallback: '修改表注释失败',
    clearPreviewOnFailure: true,
    onClose,
    onSuccess: () => onSaved(value),
  })

  const validationError = tableCommentValueError(value)
  const unchanged = value === comment
  const canPreview = ready && !busy && !loading && !halted && !validationError && !unchanged
  const canSubmit = !busy && !halted && !!preview?.id
  const previewNow = () => void runPreview([{ kind: 'comment', comment: value }], canPreview)
  const executeNow = () => void execute(false)
  const environmentBadge = environment === 'unset' ? '未设置' : environment.toUpperCase()
  const dialectLabel = dialectCapabilities(connection.dialect).displayName || connection.dialect

  const footer = <>
    {preview
      ? <>
        <button type="button" className="db-btn" disabled={busy} onClick={backToEdit}>返回编辑</button>
        <button type="button" className="db-primary" disabled={!canSubmit} onClick={executeNow}>
          {busy ? '正在保存…' : '确认修改'}
        </button>
      </>
      : <>
        <button type="button" className="db-btn" disabled={busy} onClick={close}>{halted ? '关闭' : '取消'}</button>
        {halted
          ? <button type="button" className="db-primary" disabled>确认修改</button>
          : <button type="button" className="db-primary" disabled={!canPreview} onClick={previewNow}>
            {busy ? '正在生成…' : '预览修改'}
          </button>}
      </>}
  </>

  return <DialogFrame
    title="修改表注释"
    ariaLabel="修改表注释"
    closeLabel="关闭修改表注释"
    close={close}
    busy={busy}
    size="form"
    className="db-comment-dialog"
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
    <div className="db-comment-body">
      {error && <ResourceError message={error}/>}
      {outcome && <div className="db-comment-outcome" role="status">
        <strong>{structureStatusLabel(outcome.status)}</strong>
        {outcome.message && <span> · {outcome.message}</span>}
      </div>}
      {!outcome && !preview && !halted && <label className="db-comment-field">
        <span>表注释</span>
        <textarea aria-label="表注释" value={value} rows={4} disabled={busy}
          onChange={event => { setValue(event.target.value); setError('') }}/>
      </label>}
      {!outcome && !preview && !halted && validationError && <p className="db-comment-error" role="alert">{validationError}</p>}
      {preview && <>
        <div className="db-comment-summary">
          <div>
            <span>原注释</span>
            <p className={comment ? undefined : 'is-empty'}>{comment || '无注释'}</p>
          </div>
          <ArrowRight size={14} strokeWidth={1.8} aria-hidden="true"/>
          <div>
            <span>新注释</span>
            <p className={value ? undefined : 'is-empty'}>{value || '清空注释'}</p>
          </div>
        </div>
        <div className="db-comment-sql">
          <span>将执行</span>
          {sqlText
            ? <pre>{sqlText}</pre>
            : <p className="db-comment-sql-pending">未获取到注释修改语句。</p>}
        </div>
      </>}
    </div>
  </DialogFrame>
}