import { nacosEndpoint } from '../../../shared/data-sources/nacos-endpoints.mjs'
import { validateConnection } from '../../../shared/connection-input.ts'
import { nacosRuntime } from './runtime.mjs'
import { normalizeLegacyStoredSettings } from '../stored-config.ts'
import { NacosService } from '../../nacos-service.ts'
import type { HostSourceModule } from '../module-types.ts'

function validateNacosConnection(value: unknown, options?: { passwordOptional?: boolean }) {
  const input = validateConnection(value, options)
  if (input.dialect !== 'nacos') throw new Error('请选择 Nacos。')
  nacosEndpoint(input)
  if (input.password && !input.username) throw new Error('请填写用户名。')
  return input
}

export const nacosModule: HostSourceModule = {
  id: 'nacos', family: 'nacos', runtime: nacosRuntime,
  connection: { validate: validateNacosConnection, fingerprint: input => { const value = input as unknown as import('../../../shared/workbench.ts').ConnectionInput; return [nacosEndpoint(value), value.username].join('\0') }, normalizeStoredSettings: normalizeLegacyStoredSettings },
  native: deps => {
    const service = new NacosService(deps.executions)
    // Nacos 的 action 语义、预览消费与敏感值保护都留在这个模块里；
    // 公共层只提供 generation 复核 (#validate) 与执行/记录通道 (dispatch)。
    return {
      request: ({ owner, connection, action, input, actor, signal, callId, rootCallId, validate, dispatch }) =>
        service.request({ owner, connection, action, input, actor, signal, callId, rootCallId },
          (operation, request, workSignal, dispatched) => dispatch(operation, request, workSignal, { onDispatched: dispatched }),
          validate),
    }
  },
}
