import { CirclePlay, CircleX, LoaderCircle, ServerOff } from 'lucide-react'
import { ResourceHelp } from '../workspace/parts/overlay/action-menu.tsx'

export type NacosInstance = {
  ip?: string
  port?: number | string
  clusterName?: string
  healthy?: boolean
  enabled?: boolean
  weight?: number | string
  metadata?: unknown
}

const numericValue = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return undefined
}
const countValue = (value: unknown): number | undefined => {
  const num = numericValue(value)
  return num !== undefined && num >= 0 ? Math.floor(num) : undefined
}
const thresholdValue = (value: unknown): number | undefined => {
  const num = numericValue(value)
  return num !== undefined && num >= 0 && num <= 1 ? num : undefined
}

/** 服务概览：优先使用 catalog/service 返回的服务级统计，字段缺失时才退回当前集群完整列表统计。 */
export function instancePanelSummary(service: any, instances: any, rows: NacosInstance[]) {
  const serviceTotal = countValue(service?.ipCount)
  const serviceHealthy = countValue(service?.healthyInstanceCount)
  const protectThreshold = thresholdValue(service?.protectThreshold)
  const clusterTotal = countValue(instances?.count)
  const completeList = clusterTotal !== undefined && clusterTotal === rows.length
  const total = serviceTotal ?? (completeList ? clusterTotal : undefined)
  const healthy = serviceHealthy ?? (serviceTotal === undefined && completeList ? rows.filter(row => row.healthy).length : undefined)
  const disabled = completeList ? rows.filter(row => !row.enabled).length : undefined
  const healthPercent = total && healthy !== undefined ? Math.min(100, Math.round(healthy / total * 100)) : undefined
  return { total, healthy, disabled, protectThreshold, clusterTotal, healthPercent }
}

function metadataView(metadata: unknown): { entries: [string, string][]; full: string } {
  if (metadata === undefined || metadata === null) return { entries: [], full: '{}' }
  if (typeof metadata !== 'object' || Array.isArray(metadata)) return { entries: [], full: String(metadata) }
  const entries = Object.entries(metadata as Record<string, unknown>).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)] as [string, string])
  let full = ''
  try { full = JSON.stringify(metadata) } catch { full = '' }
  return { entries, full: full || '{}' }
}

function metadataCell(metadata: unknown) {
  const { entries, full } = metadataView(metadata)
  if (!entries.length) return <span className="db-nacos-meta-empty" title={full}>—</span>
  const shown = entries.slice(0, 2)
  return <span className="db-nacos-meta-chips" title={full}>
    {shown.map(([key, value]) => <span key={key} className="db-nacos-meta-chip" title={`${key}=${value}`}>{key}={value}</span>)}
    {entries.length > shown.length && <span className="db-nacos-meta-more" title={full}>+{entries.length - shown.length}</span>}
  </span>
}

const instanceKey = (instance: NacosInstance) => `${instance.ip}:${instance.port}:${instance.clusterName || 'DEFAULT'}`
const PAGE_SIZE = 50

