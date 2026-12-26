import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { NacosService, nacosInstanceTarget } from '../../../src/host/nacos-service.ts'
import { runNacosAiOperation } from '../../../src/host/data-sources/nacos/ai-actions.ts'
import { clearNacosPreviewReviews } from '../../../src/host/data-sources/nacos/preview-vault.ts'
import { issueNacosGrantProof, nacosGrantTargetKey } from '../../../src/host/data-sources/nacos/grant-proof.ts'

const hash = text => createHash('sha256').update(text).digest('hex')
const initial = 'password: abc\nport: 80\n'
const target = { namespaceId: '', group: 'G', dataId: 'app.yaml' }

function grantPort(results, calls) {
  const queue = Array.isArray(results) ? [...results] : [results]
  return {
    async request(_execution, intent) {
      calls.push(intent)
      const verdict = queue.length > 1 ? queue.shift() : queue[0]
      if (verdict === 'allow') return { allowed: true }
      return { allowed: false, outcome: verdict === 'unavailable' ? 'unavailable' : 'rejected', message: verdict === 'unavailable' ? '当前环境没有人工授权通道，操作未执行。' : '用户拒绝授权，操作未执行。' }
    },
  }
}

function fixture({ environment = 'uat', content = initial, type = 'yaml', encrypted = false, missing = false, grants } = {}) {
  let current = content
  let writes = 0
  const calls = []
  const service = new NacosService()
  const connection = { id: 'n1', name: '订单配置', dialect: 'nacos', environment, generation: 'g1', live: true, readOnly: false, settings: { readOnly: false } }
  const send = async (action, input, _signal, dispatched) => {
    calls.push({ action, input })
    if (action === 'nacos-config') {
      if (missing) throw Object.assign(new Error('配置不存在'), { category: 'not-found' })
      return { content: current, md5: hash(current), type, encrypted }
    }
    if (action === 'nacos-write') { dispatched?.(); writes += 1; current = input.content; return { saved: true } }
    if (action === 'nacos-instance-write') { dispatched?.(); writes += 1; return { ok: true } }
    throw new Error(`unexpected action ${action}`)
  }
  const port = {
    refs: () => [connection],
    list: () => [connection],
    async sourceNative(request) {
      return await service.request({
        owner: request.owner, connection, generation: request.generation, action: request.action, input: request.input,
        actor: request.actor, signal: request.signal, callId: request.callId, rootCallId: request.rootCallId,
      }, send, () => { request.validateExtra?.() })
    },
  }
  const audit = { events: [], sink: { append: async event => { audit.events.push(event); return true } } }
  const ctx = { audit: audit.sink, ...(grants === undefined ? {} : { grants }) }
  const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 's1' } }, signal: new AbortController().signal }
  const run = (operation, args) => runNacosAiOperation({ ctx, service: port, execution, session: 's1', connection, operation, args })
  return { service, connection, send, port, calls, audit, run, get writes() { return writes }, get current() { return current } }
}

const updateChange = { ...target, kind: 'update', type: 'yaml', expectedMd5: hash(initial), edits: [{ oldText: '80', newText: '81' }] }

test('SIT keeps direct writes without human grant', async () => {
  const state = fixture({ environment: 'sit' })
  const preview = await state.run('nacos-preview', updateChange)
  assert.doesNotMatch(preview.before, /abc/)
  await state.run('nacos-write', { ...updateChange, previewToken: preview.previewToken })
  assert.equal(state.writes, 1)
  assert.equal(state.current, 'password: abc\nport: 81\n')
})

test('UAT preview is allowed but write requires a one-time grant bound to the previewed diff', async () => {
  const grants = []
  const state = fixture({ environment: 'uat', grants: grantPort('allow', grants) })
  const preview = await state.run('nacos-preview', updateChange)
  assert.doesNotMatch(preview.before, /abc/)
  assert.doesNotMatch(preview.after, /abc/)
  assert.equal(grants.length, 0)
  await state.run('nacos-write', { ...updateChange, previewToken: preview.previewToken })
  assert.equal(grants.length, 1)
  assert.equal(grants[0].kind, 'nacos-write')
  assert.equal(grants[0].write.operation, 'config')
  assert.match(grants[0].write.before, /password: abc/)
  assert.match(grants[0].write.after, /port: 81/)
  assert.equal(state.writes, 1)
  assert.equal(state.current, 'password: abc\nport: 81\n')
})

