/**
 * 部分执行失败回看：建议必须能取得真实执行记录的步骤状态。
 *
 * 使用真实 ConnectionService + 受控 Worker（FIXTURE_PROGRESS：首条成功、第二条结果未知），
 * 候选工具与 ConnectionService 共享同一个 ExecutionStore。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { createSurface } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

test('部分执行后 db_history 能取到真实步骤与未知状态', async t => {
  const directory = temporaryDirectory(t, 'f3-partial-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    worker = new Worker(new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } })
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })

  const connection = await service.open(connectionInput({ dialect: 'mysql' }), false)
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools] })
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)

  const receipt = await surface.invoke('db_execute', {
    command: 'UPDATE records SET id=2; UPDATE records SET id=3 /* FIXTURE_PROGRESS */',
    schema: 'app',
    connectionId: connection.id,
    generation: connection.generation,
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'PARTIAL_EXECUTION')
  assert.ok(receipt.executionId, '部分执行必须有执行记录')
  assert.deepEqual(receipt.steps.map(step => step.status), ['succeeded', 'unknown'])

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_history')
  assert.equal(next.args.executionId, receipt.executionId)
  assert.equal(next.args.includeResult, true, '不带结果就取不到步骤状态')

  const sentBefore = readSent(marker)
  const followed = await surface.invoke(next.tool, next.args)
  assert.equal(followed.ok, true)
  assert.equal(followed.entry.executionId, receipt.executionId)
  assert.deepEqual(followed.entry.result.steps.map(step => step.status), ['succeeded', 'unknown'])
  assert.equal(readSent(marker).length, sentBefore.length, '回看历史不得再次派发业务请求')
  assert.equal(sentBefore.filter(line => line.action === 'query').length, 1)
})

function readSent(marker) {
  if (!existsSync(marker)) return []
  return readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}
