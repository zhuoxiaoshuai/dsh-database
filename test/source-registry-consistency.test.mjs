import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clientWorkspaceDescriptor, supportedAllDataSources, supportedSqlDataSources } from '../src/shared/data-sources/registry.ts'
import { hostModules, getSourceRuntime } from '../src/host/data-sources/modules.ts'
import { sourceAiModules } from '../src/host/data-sources/ai-modules.ts'
import { CONNECTION_API_ACTIONS } from '../src/shared/database-actions.ts'
import { getSqlDataSource, registeredDataSources as registeredSqlDataSources } from '../src/host/data-sources/sql-registry.mjs'
import { getRedisDataSource, registeredRedisDataSources } from '../src/host/data-sources/redis-registry.mjs'

/**
 * provider-registry.mjs 对 driver/policy/maintenance/recovery 能力的额外校验是有意的差异，
 * 这里只对齐三层注册共同暴露的 runtime 元数据。
 */
const RUNTIME_FIELDS = ['id', 'workerEntry', 'requiresPassword', 'actions', 'documentKind']

const redisSourceIds = supportedAllDataSources.filter(id => clientWorkspaceDescriptor(id).family === 'redis')
const sources = [...supportedSqlDataSources.map(id => [id, () => getSqlDataSource(id)]),
  ...redisSourceIds.map(id => [id, () => getRedisDataSource(id)])]

function assertRegistryConsistency({ modules = hostModules, ai = sourceAiModules, sqlIds = registeredSqlDataSources(), redisIds = registeredRedisDataSources() } = {}) {
  assert.deepEqual(modules.ids(), supportedAllDataSources, 'Shared / Host 来源 ID')
  assert.deepEqual(ai.ids(), supportedAllDataSources, 'Shared / AI 来源 ID 与注册顺序')
  assert.deepEqual(sqlIds, supportedSqlDataSources, 'Shared / SQL Provider 来源 ID')
  assert.deepEqual(redisIds, redisSourceIds, 'Shared / Redis Provider 来源 ID')
  for (const id of supportedAllDataSources) {
    const family = clientWorkspaceDescriptor(id).family
    assert.equal(modules.get(id).family, family, `${id} Host 家族`)
    if (family === 'sql') assert.equal(ai.get(id).key, 'sql', `${id} SQL 工具组`)
  }
  for (const [id, getProvider] of sources) {
    const provider = getProvider()
    const providerRuntime = provider.runtime
    const moduleRuntime = modules.get(id).runtime
    assert.equal(provider.family, modules.get(id).family, `${id} Provider 家族`)
    assert.equal(providerRuntime.id, id, `provider 注册表中 ${id} 的 runtime.id 不匹配`)
    for (const field of RUNTIME_FIELDS) {
      assert.deepEqual(moduleRuntime[field], providerRuntime[field], `modules.ts 的 ${id} runtime.${field} 与 provider 注册表不一致`)
    }
  }
}

test('Shared, Host, AI and isolated Provider registries agree on IDs, families and runtime metadata', () => {
  assertRegistryConsistency()
  for (const id of ['kafka', 'nacos']) assert.throws(() => getSqlDataSource(id), /不是 SQL 数据源/, `${id} 不应进入 SQL 注册表`)
})

test('registry consistency detects a missing source, wrong family, or missing Worker action', () => {
  assert.throws(() => assertRegistryConsistency({ sqlIds: registeredSqlDataSources().slice(1) }), /SQL Provider 来源 ID/)
  assert.throws(() => assertRegistryConsistency({ ai: { ...sourceAiModules, ids: () => sourceAiModules.ids().slice(1) } }), /AI 来源 ID/)
  const overrideRedis = patch => ({ ...hostModules, get: id => id === 'redis' ? { ...hostModules.get(id), ...patch } : hostModules.get(id) })
  assert.throws(() => assertRegistryConsistency({ modules: overrideRedis({ family: 'sql' }) }), /redis Host 家族/)
  const runtime = hostModules.get('redis').runtime
  assert.throws(() => assertRegistryConsistency({ modules: overrideRedis({ runtime: { ...runtime, actions: runtime.actions.slice(1) } }) }), /redis runtime\.actions/)
})

test('Redis advertised capabilities and public Worker actions agree', () => {
  const redis = getRedisDataSource('redis')
  assert.deepEqual(redis.capabilities, clientWorkspaceDescriptor('redis').capabilities)
  assert.deepEqual(redis.runtime.actions, CONNECTION_API_ACTIONS.filter(action => action.startsWith('redis-')))
  assert.deepEqual(hostModules.get('redis').explorer.nativeActions, ['redis-scan', 'redis-key'])
  assert.equal(hostModules.get('redis').execution.mode, 'standard-text')
  assert.equal(redis.recovery.replayCommands, false)
  assert.equal(redis.recovery.uncertainOnInterruption, true)
})

test('两套注册层共享同一份 runtime 声明（对象引用一致）', () => {
  for (const [id, getProvider] of sources) {
    const providerRuntime = getProvider().runtime
    assert.strictEqual(hostModules.get(id).runtime, providerRuntime, `hostModules 的 ${id} runtime 与 provider 注册表不是同一个对象`)
    assert.strictEqual(getSourceRuntime(id), providerRuntime, `getSourceRuntime 的 ${id} runtime 与 provider 注册表不是同一个对象`)
    for (const field of ['workerEntry', 'actions', 'requiresPassword', 'documentKind']) {
      assert.strictEqual(hostModules.get(id).runtime[field], providerRuntime[field], `modules.ts 的 ${id} runtime.${field} 与 provider 注册表不一致`)
    }
  }
})

test('每个来源的 runtime 只在 runtime.mjs 声明一次', () => {
  const read = file => readFileSync(new URL(`../src/host/data-sources/${file}`, import.meta.url), 'utf8')
  for (const id of supportedAllDataSources) {
    assert.match(read(`${id}/module.ts`), /from ['"]\.\/runtime\.mjs['"]/, `${id}/module.ts 必须复用 ./runtime.mjs 的 runtime 声明`)
    assert.doesNotMatch(read(`${id}/module.ts`), /workerEntry:\s*['"]/, `${id}/module.ts 不得自带 runtime 字面量`)
  }
  for (const [id] of sources) {
    assert.match(read(`${id}/index.mjs`), /from ['"]\.\/runtime\.mjs['"]/, `${id}/index.mjs 必须复用 ./runtime.mjs 的 runtime 声明`)
    assert.doesNotMatch(read(`${id}/index.mjs`), /workerEntry:\s*['"]/, `${id}/index.mjs 不得自带 runtime 字面量`)
  }
})

test('runtime 形状校验单源于 runtime-contract.mjs', () => {
  const read = file => readFileSync(new URL(`../src/host/data-sources/${file}`, import.meta.url), 'utf8')
  assert.match(read('runtime-contract.mjs'), /\[a-z0-9-\]\*-worker/, 'runtime-contract.mjs 应持有 workerEntry 形状规则')
  for (const file of ['modules.ts', 'provider-registry.mjs']) {
    assert.match(read(file), /from ['"]\.\/runtime-contract\.mjs['"]/, `${file} 必须复用 runtime-contract.mjs 的形状校验`)
    assert.doesNotMatch(read(file), /\[a-z0-9-\]\*-worker/, `${file} 不得再自带 runtime 形状规则`)
  }
})