test('UAT write is refused with effect none when the human denies or no preview exists', async () => {
  const grants = []
  const denied = fixture({ environment: 'uat', grants: grantPort('deny', grants) })
  const preview = await denied.run('nacos-preview', updateChange)
  await assert.rejects(denied.run('nacos-write', { ...updateChange, previewToken: preview.previewToken }), error => error.effect === 'none' && /拒绝授权/.test(error.message))
  assert.equal(denied.writes, 0)

  const missing = fixture({ environment: 'uat', grants: grantPort('allow', []) })
  await assert.rejects(missing.run('nacos-write', { ...updateChange, previewToken: preview.previewToken }), error => error.effect === 'none' && /变更预览/.test(error.message))
  assert.equal(missing.writes, 0)
})

test('UAT sensitive edit preview stays masked without an extra grant; publish asks once with full diff', async () => {
  const secretEdit = [{ oldText: 'password: abc', newText: 'password: xyz' }]
  const normal = fixture({ environment: 'uat', grants: grantPort('allow', []) })
  await assert.rejects(normal.run('nacos-preview', { ...updateChange, edits: secretEdit }), error => /敏感字段/.test(error.message) && /db_read/.test(error.message) && /unmask:true/.test(error.message))

  const grants = []
  const state = fixture({ environment: 'uat', grants: grantPort('allow', grants) })
  const preview = await state.run('nacos-preview', { ...updateChange, edits: secretEdit, unmask: true })
  assert.equal(grants.length, 0)
  assert.equal(preview.unmasked, false)
  assert.doesNotMatch(preview.before, /abc/)
  assert.doesNotMatch(preview.after, /xyz/)
  assert.match(preview.unmaskReason, /UAT/)

  await state.run('nacos-write', { ...target, kind: 'update', type: 'yaml', expectedMd5: hash(initial), edits: secretEdit, previewToken: preview.previewToken })
  assert.equal(grants.length, 1)
  assert.equal(grants[0].kind, 'nacos-write')
  assert.match(grants[0].write.before, /password: abc/)
  assert.match(grants[0].write.after, /password: xyz/)
  assert.equal(state.writes, 1)
  assert.equal(state.current, 'password: xyz\nport: 80\n')
})

test('SIT sensitive preview asks one plaintext grant and then publishes directly', async () => {
  const secretEdit = [{ oldText: 'password: abc', newText: 'password: xyz' }]
  const grants = []
  const state = fixture({ environment: 'sit', grants: grantPort('allow', grants) })
  const preview = await state.run('nacos-preview', { ...updateChange, edits: secretEdit, unmask: true })
  assert.equal(grants.length, 1)
  assert.equal(grants[0].kind, 'nacos-unmask')
  assert.equal(grants[0].unmask.scope, 'preview')
  assert.equal(preview.unmasked, true)
  assert.match(preview.before, /password: abc/)
  assert.match(preview.after, /password: xyz/)

  await state.run('nacos-write', { ...target, kind: 'update', type: 'yaml', expectedMd5: hash(initial), edits: secretEdit, previewToken: preview.previewToken })
  assert.equal(grants.length, 1)
  assert.equal(state.writes, 1)
  assert.equal(state.current, 'password: xyz\nport: 80\n')
})

test('SIT skips the plaintext grant when nothing was masked and returns the plaintext preview', async () => {
  const grants = []
  const plain = 'port: 80\nname: demo\n'
  const tracked = fixture({ environment: 'sit', content: plain, grants: grantPort('allow', grants) })
  const preview = await tracked.run('nacos-preview', { ...target, kind: 'update', type: 'yaml', expectedMd5: hash(plain), content: 'port: 81\nname: demo\n', unmask: true })
  assert.equal(grants.length, 0)
  assert.equal(preview.unmasked, true)
  assert.match(preview.before, /port: 80/)
})

