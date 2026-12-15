import { useEffect, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import { Button } from '../parts/controls/button.tsx'
import { FormField } from '../parts/controls/form-field.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { DbTable } from '../parts/layout/db-table.tsx'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'

export type DiscoveredDatasource = {
  id: string
  engine: 'mysql' | 'oracle'
  host: string
  port: number
  database: string
  username: string
  /** Nacos 配置里取到的密码（占位符已还原）；没有或还原失败时不返回。 */
  password?: string
  alias?: string
  evidence: { dataId: string; key: string; placeholders?: string[] }
}
type DiscoveryResult = {
  sources: DiscoveredDatasource[]
  skipped: { count: number; reasons: Record<string, number> }
  truncated: boolean
  scanned: number
}
const MAX_SHOWN = 50
const REASON_LABELS: Record<string, string> = {
  'placeholder-missing': '占位符缺失',
  'placeholder-depth': '占位符嵌套过深',
  'unsupported-url': '不支持的 JDBC URL',
  'document-too-large': '配置超过 1 MB',
  'read-failed': '读取失败',
  'no-content': '配置正文为空',
}
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

/** 只接受后端约定结构；字段缺失时按空结果处理，不把半截数据渲染成候选。 */
function parseResult(value: unknown): DiscoveryResult {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  if (!Array.isArray(record.sources)) throw new Error('发现服务返回了无效结果。')
  const skipped = record.skipped && typeof record.skipped === 'object' ? record.skipped as Record<string, unknown> : {}
  const reasons = skipped.reasons && typeof skipped.reasons === 'object' ? skipped.reasons as Record<string, number> : {}
  return {
    sources: (record.sources as DiscoveredDatasource[]).map(source => ({
      ...source,
      password: typeof source?.password === 'string' && source.password ? source.password : undefined,
    })),
    skipped: { count: Number(skipped.count) || 0, reasons },
    truncated: record.truncated === true,
    scanned: Number(record.scanned) || 0,
  }
}
function skippedText({ count, reasons }: DiscoveryResult['skipped']): string {
  const parts = Object.entries(reasons).map(([reason, number]) => `${REASON_LABELS[reason] || '其它原因'} ${number}`)
  return `跳过 ${count} 项${parts.length ? `（${parts.join('、')}）` : ''}。`
}

export function NacosDiscoveryDialog({ bridge, onPick, onClose }: {
  bridge: WorkspaceBridge
  onPick(source: DiscoveredDatasource): void
  onClose(): void
}) {
  const [connections, setConnections] = useState<Connection[]>()
  const [selectedId, setSelectedId] = useState('')
  const [namespaces, setNamespaces] = useState<{ id: string; label: string }[]>([])
  const [namespaceId, setNamespaceId] = useState('')
  const [group, setGroup] = useState('DEFAULT_GROUP')
  const [connectError, setConnectError] = useState('')
  const [namespaceError, setNamespaceError] = useState('')
  const [scanError, setScanError] = useState('')
  const [scanning, setScanning] = useState(false)
  const [result, setResult] = useState<DiscoveryResult>()
  const scanController = useRef<AbortController>()

  useEffect(() => {
    let cancelled = false
    if (!bridge.listWorkspace) { setConnectError('连接列表不可用，请在宿主工作台中打开此窗口。'); return }
    void bridge.listWorkspace()
      .then(snapshot => {
        if (cancelled) return
        const rows = (snapshot.connections || []).filter(item => item.dialect === 'nacos' && item.live)
        setConnections(rows)
        setSelectedId(current => rows.some(row => row.id === current) ? current : rows[0]?.id || '')
      })
      .catch(error => { if (!cancelled) setConnectError(errorText(error, '读取连接列表失败。')) })
    return () => { cancelled = true }
  }, [bridge])

  const selected = connections?.find(item => item.id === selectedId)
  useEffect(() => {
    if (!selected || !bridge.sourceRequest) return
    const controller = new AbortController()
    setNamespaces([])
    setNamespaceError('')
    setResult(undefined)
    setNamespaceId(selected.database || '')
    void bridge.sourceRequest(selected, 'nacos-request', { operation: 'nacos-namespaces' }, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        const items = value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : []
        const options = items.map(item => {
          const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
          return { id: typeof row.namespace === 'string' ? row.namespace : '', label: String(row.namespaceShowName || row.namespace || 'public') }
        })
        if (!options.some(option => option.id === '')) options.unshift({ id: '', label: 'public' })
        setNamespaces(options)
        setNamespaceId(current => options.some(option => option.id === current) ? current : options[0]?.id || '')
      })
      .catch(error => { if (!controller.signal.aborted) setNamespaceError(errorText(error, '读取 Namespace 失败。')) })
    return () => controller.abort()
  }, [bridge, selected])

  useEffect(() => () => scanController.current?.abort(), [])

  const scan = async () => {
    if (!selected || !bridge.sourceRequest || scanning) return
    scanController.current?.abort()
    const controller = new AbortController()
    scanController.current = controller
    setScanning(true); setScanError(''); setResult(undefined)
    try {
      const value = await bridge.sourceRequest(selected, 'nacos-request', { operation: 'nacos-datasource-discovery', namespaceId, group }, controller.signal)
      if (!controller.signal.aborted) setResult(parseResult(value))
    } catch (error) {
      if (!controller.signal.aborted) setScanError(errorText(error, '扫描失败，请稍后重试。'))
    } finally {
      if (!controller.signal.aborted) setScanning(false)
    }
  }

  const rows = result ? result.sources.slice(0, MAX_SHOWN) : []
  return <DialogFrame title="从 Nacos 发现数据源" ariaLabel="从 Nacos 发现数据源" close={onClose} busy={scanning} size="wide"
    footer={<><span className="db-muted">点选一行只预填表单（含配置里的用户名、密码），不会自动保存、连接或测试。</span><Button onClick={onClose}>取消</Button></>}>
    <div className="db-form-row">
      <FormField label="Nacos 连接">
        <select value={selectedId} disabled={!connections?.length || scanning} onChange={event => setSelectedId(event.target.value)}>
          {connections?.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
        </select>
      </FormField>
      <FormField label="Namespace">
        <select value={namespaceId} disabled={!namespaces.length || scanning} onChange={event => { setNamespaceId(event.target.value); setResult(undefined) }}>
          {namespaces.map(option => <option key={option.id || 'public'} value={option.id}>{option.label}</option>)}
        </select>
      </FormField>
    </div>
    <div className="db-form-row">
      <FormField label="Group"><input value={group} maxLength={128} disabled={scanning} onChange={event => { setGroup(event.target.value); setResult(undefined) }} placeholder="DEFAULT_GROUP" /></FormField>
      <div className="db-remember-row"><Button variant="primary" busy={scanning} disabled={!selected || !group.trim()} onClick={() => void scan()}>{scanning ? '扫描中…' : '扫描配置'}</Button></div>
    </div>
    {connections === undefined && !connectError && <p className="db-info-note">正在读取 Nacos 连接…</p>}
    {connections?.length === 0 && <p className="db-info-note">没有已连接的 Nacos 连接。请先在左侧连接树中连接 Nacos，再回来扫描。</p>}
    {connectError && <ResourceError message={connectError} />}
    {namespaceError && <ResourceError message={namespaceError} />}
    {scanError && <ResourceError message={scanError} />}
    {result && <>
      <p className="db-muted">已扫描 {result.scanned} 个配置，发现 {result.sources.length} 个候选数据源。</p>
      {result.truncated && <p className="db-warning-note">结果已截断：只扫描前 200 个 data-id 或已达到 60 秒上限，请缩小 Group 范围后重试。</p>}
      {result.skipped.count > 0 && <p className="db-warning-note">{skippedText(result.skipped)}</p>}
      {result.sources.length > MAX_SHOWN && <p className="db-info-note">仅展示前 {MAX_SHOWN} 条，请缩小 Group 范围。</p>}
      <DbTable rows={rows} rowKey={row => row.id} empty="未发现可用的数据源配置。" onRowClick={row => { onPick(row); onClose() }} columns={[
        { key: 'engine', title: '引擎', width: 70, render: row => row.engine === 'mysql' ? 'MySQL' : 'Oracle' },
        { key: 'address', title: '主机', render: row => `${row.host}:${row.port}` },
        { key: 'database', title: '库 / 服务名', render: row => row.database || '—' },
        { key: 'username', title: '用户名', render: row => row.username || '—' },
        { key: 'password', title: '密码', width: 64, render: row => row.password ? '已带入' : '—' },
        { key: 'alias', title: '别名', render: row => row.alias || '—' },
        { key: 'evidence', title: '证据', render: row => <span title={row.evidence.placeholders?.join('、')}>{row.evidence.dataId} · {row.evidence.key}</span> },
      ]} />
    </>}
  </DialogFrame>
}
