import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { legacySharedQueryDocument, sanitizeConnectionWorkbench } from '../src/shared/workbench.ts'
import { ConnectionService } from '../src/host/connection-service.ts'
import { temporaryDirectory, connectionInput } from './helpers.mjs'

/**
 * 架构 7 Phase 1：封死三代共享模型的迁移完整性。
 * 内部真相已是 aiDocument；本测试证明三种存量形态（仅 sharedQuery / 仅 aiCollab / 两者并存）
 * 都能无损迁移成 aiDocument，且回写后二次加载幂等。Phase 2/3 的删除以本测试为前置门槛。
 */

test('should 无损投影 legacy SharedQuery when 迁移成执行文档', () => {
  const workbench = { sharedQuery: { sql: 'SELECT 1', schema: 'hr', revision: 5, controller: 'user', controllerReason: '手动接管' } }
  const doc = legacySharedQueryDocument(workbench, 'mysql', 'app')
  assert.deepEqual(doc, { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'hr' }, revision: 5, controller: 'user', controllerReason: '手动接管' })
  // schema 缺省回落到连接库名。
  const fallback = legacySharedQueryDocument({ sharedQuery: { sql: 'SELECT 2', revision: 1, controller: 'ai' } }, 'mysql', 'app')
  assert.deepEqual(fallback.context, { schema: 'app' })
  assert.equal(legacySharedQueryDocument(undefined, 'mysql', 'app'), undefined)
  assert.equal(legacySharedQueryDocument({}, 'mysql', 'app'), undefined)
})

test('should 归一三种存量形态 when 清洗工作区', () => {
  const onlyShared = sanitizeConnectionWorkbench({ sharedQuery: { sql: 'SELECT 1', controller: 'user', revision: 3 } })
  assert.equal(onlyShared.sharedQuery.sql, 'SELECT 1')
  assert.equal(onlyShared.aiDocument, undefined)

  const onlyCollab = sanitizeConnectionWorkbench({ aiCollab: { sql: 'SELECT 2', lastRun: { rowCount: 1 } } })
  assert.equal(onlyCollab.sharedQuery.sql, 'SELECT 2')
  assert.equal(onlyCollab.sharedQuery.controller, 'ai')
  assert.equal(onlyCollab.sharedQuery.revision, 1)

  const both = sanitizeConnectionWorkbench({ sharedQuery: { sql: 'SELECT 3', revision: 5 }, aiCollab: { sql: 'IGNORED' } })
  assert.equal(both.sharedQuery.sql, 'SELECT 3', '两者并存时 sharedQuery 优先')
  assert.equal(both.sharedQuery.revision, 5)
})

test('should 迁移并幂等回写 when 快照读取存量布局', async t => {
  const directory = temporaryDirectory(t, 'shared-query-migration-')
  const service = new ConnectionService(() => true, directory)
  t.after(async () => { await service.dispose() })
  const created = service.importConnections([
    connectionInput({ password: '', name: '仅shared', host: 'a.test' }),
    connectionInput({ password: '', name: '仅collab', host: 'b.test' }),
    connectionInput({ password: '', name: '两者', host: 'c.test' }),
  ]).created
  const [idShared, idCollab, idBoth] = created.map(c => c.id)
  // 直接种存量布局：无 aiDocument，只有 legacy 字段。
  writeFileSync(join(directory, 'workspace-workbench.json'), JSON.stringify({
    version: 2,
    workbenches: {
      [idShared]: { sharedQuery: { sql: 'SELECT 1', schema: 'hr', revision: 4, controller: 'user' } },
      [idCollab]: { aiCollab: { sql: 'SELECT 2', lastRun: { rowCount: 2 } } },
      [idBoth]: { sharedQuery: { sql: 'SELECT 3', revision: 6 }, aiCollab: { sql: 'IGNORED' } },
    },
  }))

  const snapshot = service.snapshot()
  const byId = new Map(snapshot.connections.map(c => [c.id, c]))
  assert.equal(byId.get(idShared).workbench.aiDocument.text, 'SELECT 1')
  assert.deepEqual(byId.get(idShared).workbench.aiDocument.context, { schema: 'hr' })
  assert.equal(byId.get(idShared).workbench.aiDocument.revision, 4)
  assert.equal(byId.get(idCollab).workbench.aiDocument.text, 'SELECT 2')
  assert.equal(byId.get(idBoth).workbench.aiDocument.text, 'SELECT 3')
  assert.equal(byId.get(idBoth).workbench.aiDocument.revision, 6)
  // 权威文档落盘后 legacy sharedQuery 被剥离（公共投影仍保留兼容 sharedQuery，属 Phase 3 收敛目标）。
  for (const id of [idShared, idCollab, idBoth]) {
    assert.equal(service.getExecutionDocument(id).text, byId.get(id).workbench.aiDocument.text)
  }
  // 迁移后旧全局布局删除：AI 文档进 conversations/，页签布局进 panes/。
  assert.equal(readdirSync(directory).includes('workspace-workbench.json'), false)
  const pane = JSON.parse(readFileSync(join(directory, 'panes', readdirSync(join(directory, 'panes'))[0]), 'utf8'))
  for (const id of [idShared, idCollab, idBoth]) {
    assert.equal(pane.workbenches[id].aiDocument, undefined, 'AI 文档不进页签记录')
    assert.equal(pane.workbenches[id].sharedQuery, undefined, '回写后 legacy 字段被剥离')
  }
  const conversation = JSON.parse(readFileSync(join(directory, 'conversations', readdirSync(join(directory, 'conversations'))[0]), 'utf8'))
  assert.equal(conversation.documents[idShared].text, 'SELECT 1')
  assert.equal(conversation.documents[idCollab].text, 'SELECT 2')
  assert.equal(conversation.documents[idBoth].text, 'SELECT 3')

  // 二次加载幂等：新服务读同一文件，文档不变、不再触发迁移。
  const again = new ConnectionService(() => true, directory)
  t.after(async () => { await again.dispose() })
  const second = again.snapshot()
  const secondById = new Map(second.connections.map(c => [c.id, c]))
  for (const id of [idShared, idCollab, idBoth]) {
    assert.deepEqual(secondById.get(id).workbench.aiDocument, byId.get(id).workbench.aiDocument, '二次加载幂等')
  }
})