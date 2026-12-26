import type { ReactNode } from 'react'
import type { ConnectionInput } from '../../../shared/workbench.ts'
import { ConnectionField } from './connection-form-ui.tsx'

export { hostPortConnectionInput } from './connection-form-host-port-input.ts'

/**
 * 端点行：主机地址（6）| 端口（2）| 关键信息（4），12 列网格，所有方言同一布局。
 * 关键信息是定位字段（数据库 / Service Name / DB 编号 / 租户 / 命名空间），必填与否都放在这一列，
 * 因为它们必须和地址并排才能一眼看清「连到哪」。规则见 docs/connection-form-spec.md。
 */
export function endpointRow(input: ConnectionInput, patch: (value: Partial<ConnectionInput>) => void, key?: ReactNode) {
  return <div className="db-form-row db-form-endpoint">
    <ConnectionField label="主机地址"><input required value={input.host} maxLength={253} onChange={event => patch({ host: event.target.value })} placeholder="localhost 或数据库服务器地址" autoComplete="off" /></ConnectionField>
    <ConnectionField label="端口" className="db-port"><input required type="number" min={1} max={65535} value={input.port || ''} onChange={event => patch({ port: Number(event.target.value) })} /></ConnectionField>
    {key}
  </div>
}