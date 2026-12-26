import { redisText } from '../../../shared/connection-text.ts'
import type { ConnectionFormSource } from './connection-form-types.ts'
import type { ConnectionInput } from '../../../shared/workbench.ts'
import { endpointRow, hostPortConnectionInput } from './connection-form-endpoint.tsx'
import { ConnectionCheck, ConnectionField, ConnectionSelect } from './connection-form-ui.tsx'
import { redisSource } from '../../../shared/data-sources/redis.ts'

const modePort = { standalone: redisSource.defaultPort, sentinel: 26379, cluster: redisSource.defaultPort }

function redisMode(input: ConnectionInput): 'standalone' | 'sentinel' | 'cluster' {
  return input.redisMode === 'sentinel' || input.redisMode === 'cluster' ? input.redisMode : 'standalone'
}

function applyRedisMode(input: ConnectionInput, mode: 'standalone' | 'sentinel' | 'cluster', patch: (value: Partial<ConnectionInput>) => void) {
  const current = redisMode(input)
  patch({
    redisMode: mode,
    ...(input.port === modePort[current] ? { port: modePort[mode] } : {}),
    ...(mode === 'cluster' ? { database: '0' } : {}),
  })
}

export const redisConnectionForm: ConnectionFormSource = {
  importText: redisText,
  id: 'redis', displayName: redisSource.displayName,

  permissionNote: '人工命令台在三种环境均可执行命令；AI 仅在 SIT 可执行任意命令。',
  createInput: options => hostPortConnectionInput('redis', redisSource.defaultPort, '0', options, {
    tls: false, caPem: '', redisMode: 'standalone', sentinelMaster: '',
  }),
  showCredentials: () => true,
  endpoint(input, patch) {
    if (input.dialect !== 'redis') return null
    return endpointRow(input, patch, redisMode(input) === 'cluster'
      ? undefined
      : <ConnectionField label="DB 编号" className="db-form-key"><input required value={input.database} maxLength={128} onChange={event => patch({ database: event.target.value })} placeholder="0" /></ConnectionField>)
  },
  fields(input, patch) {
    if (input.dialect !== 'redis') return null
    const mode = redisMode(input)
    return <>
      <ConnectionField label="连接方式"><ConnectionSelect value={mode} onChange={event => applyRedisMode(input, event.target.value as 'standalone' | 'sentinel' | 'cluster', patch)}><option value="standalone">单机</option><option value="sentinel">哨兵</option><option value="cluster">集群</option></ConnectionSelect></ConnectionField>
      {mode === 'sentinel' && <ConnectionField label="Master 名称"><input required value={input.sentinelMaster || ''} maxLength={128} onChange={event => patch({ sentinelMaster: event.target.value })} placeholder="例如：mymaster" /></ConnectionField>}
    </>
  },
  flags(input, patch) {
    if (input.dialect !== 'redis') return null
    return <ConnectionCheck label="使用 TLS（验证服务器证书）" checked={!!input.tls} onChange={checked => patch({ tls: checked, caPem: checked ? input.caPem : '' })} />
  },
  afterFlags(input, patch, editing) {
    if (input.dialect !== 'redis' || !input.tls) return null
    return <ConnectionField label="自定义 CA" optional className="db-form-span"><textarea value={input.caPem || ''} maxLength={65536} rows={4} onChange={event => patch({ caPem: event.target.value })} placeholder={editing?.hasCa ? '已保存 CA，留空继续使用' : '-----BEGIN CERTIFICATE-----'} /></ConnectionField>
  },
}