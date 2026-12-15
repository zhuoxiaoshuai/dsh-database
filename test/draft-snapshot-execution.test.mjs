import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { connectionApi } from '../src/host/connection-api.ts'
import { draftSnapshotOf } from '../src/host/execution-draft-snapshot.ts'
import { ownsDocumentResult } from '../src/shared/query-sync.ts'
import { temporaryDirectory, connectionInput } from './helpers.mjs'

async function fixture(t, dialect = 'mysql') {
  const directory = temporaryDirectory(t, 'draft-snapshot-'), marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    worker = new Worker(new URL('./fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } })
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })
  const connection = await service.open(connectionInput({ dialect }), false)
  const sent = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  const api = async body => {
    const req = Readable.from([Buffer.from(JSON.stringify({ id: connection.id, generation: connection.generation, ...body }))])
    req.method = 'POST'; req.headers = { 'content-type': 'application/json' }
    const res = new EventEmitter(); res.destroyed = false; res.writeHead = status => { res.status = status }
    res.end = body => { res.writableEnded = true; res.body = JSON.parse(body) }
    await connectionApi(service, store, 'owner', req, res)
    return res
  }
  const edit = sql => {
    const document = service.getExecutionDocument(connection.id)
    return service.updateExecutionDocument(connection.id, sql, 'user', document.revision, connection.generation, { schema: 'app' })
  }
  return { directory, service, store, connection, sent, api, edit }
}

const digest = text => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)

for (const dialect of ['mysql', 'oracle']) test(`${dialect} 执行页签草稿快照｜执行记录带快照锚点，会话文档不变`, async t => {
  const f = await fixture(t, dialect)
  const document = f.edit('SELECT id FROM records')
  const draft = 'SELECT id FROM records /* DRAFT_ONLY */'
  const snapshot = { text: draft, revision: document.revision, baseRevision: document.revision, connectionGeneration: f.connection.generation }

  const response = await f.api({ action: 'execution-document-run', revision: document.revision, snapshot })
  assert.equal(response.status, 200)
  // 真正下发的是草稿正文，不是会话文档里的旧正文。
  assert.equal(f.sent().at(-1).input.sql, draft)
  const record = f.store.get(response.body.executionId)
  assert.equal(record.executedSql, draft)
  assert.equal(record.sql, draft, '执行记录里的正文就是快照正文')
  assert.equal(record.identity.draftSnapshot.baseRevision, document.revision, '执行记录能看出用了草稿快照')
  assert.equal(record.identity.draftSnapshot.sqlDigest, digest(draft), '摘要对得上快照正文')
  assert.equal(record.identity.documentText, draft, '身份正文记快照正文（会话文档仍是旧正文）')

  // 不触发额外同步：会话文档正文与修订都没变，也没有第二次文档写。
  // S-I10 之后会话文档在 conversations 文件里：执行时按 API 会话归属（owner）读，工作区副本已被认领清掉。
  const after = f.service.getExecutionDocument(f.connection.id, f.connection.generation, 'owner')
  assert.equal(after.text, document.text, '执行不得把草稿写回会话文档')
  assert.equal(after.revision, document.revision, '执行不得推进文档修订')
  assert.equal(after.controller, 'user')
})

test('草稿快照的基线与连接代次都要校验，非法快照不退化成按文档执行', async t => {
  const f = await fixture(t)
  const document = f.edit('SELECT id FROM records')
  const base = { text: 'SELECT id FROM records /* DRAFT_ONLY */', revision: document.revision, baseRevision: document.revision,
    connectionGeneration: f.connection.generation }

  const ahead = await f.api({ action: 'execution-document-run', revision: document.revision, snapshot: { ...base, baseRevision: document.revision + 1 } })
  assert.notEqual(ahead.status, 200)
  assert.match(String(ahead.body?.error || ''), /基线/)

  const stale = await f.api({ action: 'execution-document-run', revision: document.revision, snapshot: { ...base, connectionGeneration: 'old-generation' } })
  assert.notEqual(stale.status, 200)
  assert.match(String(stale.body?.error || ''), /代次/)

  // 没带快照的老路径仍然只认文档里的正文。
  const foreign = await f.api({ action: 'execution-document-run', revision: document.revision, text: 'SELECT 9' })
  assert.notEqual(foreign.status, 200)
  assert.match(String(foreign.body?.error || ''), /不属于当前文档/)
  assert.equal(f.sent().length, 0, '被拒的请求不得下发')
})

test('快照执行的回执归属按草稿正文判定，草稿未同步也算当前结果', () => {
  const owner = { connectionId: 'c1', generation: 'g1', conversationId: 'conv', unsaved: true,
    document: { sourceId: 'mysql', text: 'SELECT 1 /* draft */', context: { schema: 'app' }, revision: 4, controller: 'user' } }
  const identity = { connectionId: 'c1', generation: 'g1', sourceId: 'mysql', context: { schema: 'app' }, queryRevision: 4,
    documentText: 'SELECT 1 /* draft */', executedSql: 'SELECT 1 /* draft */', initiator: 'user',
    draftSnapshot: { baseRevision: 4, sqlDigest: digest('SELECT 1 /* draft */') } }
  assert.equal(ownsDocumentResult(identity, owner), true, '草稿未同步时快照回执仍是当前结果')
  assert.equal(ownsDocumentResult({ ...identity, documentText: 'SELECT 1' }, owner), false, '正文变了就不再是当前结果')
  assert.equal(ownsDocumentResult({ ...identity, context: { schema: 'other' } }, owner), false, '目标不同不归属')
  // 同步完成后（unsaved=false、文档正文等于快照正文）结果继续成立。
  assert.equal(ownsDocumentResult(identity, { ...owner, unsaved: false }), true)
  assert.equal(ownsDocumentResult(identity, { ...owner, unsaved: false, document: { ...owner.document, text: 'SELECT 2' } }), false)
})

test('draftSnapshotOf 是快照的唯一校验入口', () => {
  const parsed = draftSnapshotOf({ text: 'SELECT 1', revision: 3, baseRevision: 2, connectionGeneration: 'g' }, { revision: 3, generation: 'g' })
  assert.deepEqual(parsed, { text: 'SELECT 1', baseRevision: 2, sqlDigest: digest('SELECT 1') })
  assert.equal(draftSnapshotOf(undefined, { revision: 3 }), undefined, '没有快照字段就走文档执行')
  for (const [input, pattern] of [
    [null, /格式无效/],
    [{ text: '   ', baseRevision: 2 }, /没有可执行正文/],
    [{ text: 'SELECT 1', baseRevision: 0 }, /缺少基线修订/],
    [{ text: 'SELECT 1', baseRevision: 4 }, /晚于当前文档/],
    [{ text: 'SELECT 1', baseRevision: 2, connectionGeneration: 'old' }, /旧连接代次/],
    [{ text: 'x'.repeat(512 * 1024 + 1), baseRevision: 2 }, /超过上限/],
  ]) assert.throws(() => draftSnapshotOf(input, { revision: 3, generation: 'g' }), pattern)
})
