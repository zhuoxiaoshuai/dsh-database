import test from 'node:test'
import assert from 'node:assert/strict'
import { previewConfigDatasources } from '../../../src/host/data-sources/nacos/config-preview.mjs'
import { NacosService } from '../../../src/host/nacos-service.ts'

function configsOf(documents, onList) {
  const reads = []
  return {
    reads,
    configs: {
      list: async input => {
        onList?.(input)
        const prefix = `${input.group}/`
        const ids = [...documents.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
        return { items: ids.map(dataId => ({ dataId, group: input.group })), total: ids.length, pageNo: 1 }
      },
      read: async input => {
        reads.push(input)
        const value = documents.get(`${input.group}/${input.dataId}`)
        if (value instanceof Error) throw value
        if (value === undefined) throw Object.assign(new Error('missing'), { code: 'not-found' })
        return typeof value === 'string' ? { content: value, type: '' } : value
      },
    },
  }
}

test('config preview reads only selected data ids and never returns credentials', async () => {
  let listed = 0
  const { reads, configs } = configsOf(new Map([
    ['DEFAULT_GROUP/app.yaml', 'spring:\n  datasource:\n    url: jdbc:mysql://10.0.0.8:3306/shop?useSSL=false\n    username: app\n    password: topsecret\n'],
    ['DEFAULT_GROUP/other.yaml', 'spring:\n  datasource:\n    url: jdbc:mysql://10.0.0.9:3306/other\n    username: app\n    password: othersecret\n'],
  ]), () => { listed += 1 })

  const result = await previewConfigDatasources({
    namespaceId: 'dev',
    targets: [{ group: 'DEFAULT_GROUP', dataIds: ['app.yaml'] }],
    configs,
  })

  assert.equal(listed, 0)
  assert.deepEqual(reads.map(item => item.dataId), ['app.yaml'])
  assert.equal(result.scanned, 1)
  assert.equal(result.candidates.length, 1)
  const candidate = result.candidates[0]
  assert.equal(candidate.dialect, 'mysql')
  assert.equal(candidate.fields.host, '10.0.0.8')
  assert.equal(candidate.fields.database, 'shop')
  assert.equal(candidate.evidence.namespaceId, 'dev')
  assert.equal(candidate.evidence.group, 'DEFAULT_GROUP')
  assert.equal(candidate.evidence.dataId, 'app.yaml')
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('topsecret'), false)
  assert.equal(serialized.includes('othersecret'), false)
  assert.equal(serialized.includes('"password"'), false)
})

test('config preview resolves variables within each document only', async () => {
  const { configs } = configsOf(new Map([
    ['G/app.yaml', 'spring:\n  datasource:\n    url: jdbc:mysql://${db.host}:3306/shop\n    username: app\n'],
    ['G/constants.properties', 'db.host=10.0.0.8\n'],
    ['G/oracle.yaml', 'spring:\n  datasource:\n    url: jdbc:oracle:thin:@//db.example.com:1521/ORCL\n    username: scott\n'],
  ]))

  const result = await previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: ['app.yaml', 'constants.properties', 'oracle.yaml'] }],
    configs,
  })

  const mysql = result.candidates.find(item => item.dialect === 'mysql')
  const oracle = result.candidates.find(item => item.dialect === 'oracle')
  assert.equal(mysql.fields.host, undefined)
  assert.ok(mysql.issues.some(issue => issue.kind === 'missing-placeholder'))
  assert.equal(oracle.fields.oracleMode, 'service')
})

test('config preview reports partial failures and size limits while continuing', async () => {
  const { configs } = configsOf(new Map([
    ['G/good.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop\nspring.datasource.username=app'],
    ['G/missing.properties', Object.assign(new Error('gone'), { code: 'not-found' })],
    ['G/empty.properties', ''],
    ['G/large.properties', 'x'.repeat(1_048_577)],
  ]))

  const result = await previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: ['good.properties', 'missing.properties', 'empty.properties', 'large.properties'] }],
    configs,
  })

  assert.equal(result.scanned, 1)
  assert.equal(result.candidates.length, 1)
  assert.deepEqual(result.skipped.reasons, { 'read-failed': 1, 'no-content': 1, 'document-too-large': 1 })
  assert.equal(result.documentIssues.length, 3)
})

test('config preview limits group scans to 200 data ids and marks truncation', async () => {
  const documents = new Map(Array.from({ length: 250 }, (_, index) => [`G/config-${index}.properties`, 'app.name=demo']))
  const { configs } = configsOf(documents)

  const result = await previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G' }],
    configs,
  })

  assert.equal(result.scanned, 200)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.candidates, [])
})

test('config preview rejects invalid targets before reading and stops on cancellation', async () => {
  const { configs, reads } = configsOf(new Map())
  await assert.rejects(previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: Array.from({ length: 201 }, (_, index) => `app-${index}.properties`) }],
    configs,
  }), /200/)
  await assert.rejects(previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: ['bad\nname'] }],
    configs,
  }), /Data ID 无效/)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: ['app.properties'] }],
    configs,
    signal: controller.signal,
  }), error => error.code === 'cancelled')
  assert.equal(reads.length, 0)
})

test('config preview stops at the time budget and marks the result truncated', async () => {
  const { configs } = configsOf(new Map([
    ['G/a.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.8:3306/shop\nspring.datasource.username=app'],
    ['G/b.properties', 'spring.datasource.url=jdbc:mysql://10.0.0.9:3306/shop\nspring.datasource.username=app'],
  ]))
  let clock = 0
  const result = await previewConfigDatasources({
    namespaceId: '',
    targets: [{ group: 'G', dataIds: ['a.properties', 'b.properties'] }],
    configs,
    now: () => { clock += 31_000; return clock },
    timeoutMs: 60_000,
  })

  assert.equal(result.scanned, 1)
  assert.equal(result.truncated, true)
})

test('nacos service dispatches config preview as a direct read action', async () => {
  const service = new NacosService()
  const calls = []
  const connection = { id: 'c', generation: 'g', name: 'Nacos', dialect: 'nacos', environment: 'sit', live: true }
  const result = await service.request({
    connection,
    action: 'nacos-config-preview',
    input: { operation: 'nacos-config-preview', namespaceId: '', targets: [{ group: 'G', dataIds: ['app.yaml'] }] },
    actor: 'user',
  }, async (action, input) => {
    calls.push({ action, input })
    return { candidates: [], scanned: 1, truncated: false, skipped: { count: 0, reasons: {} }, documentIssues: [] }
  }, () => {})

  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'nacos-config-preview')
  assert.equal(result.scanned, 1)
})