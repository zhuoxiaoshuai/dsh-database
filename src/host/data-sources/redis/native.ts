import { assertDocumentRevision } from '../../../shared/execution-document.ts'
import { runOperation } from '../../operation-runtime.ts'
import { isRedisStructuredAction, redisPreparedInput, redisRequestDatabase } from '../../redis-request.ts'
import type { SourceNativeDeps, SourceNativePort } from '../module-types.ts'
import { prepareRedisReadOperation } from './read-operation.ts'

export function createRedisNative({ executions }: SourceNativeDeps): SourceNativePort {
  return {
    async request({ owner, connection, action, input, actor, signal, callId, rootCallId, dispatch, readDocument }) {
      if (actor === 'user') {
        if (!isRedisStructuredAction(action)) throw new Error('不支持此 Redis 操作。')
        const settings = connection.settings
        const database = redisRequestDatabase(input.database, settings && 'redisMode' in settings ? settings.redisMode : undefined)
        return dispatch(action, redisPreparedInput(action, input, database), signal)
      }
      if (!owner) throw new Error('当前对话已失效。')
      const document = readDocument()
      if (document.controller !== 'ai') throw new Error('Redis 连接或控制权已变化。')
      if (action !== 'redis_keys' && action !== 'redis_value') throw new Error('此 Redis 读取工具尚未开放。')
      const prepared = prepareRedisReadOperation(action, input, document.context, connection)
      const binding = { owner, connectionId: connection.id, generation: connection.generation!, connectionName: connection.name,
        sourceId: connection.dialect, environment: connection.environment }
      const response = await runOperation(executions, binding, { operation: action, title: prepared.title, initiator: 'ai', callId, rootCallId, type: 'tool' },
        (workSignal, onDispatched) => dispatch(prepared.action, prepared.input, workSignal, {
          beforeDispatch: () => {
            const current = readDocument()
            assertDocumentRevision(current, document.revision, 'AI Query 已变化。')
            if (current.controller !== 'ai') throw new Error('AI Query 已变化。')
          },
          onDispatched,
        }), prepared.summarize, signal, prepared.classifyResult,
        { classifyInterruption: (_error, lifecycle) => lifecycle.aborted ? 'cancelled' : 'failed', summarizeFailure: prepared.summarizeFailure })
      const { executionStatus: _status, ...result } = response
      return result
    },
  }
}
