import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConversationWorkbenchStore } from '../../../src/host/conversation-workbench-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
function makeStore(t) {
  const root = temporaryDirectory(t, 'conv-wb-')
  return { store: new ConversationWorkbenchStore(root), root }
}

const sharedQuery = overrides => ({ sql: 'SELECT 1', controller: 'user', revision: 3, ...overrides })

test('save writes one workspace layout and resets session-scoped fields on disk', t => {
  const { store, root } = makeStore(t)
  const layout = {
    workbenches: { 'conn-1': { sharedQuery: sharedQuery() } },
  }
  store.save(layout, new Set(['conn-1']))
  const disk = JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8'))
  assert.equal(disk.workbenches['conn-1'].sharedQuery.controller, 'ai')
  assert.equal(disk.workbenches['conn-1'].sharedQuery.sql, 'SELECT 1')
  assert.equal(disk.workbenches['conn-1'].sharedQuery.revision, 3)
  assert.equal(disk.openIds, undefined)
  assert.equal(disk.lastActiveId, undefined)
  // 内存缓存：真实状态保留
  const live = store.load().workbenches['conn-1'].sharedQuery
  assert.equal(live.controller, 'user')
})

test('load migrates a legacy conversation snapshot and resets its session-scoped fields', t => {
  const { store, root } = makeStore(t)
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'legacy.json'), JSON.stringify({
    version: 1,
    openIds: ['conn-1'],
    workbenches: { 'conn-1': { sharedQuery: sharedQuery({ controller: 'user' }) } },
  }))
  const loaded = store.load().workbenches['conn-1'].sharedQuery
  assert.equal(loaded.controller, 'ai')
  assert.ok(existsSync(join(root, 'workspace-workbench.json')))
  // 旧文件原地保留
  assert.ok(existsSync(join(directory, 'legacy.json')))
})

test('migration picks the newest legacy file and never overwrites an existing workspace layout', t => {
  const { store, root } = makeStore(t)
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  const older = join(directory, 'older.json')
  const newer = join(directory, 'newer.json')
  writeFileSync(older, JSON.stringify({ version: 1, workbenches: { old: { sharedQuery: sharedQuery({ sql: 'SELECT OLD' }) } } }))
  writeFileSync(newer, JSON.stringify({ version: 1, workbenches: { fresh: { sharedQuery: sharedQuery({ sql: 'SELECT NEW' }) } } }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(older, past, past)
  assert.equal(store.load().workbenches.fresh.sharedQuery.sql, 'SELECT NEW')

  // 已存在的工作区文件是唯一真相：再次 load 不覆盖它
  writeFileSync(join(root, 'workspace-workbench.json'), JSON.stringify({ version: 2, workbenches: { kept: { sharedQuery: sharedQuery({ sql: 'SELECT KEPT' }) } } }))
  assert.deepEqual(Object.keys(new ConversationWorkbenchStore(root).load().workbenches), ['kept'])
})

test('Redis AI document keeps ordinary text but never writes known credentials', t => {
  const { store, root } = makeStore(t)
  const base = { sourceId: 'redis', context: { database: '0' }, controller: 'user', revision: 2 }
  const layout = { workbenches: { 'conn-1': { aiDocument: { ...base, text: 'AUTH user secret' } } } }
  store.save(layout, new Set(['conn-1']))
  const path = join(root, 'workspace-workbench.json')
  const disk = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(disk.workbenches['conn-1'].aiDocument.text, '')
  assert.equal(disk.workbenches['conn-1'].aiDocument.controller, 'user')
  assert.equal(store.load().workbenches['conn-1'].aiDocument.text, 'AUTH user secret')
  layout.workbenches['conn-1'].aiDocument.text = 'GET customer:1'
  store.save(layout, new Set(['conn-1']))
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).workbenches['conn-1'].aiDocument.text, 'GET customer:1')
})

test('migration skips invalid newer candidates and falls back to the older valid draft', t => {
  const root = temporaryDirectory(t, 'conversation-migration-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory)
  const valid = join(directory, 'valid.json')
  const invalid = join(directory, 'invalid.json')
  writeFileSync(valid, JSON.stringify({ version: 2, workbenches: { c1: { schema: 'valid' } } }))
  writeFileSync(invalid, JSON.stringify({ version: 99, workbenches: { c2: { schema: 'invalid' } } }))
  const now = Date.now() / 1000
  utimesSync(valid, now - 20, now - 20)
  utimesSync(invalid, now, now)
  const store = new ConversationWorkbenchStore(root)
  assert.equal(store.load().workbenches.c1.schema, 'valid')
  assert.equal(store.load().workbenches.c2, undefined)
  assert.equal(readdirSync(root).includes('workspace-workbench.json'), true)
  assert.equal(JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8')).workbenches.c1.schema, 'valid')
})
