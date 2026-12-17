import React, { useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { useKafkaInspection } from '../../src/client/kafka/inspection-panels.tsx'
// The audit build only exports this existing private hook; its implementation is unchanged.
import { __auditUseRead } from '../../src/client/nacos/workspace.tsx'
import { TabHost } from '../../src/client/workspace/tab-host.tsx'

const api = window as any
api.kafkaCalls = []; api.nacosCalls = []
const binding = { id: 'connection', generation: 'g1', dialect: 'kafka', live: true, environment: 'sit', database: 'app', name: 'Controlled' } as any
const kafkaBridges = [0, 1].map(version => ({ mode: 'host', connections: [], tables: () => [], execute: async () => ({}), explorer: (_c: unknown, _action: unknown, input: unknown, signal: AbortSignal) => {
  return new Promise(resolve => api.kafkaCalls.push({ version, input, signal, resolve }))
} } as any))
const root = createRoot(document.getElementById('kafka')!)
function KafkaRead({ live, version }: { live: boolean; version: number }) {
  const read = useKafkaInspection(kafkaBridges[version], { ...binding, live }, 'group:one')
  api.kafkaState = { busy: read.busy, error: read.error, hasValue: read.value !== undefined, value: read.value }
  return <pre>{JSON.stringify(api.kafkaState)}</pre>
}
api.mountKafka = (live: boolean, version = 0, key = 'live') => flushSync(() => root.render(<KafkaRead key={key} live={live} version={version} />))

/** 每个 scope 一个独立页签 runtime，等价于生产 TabHost 给每个页签的上下文。 */
function scopedNavigation() {
  const tabs = [{ id: 'nacos', kind: 'config' }] as any
  const runtimes = new Map()
  const runtimeFor = (id: string) => {
    let runtime = runtimes.get(id)
    if (!runtime) { runtime = { memory: new Map(), usage: new Map(), touched: Date.now() }; runtimes.set(id, runtime) }
    return runtime
  }
  return {
    tabs, active: 'nacos', runtimeFor, runtimeMap: { current: runtimes },
    subscribeBudget: () => () => {}, notifyBudget() {}, touch() {},
  } as any
}
function ScopedNacos({ scope, namespace }: { scope: string; namespace: string }) {
  const navigation = useMemo(scopedNavigation, [scope])
  return <TabHost tabs={navigation.tabs} active="nacos" navigation={navigation} renderTab={() => <NacosRead scope={scope} namespace={namespace} />} />
}
const nacosRoot = createRoot(document.getElementById('nacos')!)
const nacosBridge = { mode: 'host', connections: [], tables: () => [], execute: async () => ({}), sourceRequest: async (_c: unknown, _a: unknown, input: any) => {
  api.nacosCalls.push(input); return { items: [{ name: input.namespaceId || 'public' }] }
} } as any
function NacosRead({ scope, namespace }: { scope: string; namespace: string }) {
  const read = __auditUseRead(nacosBridge, { ...binding, dialect: 'nacos' }, 'nacos-configs', { namespaceId: namespace })
  api.nacosStates ??= {}; api.nacosStates[scope] = { busy: read.busy, error: read.error, value: read.value }
  return <pre>{JSON.stringify(api.nacosStates[scope])}</pre>
}
api.mountNacos = (scope: string, namespace = scope) => flushSync(() => nacosRoot.render(<ScopedNacos key={scope} scope={scope} namespace={namespace} />))
api.unmount = () => { flushSync(() => { root.unmount(); nacosRoot.unmount() }) }