test('SIT checks the preview before asking for plaintext and reports a denial without looping', async () => {
  const secretEdit = [{ oldText: 'password: abc', newText: 'password: xyz' }]
  const invalidCalls = []
  const invalid = fixture({ environment: 'sit', grants: grantPort('allow', invalidCalls) })
  await assert.rejects(invalid.run('nacos-preview', { ...updateChange, edits: [{ oldText: 'missing', newText: '81' }], unmask: true }), /无法安全解析/)
  assert.equal(invalidCalls.length, 0)

  const encryptedCalls = []
  const encrypted = fixture({ environment: 'sit', encrypted: true, content: 'cipher-text', grants: grantPort('allow', encryptedCalls) })
  await assert.rejects(encrypted.run('nacos-preview', { ...target, kind: 'update', type: 'yaml', expectedMd5: hash('cipher-text'), content: 'next', unmask: true }), /加密配置只能由人工修改/)
  assert.equal(encryptedCalls.length, 0)

  const denyCalls = []
  const denied = fixture({ environment: 'sit', grants: grantPort('deny', denyCalls) })
  await assert.rejects(denied.run('nacos-preview', { ...updateChange, edits: secretEdit, unmask: true }), error => error.effect === 'none' && /拒绝授权/.test(error.message) && !/unmask:true/.test(error.message))
  assert.equal(denyCalls.length, 1)
  assert.equal(denied.writes, 0)
})

test('text configs need no preview grant in UAT after plaintext read; publish asks once with full content', async () => {
  const original = 'feature.enabled=true\nnote=plain text config\n'
  const updated = 'feature.enabled=false\nnote=plain text config\n'
  const base = { ...target, dataId: 'app.txt', kind: 'update', type: 'text', expectedMd5: hash(original) }

  const normalCalls = []
  const normal = fixture({ environment: 'uat', content: original, type: 'text', grants: grantPort('allow', normalCalls) })
  await assert.rejects(normal.run('nacos-preview', { ...base, content: updated }), error => /敏感字段/.test(error.message) && /unmask:true/.test(error.message))
  assert.equal(normalCalls.length, 0)

  const readCalls = []
  const reader = fixture({ environment: 'uat', content: original, type: 'text', grants: grantPort('allow', readCalls) })
  const raw = await reader.run('nacos-config', { ...target, dataId: 'app.txt', unmask: true })
  assert.equal(readCalls.length, 1)
  assert.equal(readCalls[0].kind, 'nacos-unmask')
  assert.equal(raw.unmasked, true)
  assert.equal(raw.content, original)

  const grants = []
  const state = fixture({ environment: 'uat', content: original, type: 'text', grants: grantPort('allow', grants) })
  const preview = await state.run('nacos-preview', { ...base, content: updated, unmask: true })
  assert.equal(grants.length, 0)
  assert.equal(preview.unmasked, false)
  assert.doesNotMatch(JSON.stringify(preview), /feature\.enabled=false/)
  assert.match(preview.previewToken, /\./)

  await state.run('nacos-write', { ...base, content: updated, previewToken: preview.previewToken })
  assert.equal(grants.length, 1)
  assert.equal(grants[0].kind, 'nacos-write')
  assert.equal(grants[0].write.before, original)
  assert.equal(grants[0].write.after, updated)
  assert.equal(state.writes, 1)
  assert.equal(state.current, updated)
})

