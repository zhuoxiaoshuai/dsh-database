import { normalizeEnvironment } from '../../../shared/connection-permission.ts'
import type { Connection, ConnectionInput } from '../../../shared/workbench.ts'

/**
 * 主机/端口类数据源的表单初始值。
 * 编辑时从已保存设置回填，只读锁仅认显式 true；存量连接缺省按关闭处理。
 */
export function hostPortConnectionInput(
  dialect: ConnectionInput['dialect'],
  port: number,
  database: string,
  options: { passwordStorage?: boolean; editing?: Connection },
  extras?: Partial<ConnectionInput>,
): ConnectionInput {
  const blank: ConnectionInput = {
    name: '',
    dialect,
    host: '',
    port,
    database,
    oracleMode: 'service',
    username: '',
    password: '',
    environment: 'unset',
    rememberPassword: options.passwordStorage !== false,
    ...extras,
  }
  const editing = options.editing
  if (!editing || editing.dialect !== dialect) return blank
  const settings = editing.settings
  const identity = {
    name: editing.name,
    dialect,
    password: '',
    environment: normalizeEnvironment(editing.environment) as ConnectionInput['environment'],
    rememberPassword: !!editing.hasPassword,
    readOnly: settings?.readOnly === true,
  }
  if (!settings || !('host' in settings)) return { ...blank, ...identity }
  return { ...blank, ...settings, ...identity }
}
