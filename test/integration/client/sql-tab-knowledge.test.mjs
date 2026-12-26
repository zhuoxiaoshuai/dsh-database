import test from 'node:test'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { KnowledgeService } from '../../../src/host/knowledge-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'

async function editor() {
  const runtime = createHookRuntime()
  const { useSqlTabKnowledge } = await loadTsxModule(new URL('../../../src/client/sql/use-sql-tab-knowledge.ts', import.meta.url), runtime, {
    overrides: { '../workspace/knowledge/knowledge-revision.ts': { useKnowledgeRevision: () => 0 } },
  })
  const props = {
    initialSql: 'SELECT 1', sql: 'SELECT 1', active: false, viewIdentity: 'a',
    connection: { id: 'a', dialect: 'mysql' }, schema: 'db',
    binding: { entryId: 'e', version: 1, title: 'title' },
    setSql(text) { props.sql = text },
    onStatus() {},
    bridge: {},
  }
  const render = () => runtime.render(useSqlTabKnowledge, props)
  return { props, render, runtime }
}

test('external SQL insertion preserves the saved baseline and remains saveable', async () => {
  const { props, render } = await editor()
  render()
  props.bridge.templates = async () => ({ id: 'e', version: 1, title: 'title', originalSql: 'SELECT 1' })
  await render().checkRemote()
  props.initialSql = 'SELECT 1; SELECT 2'
  props.contentEpoch = 1
  props.savedExperience = false
  render()
  const state = render()
  assert.equal(props.sql, props.initialSql)
  assert.equal(state.lastSavedSql.current, 'SELECT 1')
  assert.equal(state.dirty, true)
  props.bridge.templates = async () => ({ id: 'e', version: 2, title: 'title' })
  assert.equal(await state.saveBound(), true)
  assert.equal(render().dirty, false)
})

test('insertion before the first mount is an unsaved change', async () => {
  const { props, render } = await editor()
  props.contentEpoch = 1
  props.savedExperience = false
  assert.equal(render().dirty, true)
})

test('reverting SQL leaves metadata edits dirty', async () => {
  const { props, render } = await editor()
  render().setMeta({ summary: 'pending', tags: '' })
  props.sql = 'SELECT 2'
  render()
  props.sql = 'SELECT 1'
  render()
  assert.equal(render().dirty, true)
})

for (const change of ['owner', 'sql']) {
  test('save cannot approve close after a change to ' + change, async () => {
    const { props, render } = await editor()
    const reply = Promise.withResolvers()
    props.bridge.templates = async () => ({ id: 'e', version: 1, title: 'title', originalSql: 'SELECT 1' })
    await render().checkRemote()
    props.bridge.templates = () => reply.promise
    render()
    props.sql = 'SELECT 2'
    render()
    const pending = render().saveBound()
    if (change === 'owner') props.viewIdentity = 'b'
    else props.sql = 'SELECT 3'
    render()
    reply.resolve({ id: 'e', version: 2, title: 'title' })
    assert.equal(await pending, false)
    assert.equal(render().dirty, true)
  })
}

for (const version of [1, 2]) {
  test('restored draft survives remote version ' + version, async () => {
    const { props, render } = await editor()
    props.savedExperience = false
    props.bridge.templates = async () => ({ id: 'e', title: 'title', version, originalSql: 'SELECT 2' })
    const state = render()
    await state.checkRemote()
    assert.equal(props.sql, 'SELECT 1')
    assert.equal(render().dirty, true)
    assert.equal(render().remote?.version, version === 2 ? 2 : undefined)
  })
}

test('a late first read preserves edited metadata and fills untouched fields', async () => {
  const { props, render } = await editor()
  const reply = Promise.withResolvers()
  props.bridge.templates = () => reply.promise
  const pending = render().checkRemote()
  render().setMeta({ summary: 'mine', tags: '' })
  render()
  reply.resolve({ id: 'e', version: 1, title: 'title', summary: 'old', tags: ['db'] })
  await pending
  assert.deepEqual(render().meta, { summary: 'mine', tags: 'db' })
  assert.equal(render().dirty, true)
})

test('an evicted editor ignores a remote reply after unmount', async () => {
  const { props, render, runtime } = await editor()
  const reply = Promise.withResolvers()
  const receipts = []
  props.bridge.templates = () => reply.promise
  props.onBound = value => receipts.push(value)
  const pending = render().checkRemote()
  runtime.unmount()
  reply.resolve({ id: 'e', version: 2, title: 'late', originalSql: 'SELECT 2' })
  await pending
  assert.deepEqual(receipts, [])
  assert.equal(props.sql, 'SELECT 1')
})

async function storedEditor(t) {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'tab-knowledge-'))
  const service = new KnowledgeService(store)
  const { props, render } = await editor()
  const call = (action, input) => service.dispatch('mysql', 'a', { ...input, action })
  const first = await call('knowledge-template-publish', {
    sql: props.sql, title: 'title', summary: 'custom summary', tags: ['customTag'], publishAction: 'create',
  })
  props.binding.entryId = first.id
  props.savedExperience = true
  props.bridge.templates = call
  return { props, render, first, call, store }
}