test('UAT sensitive config creation uses one publish grant; normal preview points to unmask', async () => {
  const creation = { ...target, dataId: 'new.yaml', kind: 'create', type: 'yaml', content: 'password: abc\nport: 80\n' }
  const normal = fixture({ environment: 'uat', missing: true, grants: grantPort('allow', []) })
  await assert.rejects(normal.run('nacos-preview', creation), error => /敏感凭据/.test(error.message) && /unmask:true/.test(error.message))

  const grants = []
  const state = fixture({ environment: 'uat', missing: true, grants: grantPort('allow', grants) })
  const preview = await state.run('nacos-preview', { ...creation, unmask: true })
  assert.equal(grants.length, 0)
  assert.equal(preview.unmasked, false)
  assert.doesNotMatch(JSON.stringify(preview), /abc/)

  await state.run('nacos-write', { ...creation, previewToken: preview.previewToken })
  assert.equal(grants.length, 1)
  assert.equal(grants[0].kind, 'nacos-write')
  assert.equal(grants[0].write.writeKind, 'create')
  assert.equal(grants[0].write.after, creation.content)
  assert.equal(state.writes, 1)
  assert.equal(state.current, creation.content)
})

test('authorized whole-content updates reject redacted placeholders and require edits or content on preview', async () => {
  const grants = []
  const state = fixture({ environment: 'uat', content: 'plain text', type: 'text', grants: grantPort('allow', grants) })
  const base = { ...target, dataId: 'app.txt', kind: 'update', type: 'text', expectedMd5: hash('plain text') }
  await assert.rejects(state.run('nacos-preview', { ...base, content: 'plain [REDACTED]', unmask: true }), /敏感字段/)
  assert.equal(grants.length, 0)
  assert.equal(state.writes, 0)
  await assert.rejects(state.run('nacos-preview', { ...base, unmask: true }), /db_read/)
  assert.equal(grants.length, 0)
})

test('read unmask asks for approval with disclosed field names and falls back to masked content', async () => {
  const allowCalls = []
  const allowed = fixture({ environment: 'uat', grants: grantPort('allow', allowCalls) })
  const raw = await allowed.run('nacos-config', { ...target, unmask: true })
  assert.equal(allowed.writes, 0)
  assert.equal(allowCalls.length, 1)
  assert.equal(allowCalls[0].toolName, 'db_read')
  assert.deepEqual(allowCalls[0].unmask.fields, ['password'])
  assert.equal(raw.unmasked, true)
  assert.match(raw.content, /password: abc/)

  const denyCalls = []
  const denied = fixture({ environment: 'uat', grants: grantPort('deny', denyCalls) })
  const masked = await denied.run('nacos-config', { ...target, unmask: true })
  assert.equal(denyCalls.length, 1)
  assert.equal(masked.unmasked, false)
  assert.doesNotMatch(masked.content, /abc/)
  assert.match(masked.content, /\[REDACTED\]/)
})

test('unmask is unavailable on PVT, encrypted configs, and when not requested', async () => {
  const pvtCalls = []
  const pvt = fixture({ environment: 'pvt', grants: grantPort('allow', pvtCalls) })
  const pvtRaw = await pvt.run('nacos-config', { ...target, unmask: true })
  assert.equal(pvtCalls.length, 0)
  assert.equal(pvtRaw.unmasked, false)
  assert.doesNotMatch(pvtRaw.content, /abc/)

  const encryptedCalls = []
  const encrypted = fixture({ environment: 'uat', encrypted: true, content: 'cipher-text', grants: grantPort('allow', encryptedCalls) })
  const encryptedRaw = await encrypted.run('nacos-config', { ...target, unmask: true })
  assert.equal(encryptedCalls.length, 0)
  assert.equal(encryptedRaw.unmasked, false)
  assert.equal(encryptedRaw.unmaskReason, '加密配置不向 AI 返回明文。')
  assert.doesNotMatch(JSON.stringify(encryptedRaw), /cipher-text/)
  await assert.rejects(encrypted.run('nacos-preview', { ...target, kind: 'update', type: 'yaml', expectedMd5: hash('cipher-text'), content: 'next', unmask: true }), /加密配置只能由人工修改/)
  assert.equal(encryptedCalls.length, 0)

  const normalCalls = []
  const normal = fixture({ environment: 'uat', grants: grantPort('allow', normalCalls) })
  const normalRaw = await normal.run('nacos-config', { ...target })
  assert.equal(normalCalls.length, 0)
  assert.doesNotMatch(normalRaw.content, /abc/)
})

