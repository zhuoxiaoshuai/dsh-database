import { sqlConnectionPermissionNote, type ConnectionFormSource } from './connection-form-types.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { postgresText } from '../../../shared/connection-text.ts'
import { postgresqlSource, postgresSslMode, type PostgresSslMode } from '../../../shared/data-sources/postgresql.ts'

const SSL_OPTIONS: { value: PostgresSslMode; label: string }[] = [
  { value: 'disable', label: '不加密（disable）' },
  { value: 'require', label: '加密但不校验证书（require）' },
  { value: 'verify-ca', label: '校验 CA 证书（verify-ca）' },
  { value: 'verify-full', label: '校验 CA 与主机名（verify-full）' },
]

/** verify-* 才需要 CA；require 只加密，与 libpq 语义一致。 */
const needsCa = (mode: PostgresSslMode) => mode === 'verify-ca' || mode === 'verify-full'

export const postgresqlConnectionForm: ConnectionFormSource = {
  importText: postgresText,
  id: 'postgresql', displayName: postgresqlSource.displayName,
  permissionNote: sqlConnectionPermissionNote,
  help: { label: 'PostgreSQL 连接说明', text: '一个连接绑定一个数据库，schema 是对象树里的一层。require 只加密不校验证书，verify-ca / verify-full 需要 CA。' },
  createInput: options => hostPortConnectionInput('postgresql', postgresqlSource.defaultPort, '', options, { sslmode: 'disable' }),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'postgresql') return null
    return endpointRow(input, patch, <label className="db-form-label db-form-key">数据库 · 必填<input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="例如 postgres" /></label>)
  },
  fields(input, patch, editing) {
    if (input.dialect !== 'postgresql') return null
    const mode = postgresSslMode(input.sslmode)
    return <>
      <label className="db-form-label">SSL 模式<select value={mode} onChange={event => patch({ sslmode: event.target.value as PostgresSslMode, ...(needsCa(event.target.value as PostgresSslMode) ? {} : { caPem: '' }) })}>
        {SSL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
      {needsCa(mode) && <label className="db-form-label db-form-span">自定义 CA 证书 · 必填<textarea value={input.caPem || ''} maxLength={65536} rows={4} onChange={event => patch({ caPem: event.target.value })} placeholder={editing?.hasCa ? '已保存 CA，留空继续使用' : '-----BEGIN CERTIFICATE-----'} /></label>}
    </>
  },
}