test('saving before the first read completes retains stored metadata', async t => {
  const { props, render, first, call, store } = await storedEditor(t)
  const reply = Promise.withResolvers()
  let wait = true
  props.bridge.templates = (action, input) => {
    if (action === 'knowledge-template-get' && wait) { wait = false; return reply.promise }
    return call(action, input)
  }
  const loading = render().checkRemote()
  props.sql = 'SELECT 2'
  const saving = render().saveBound()
  reply.resolve(first)
  await loading
  assert.equal(await saving, true)
  const latest = store.search('', 'mysql', 'a')[0]
  assert.equal(latest.summary, 'custom summary')
  assert.ok(latest.tags.includes('customTag'))
})

test('a stale editor detects a different head ID and explicit overwrite advances that head', async t => {
  const { props, render, first, call, store } = await storedEditor(t)
  await render().checkRemote()
  props.sql = 'SELECT 3'
  const next = await call('knowledge-template-publish', {
    sql: 'SELECT 2', title: 'title', publishAction: 'newVersion', targetId: first.id, expectedVersion: 1,
  })
  assert.notEqual(next.id, first.id)
  assert.equal((await call('knowledge-template-get', { id: first.id })).version, 1)
  await render().checkRemote()
  const state = render()
  assert.equal(state.remote?.item.id, next.id)
  assert.equal(props.sql, 'SELECT 3')
  assert.equal(await state.saveBound(), false)
  assert.equal(store.search('', 'mysql', 'a')[0].version, 2)
  assert.equal(await state.saveBound(state.remote.version), true)
  assert.equal(store.search('', 'mysql', 'a')[0].version, 3)
})

test('reloading a remote update clears the previous save conflict error', async t => {
  const { props, render, first, call } = await storedEditor(t)
  await render().checkRemote()
  props.sql = 'SELECT 3'
  render()
  await call('knowledge-template-publish', {
    sql: 'SELECT 2', title: 'title', publishAction: 'newVersion', targetId: first.id, expectedVersion: 1,
  })
  assert.equal(await render().saveBound(), false)
  assert.match(render().saveError, /模板已被其他人更新或归档/)
  await render().checkRemote()
  const remote = render().remote
  assert.ok(remote)
  render().applyRemote(remote.item)
  const next = render()
  assert.equal(next.saveError, '')
  assert.equal(next.remote, undefined)
  assert.equal(next.dirty, false)
})

test('restoring an unchanged old revision follows the latest head without an overwrite prompt', async t => {
  const { props, first, call, render } = await storedEditor(t)
  props.savedExperience = false
  const head = await call('knowledge-template-publish', {
    title: first.title, targetId: first.id, expectedVersion: 1, publishAction: 'newVersion', sql: 'SELECT 2',
  })
  await render().checkRemote()
  assert.equal(props.sql, head.originalSql)
  assert.equal(render().dirty, false)
  assert.equal(render().remote, undefined)
})

test('an archived binding allows a restored draft to be saved independently', async t => {
  const { props, first, render, store } = await storedEditor(t)
  props.savedExperience = false
  props.initialSql = props.sql = 'SELECT 23'
  store.archive(first.id, first.version, first.archiveGuard)
  await render().checkRemote()
  assert.equal(render().unavailable, true)
  assert.equal(await render().saveAsNew(), true)
  assert.equal(store.search('', 'mysql', 'a')[0].originalSql, 'SELECT 23')
})

test('saving an archived binding as new clears the previous save conflict error', async t => {
  const { props, first, render, store } = await storedEditor(t)
  await render().checkRemote()
  props.sql = 'SELECT 23'
  render()
  store.archive(first.id, first.version, first.archiveGuard)
  assert.equal(await render().saveBound(), false)
  assert.match(render().saveError, /模板/)
  await render().checkRemote()
  assert.equal(render().unavailable, true)
  assert.equal(await render().saveAsNew(), true)
  const next = render()
  assert.equal(next.saveError, '')
  assert.equal(next.unavailable, false)
  assert.equal(next.remote, undefined)
})

test('a concurrent in-place rename cannot be reverted by an SQL save', async t => {
  const { props, first, render, call, store } = await storedEditor(t)
  await render().checkRemote()
  props.sql = 'SELECT 3'
  const state = render()
  await call('knowledge-template-rename', { id: first.id, title: 'renamed' })
  assert.equal(await state.saveBound(), false)
  assert.equal(store.get(first.id, true, true).title, 'renamed')
  assert.equal(render().dirty, true)
  await render().checkRemote()
  assert.equal(await render().saveBound(), true)
  assert.equal(store.get(first.id, true, true).title, 'renamed')
})