test('service enforces single-use grant proofs for UAT config and instance writes', async () => {
  const service = new NacosService()
  const connection = { id: 'n1', name: '订单配置', dialect: 'nacos', environment: 'uat', generation: 'g1', live: true, readOnly: false, settings: { readOnly: false } }
  let writes = 0
  const send = async (action, input, _signal, dispatched) => {
    if (action === 'nacos-config') return { content: initial, md5: hash(initial), type: 'yaml' }
    if (action === 'nacos-write' || action === 'nacos-instance-write') { dispatched?.(); writes += 1; return { saved: true } }
    return {}
  }
  const preview = await service.request({ owner: 's1', connection, action: 'nacos-preview', input: updateChange, actor: 'ai' }, send, () => {})
  await assert.rejects(service.request({ owner: 's1', connection, action: 'nacos-write', input: { ...updateChange, previewToken: preview.previewToken }, actor: 'ai' }, send, () => {}), /人工授权/)
  const token = issueNacosGrantProof({ owner: 's1', connectionId: 'n1', generation: 'g1', action: 'nacos-write', targetKey: nacosGrantTargetKey(preview.previewToken) })
  await service.request({ owner: 's1', connection, action: 'nacos-write', input: { ...updateChange, previewToken: preview.previewToken, __aiGrant: token }, actor: 'ai' }, send, () => {})
  assert.equal(writes, 1)
  const replay = await service.request({ owner: 's1', connection, action: 'nacos-preview', input: updateChange, actor: 'ai' }, send, () => {})
  await assert.rejects(service.request({ owner: 's1', connection, action: 'nacos-write', input: { ...updateChange, previewToken: replay.previewToken, __aiGrant: token }, actor: 'ai' }, send, () => {}), /人工授权/)

  const instanceInput = { namespaceId: 'dev', group: 'G', serviceName: 'svc', ip: '10.0.0.1', port: 8080, enabled: true }
  await assert.rejects(service.request({ owner: 's1', connection, action: 'nacos-instance-write', input: instanceInput, actor: 'ai' }, send, () => {}), /人工授权/)
  const normalized = nacosInstanceTarget(instanceInput)
  const instanceToken = issueNacosGrantProof({ owner: 's1', connectionId: 'n1', generation: 'g1', action: 'nacos-instance-write', targetKey: nacosGrantTargetKey(JSON.stringify(normalized)) })
  await service.request({ owner: 's1', connection, action: 'nacos-instance-write', input: { ...instanceInput, __aiGrant: instanceToken }, actor: 'ai' }, send, () => {})
  assert.equal(writes, 2)
})

test('PVT and unset connections allow masked previews but reject AI writes', async () => {
  for (const environment of ['pvt', 'unset']) {
    const state = fixture({ environment })
    const preview = await state.run('nacos-preview', updateChange)
    assert.doesNotMatch(preview.before, /abc/)
    await assert.rejects(state.run('nacos-write', { ...updateChange, previewToken: preview.previewToken }), /SIT\/UAT/)
  }
})

test('preview vault keeps the plaintext human view keyed to the signed token', async () => {
  clearNacosPreviewReviews()
  const state = fixture({ environment: 'uat' })
  const preview = await state.run('nacos-preview', updateChange)
  assert.doesNotMatch(JSON.stringify(preview), /abc/)
  assert.match(preview.previewToken, /\./)
  const { nacosPreviewReview, nacosPreviewReviewId } = await import('../../../src/host/data-sources/nacos/preview-vault.ts')
  const review = nacosPreviewReview(nacosPreviewReviewId(preview.previewToken))
  assert.ok(review)
  assert.match(review.before, /password: abc/)
  assert.match(review.after, /port: 81/)
  assert.equal(review.allowProtectedEdits, false)
})