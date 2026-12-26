import { useState } from 'react'
import { AlertTriangle, Trash2 } from 'lucide-react'
import { normalizeEnvironment, type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import { structureStatusLabel } from '../shared/structure-outcome.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { useTableMaintenanceDialog } from './table-maintenance-dialog.ts'

/** 删除表高风险确认：先由服务端生成 DROP TABLE 预览，输入完整表名后才允许执行。 */
export function DropTableDialog({ connection, schema, table, rowCount, bridge, onClose, onDeleted }: {
  connection: Connection
  schema: string
  table: string
  rowCount?: unknown
  bridge: WorkspaceBridge
  onClose(): void
  onDeleted(tableName: string): void
}) {
  const environment = normalizeEnvironment(connection.environment)
  const [typed, setTyped] = useState('')
  const { loading, busy, halted, error, outcome, preview, sqlText, execute, close } = useTableMaintenanceDialog({
    bridge, connection, schema, table,
    unsupportedMessage: '当前连接不支持删除表。',
    previewOnOpen: () => [{ kind: 'dropTable' }],
    resetPreviewOnOpen: true,
    previewErrorFallback: '无法生成删除语句',
    executeErrorFallback: '删除表失败',
    clearPreviewOnFailure: false,
    onClose,
    onSuccess: () => onDeleted(table),
  })
  const rowText = rowCount != null && rowCount !== '' ? String(rowCount).trim() : ''
  const rowNumber = rowText ? Number(rowText.replace(/,/g, '')) : Number.NaN
  const rowsKnown = rowText !== '' && Number.isFinite(rowNumber)
  const rowsEmpty = rowsKnown && rowNumber === 0
  const canSubmit = !busy && !loading && !halted && !!preview?.id && typed === table
  const environmentBadge = environment === 'unset' ? '未设置' : environment.toUpperCase()
  const dialectLabel = dialectCapabilities(connection.dialect).displayName || connection.dialect

  const footer = <>
    <button type="button" className="db-btn" disabled={busy} onClick={close}>取消</button>
    <button type="button" className="db-danger-button" disabled={!canSubmit} onClick={() => void execute(typed !== table, { targetName: typed })}>
      {busy ? '正在删除…' : '删除表'}
    </button>
  </>

  return <DialogFrame
    title="删除表"
    ariaLabel="删除表"
    closeLabel="关闭删除表确认"
    close={close}
    busy={busy}
    size="form"
    className="db-drop-dialog"
    icon={<Trash2 size={16} aria-hidden="true"/>}
    iconTone="danger"
    badge={environmentBadge}
    context={<>{connection.name} · {schema}.{table} · {dialectLabel}</>}
    footer={footer}
  >
    <div className="db-drop-body">
      {error && <ResourceError message={error}/>}
      {outcome && <div className="db-drop-outcome" role="status">
        <strong>{structureStatusLabel(outcome.status)}</strong>
        {outcome.message && <span> · {outcome.message}</span>}
      </div>}
      <div className="db-drop-warn">
        <AlertTriangle size={15} strokeWidth={1.8} aria-hidden="true"/>
        <p>{rowsEmpty
          ? <>将删除空表 <code>{schema}.{table}</code>，表结构和数据无法撤销。</>
          : rowsKnown
            ? <>将删除表 <code>{schema}.{table}</code> 及其全部 <strong>{rowText}</strong> 行数据，表结构和数据无法撤销。</>
            : <>将删除表 <code>{schema}.{table}</code>，表结构和数据无法撤销。</>}</p>
      </div>
      <div className="db-drop-sql">
        <span>将执行</span>
        {loading
          ? <p className="db-drop-sql-pending" role="status">正在生成删除语句…</p>
          : sqlText
            ? <pre>{sqlText}</pre>
            : <p className="db-drop-sql-pending">未获取到删除语句。</p>}
      </div>
      <label className="db-drop-confirm">
        <span>输入表名 <code>{table}</code> 以确认</span>
        <input aria-label={`输入表名 ${table} 以确认`} value={typed} disabled={busy}
          autoComplete="off" spellCheck={false} placeholder={table}
          onChange={event => setTyped(event.target.value)}/>
      </label>
    </div>
  </DialogFrame>
}