export function InstancePanel({ service, instances, rows, clusters, cluster, onCluster, pageNo, onPage, loading, live, toggling, pendingKey, onToggle, onRefresh }: {
  service: any
  instances: any
  rows: NacosInstance[]
  clusters: string[]
  cluster: string
  onCluster(name: string): void
  pageNo: number
  onPage(page: number): void
  loading: boolean
  live: boolean
  toggling: string
  pendingKey: string
  onToggle(instance: NacosInstance): void
  onRefresh(): void
}) {
  const { total, healthy, disabled, protectThreshold, clusterTotal, healthPercent } = instancePanelSummary(service, instances, rows)
  const busyToggling = !!toggling || !!pendingKey
  const clusterNames = clusters.length ? clusters : ['DEFAULT']
  const pagerTotal = clusterTotal ?? rows.length
  const healthTitle = healthy !== undefined && total !== undefined
    ? `健康 ${healthy} / ${total}${protectThreshold !== undefined ? `，保护阈值 ${protectThreshold}` : ''}`
    : undefined
  const emptyRow = loading
    ? <div className="db-nacos-instance-empty is-loading" role="status"><LoaderCircle size={15} className="db-spin" aria-hidden="true"/>正在读取实例…</div>
    : <div className="db-nacos-instance-empty">
        <span className="db-nacos-empty-icon" aria-hidden="true"><ServerOff size={17}/></span>
        <span className="db-nacos-empty-title">当前集群没有实例</span>
        <span className="db-nacos-empty-hint">切换其他集群，或点击刷新重新读取。</span>
        <button type="button" className="db-nacos-empty-refresh" onClick={onRefresh}>刷新</button>
      </div>

  return <section className="db-nacos-instance-panel" aria-label="服务实例">
    <div className="db-nacos-instance-bar">
      <div className="db-nacos-instance-stats">
        <div className="db-nacos-stat">
          <span className="db-nacos-stat-label">服务实例</span>
          <span className="db-nacos-stat-value">{total ?? '—'}{total !== undefined && <span className="db-nacos-stat-unit">个</span>}</span>
        </div>
        <div className="db-nacos-stat">
          <span className="db-nacos-stat-label">健康实例{protectThreshold !== undefined && <span className="db-nacos-stat-sub">保护阈值 {protectThreshold}</span>}</span>
          <span className="db-nacos-stat-value">
            <span className="db-nacos-healthbar" title={healthTitle}>
              <span className="db-nacos-healthbar-fill" style={{width: `${healthPercent ?? 0}%`}}/>
              {protectThreshold !== undefined && <span className="db-nacos-healthbar-tick" style={{left: `${protectThreshold * 100}%`}}/>}
            </span>
            <span className="db-nacos-health-rate">{healthPercent !== undefined ? `${healthPercent}%` : '—'}</span>
            <span className="db-nacos-stat-frac">{healthy !== undefined && total !== undefined ? `${healthy} / ${total}` : ''}</span>
          </span>
        </div>
        <div className="db-nacos-stat">
          <span className="db-nacos-stat-label" title="当前集群已停用的实例数（列表完整加载时统计）">已停用</span>
          <span className="db-nacos-stat-value"><span className={disabled === undefined || disabled ? '' : 'is-zero'}>{disabled ?? '—'}</span>{disabled !== undefined && <span className="db-nacos-stat-unit">个</span>}</span>
        </div>
      </div>
      <div className="db-nacos-instance-tools">
        <span className="db-nacos-cluster-label">集群</span>
        {clusterNames.length <= 4
          ? <div className="db-nacos-cluster-seg" role="group" aria-label="集群">
              {clusterNames.map(name => <button key={name} type="button" aria-pressed={name === cluster} onClick={() => onCluster(name)}>{name}</button>)}
            </div>
          : <select className="db-nacos-cluster-select" aria-label="集群" value={cluster} onChange={event => onCluster(event.target.value)}>
              {clusterNames.map(name => <option key={name} value={name}>{name}</option>)}
            </select>}
        <ResourceHelp label="健康状态说明">健康状态由注册中心报告，不等同于业务实际可用性。</ResourceHelp>
      </div>
    </div>
    <div className="db-nacos-instance-scroll">
      <table className="db-nacos-instance-table">
        <colgroup>
          <col className="is-addr"/><col className="is-cluster"/><col className="is-health"/><col className="is-enabled"/><col className="is-weight"/><col className="is-meta"/><col className="is-act"/>
        </colgroup>
        <thead>
          <tr>
            <th>实例地址</th><th>集群</th><th>健康</th><th>启用</th><th className="is-num">权重</th><th>元数据</th><th className="is-act">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0
            ? <tr><td className="db-nacos-instance-empty-cell" colSpan={7}>{emptyRow}</td></tr>
            : rows.map((row, index) => {
              const key = instanceKey(row)
              const pending = toggling === key || pendingKey === key
              const enabled = !!row.enabled
              const healthyRow = !!row.healthy
              const rowClass = [!healthyRow ? 'is-unhealthy' : '', !enabled ? 'is-disabled' : ''].filter(Boolean).join(' ')
              const label = pending ? '处理中' : enabled ? '下线' : '上线'
              const clusterName = row.clusterName || cluster || 'DEFAULT'
              return <tr key={`${key}:${index}`} className={rowClass}>
                <td title={row.port !== undefined && row.port !== null ? `${row.ip}:${row.port}` : row.ip}>
                  <span className="db-nacos-addr">{row.ip ?? '—'}{row.port !== undefined && row.port !== null && <span>:{row.port}</span>}</span>
                </td>
                <td><span className="db-nacos-cluster-tag">{clusterName}</span></td>
                <td><span className={`db-nacos-health ${healthyRow ? 'is-ok' : 'is-bad'}`}>{healthyRow ? '健康' : '异常'}</span></td>
                <td>{enabled ? <span className="db-nacos-enabled">已启用</span> : <span className="db-nacos-off-pill">已停用</span>}</td>
                <td className="is-num"><span className={`db-nacos-weight${Number(row.weight) === 0 ? ' is-zero' : ''}`}>{row.weight ?? '—'}</span></td>
                <td>{metadataCell(row.metadata)}</td>
                <td className="is-act">
                  <button type="button" className={`db-nacos-toggle ${enabled ? 'is-down' : 'is-up'}`} disabled={busyToggling || !live} onClick={() => onToggle(row)}>
                    {pending ? <LoaderCircle size={14} className="db-spin" aria-hidden="true"/> : enabled ? <CircleX size={14} aria-hidden="true"/> : <CirclePlay size={14} aria-hidden="true"/>}
                    <span>{label}</span>
                  </button>
                </td>
              </tr>
            })}
        </tbody>
      </table>
    </div>
    {pagerTotal > 0 && <footer className="db-nacos-instance-foot">
      <span>{cluster} 集群 · 共 {pagerTotal} 个实例 · 每页 {PAGE_SIZE} 个</span>
      <span className="db-nacos-pager" aria-label="分页">
        <button type="button" disabled={loading || pageNo <= 1} onClick={() => onPage(pageNo - 1)}>上一页</button>
        <span>第 {pageNo} 页</span>
        <button type="button" disabled={loading || (clusterTotal !== undefined && pageNo * PAGE_SIZE >= clusterTotal)} onClick={() => onPage(pageNo + 1)}>下一页</button>
      </span>
    </footer>}
  </section>
}