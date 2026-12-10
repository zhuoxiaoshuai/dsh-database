import type { ConnectionInput } from '../../../shared/workbench.ts'

export { hostPortConnectionInput } from './connection-form-host-port-input.ts'

export function hostPortRow(input: ConnectionInput, patch: (value: Partial<ConnectionInput>) => void) {
  return <div className="db-form-row"><label className="db-form-label">主机地址<input required value={input.host} maxLength={253} onChange={event => patch({ host: event.target.value })} placeholder="localhost 或数据库服务器地址" autoComplete="off" /></label><label className="db-form-label db-port">端口<input required type="number" min={1} max={65535} value={input.port || ''} onChange={event => patch({ port: Number(event.target.value) })} /></label></div>
}
