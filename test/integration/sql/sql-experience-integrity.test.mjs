import test from 'node:test'
import assert from 'node:assert/strict'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
test('annotation rejects literal changes and tidy exposes executable changes', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'experience-integrity-'))
  const connectionId = '11111111-1111-4111-8111-111111111111'
  const sql = "SELECT 'A' AS code"
  const saved = await store.publish({sql, dialect:'mysql', connectionId, title:'original', action:'create'})
  await assert.rejects(store.annotateSql({id:saved.id,connectionId,sql:"SELECT 'a' AS code",title:'changed',expectedVersion:saved.version}), /整理只能/)
  assert.equal(store.get(saved.id).originalSql,sql)
  const proposal=store.proposeTidy({connectionId,sourceId:'mysql',changes:[{id:saved.id,kind:'update',title:'changed',sql:"SELECT 'a' AS code"}]})
  assert.equal(proposal.changes[0].risk,'executable-changed')
  assert.equal(store.get(saved.id).originalSql,sql)
})
