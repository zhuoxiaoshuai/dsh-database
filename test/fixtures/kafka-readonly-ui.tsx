import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchFixture } from './workbench-fixture.tsx'
import { KafkaGroupMembers } from '../../src/client/kafka/inspection-panels.tsx'
import '../../src/client/style.css'

type Choice = { root: 'topics' | 'groups'; ref: string; title: string; kind: 'topic' | 'group'; sequence: number }
const state = { runs: 0, calls: [] as any[], lagMode: 'queued' as 'queued' | 'clear' | 'unknown', groupTopics: ['orders'], backlog: false, backlogTracking: false, started: 0, aborted: 0, pending: [] as (() => void)[] }
let document = { sourceId: 'kafka', text: '', context: {}, revision: 1, controller: 'ai' }
const topics = [{ ref: 'topic:orders', title: 'orders', kind: 'topic', hasChildren: false }]
const archivedTopic = { ref: 'topic:orders-archive', title: 'orders-archive', kind: 'topic', hasChildren: false }
const owners = [
  { partition: 0, groupId: 'billing', clientId: 'billing-worker', host: '/10.10.1.11', memberId: 'billing-member-1' },
  { partition: 1, groupId: 'billing', clientId: 'billing-worker-2', host: '/10.20.1.12', memberId: 'billing-member-2' },
]
const group = { ref: 'group:billing', title: 'billing', kind: 'group', hasChildren: true }
const summaryTopics = (groupId = 'billing') => (groupId === 'billing-backlog' ? state.groupTopics : ['orders']).map(topic => ({ topic, assignedPartitions: 2, totalLag: state.lagMode === 'clear' ? '0' : '2', knownLag: state.lagMode === 'clear' ? '0' : '2', knownPartitions: 2, partitionCount: 2, complete: true, abnormalPartitions: state.lagMode === 'clear' ? 0 : 1, uncommittedPartitions: 0 }))
const peek = { kind: 'peek', topic: 'orders', partition: 0, start: '0', high: '3', low: '0', complete: false, reason: 'limit', messages: [
  { offset: '0', timestamp: '1', key: { kind: 'null', length: 0 }, value: { kind: 'text', length: 7, text: '{"a":1}' }, headers: {} },
  { offset: '1', timestamp: '2', key: { kind: 'text', length: 0, text: '' }, value: { kind: 'binary', length: 99999, base64: '/w==', truncated: true }, headers: {} },
] }
const run = async (text: string) => {
  state.runs += 1
  if (text.startsWith('PRODUCE_BATCH')) return { kind: 'produce-batch', topic: 'orders', status: 'succeeded', receipts: [
    { index: 0, partition: 0, baseOffset: '43', valueBytes: 1, acknowledged: true },
  ] }
  if (text.startsWith('TOMBSTONE')) return { kind: 'tombstone', topic: 'orders', partition: 0, baseOffset: '44', acknowledged: true }
  if (text.startsWith('CREATE_TOPIC')) return { kind: 'create-topic', topic: 'dsh-test-ui', partitionCount: 1, replicationFactor: 1, cleanupPolicy: 'compact', acknowledged: true }
  if (text.startsWith('SET_GROUP_OFFSETS')) return { kind: 'set-group-offsets', groupId: 'billing', topic: 'orders', partitions: [{ partition: 0, previous: '1', target: '0', committed: '0' }] }
  if (text.startsWith('SCAN')) return { kind: 'scan', topic: 'orders', partitions: [0], messages: [], inspected: 1, nextOffsets: { 0: '1' }, complete: false, reason: 'limit' }
  if (text.startsWith('PRODUCE')) return { kind: 'produce', topic: 'orders', partition: 0, baseOffset: '42', valueBytes: 5, acknowledged: true }
  if (text.startsWith('PEEK')) return peek
  if (text.startsWith('TOPICS')) return { kind: 'topics', topics: ['orders'], truncated: true, nextCursor: '100', search: 'order' }
  if (text.startsWith('GROUPS')) return { kind: 'groups', groups: ['billing', 'billing-backlog'], truncated: false }
  if (text.startsWith('GROUP ') && text.includes(' TOPIC ')) return { kind: 'group-topic', groupId: 'billing', topic: 'orders', state: 'Stable', complete: true, partitions: [{ partition: 0, earliest: '0', current: '1', end: '3', lag: '2', consumer: 'billing-worker', status: 'normal' }] }
  return { kind: 'group', groupId: 'billing', state: 'Empty', members: [] }
}
type SavedKnowledge = { id: string; connectionId: string; text: string; title: string; summary: string; tags: string[]; version: number; updatedAt: string; analysis?: { operation: string } }
const knowledge = new Map<string, SavedKnowledge>()
let knowledgeSequence = 0
const savedTemplates = async (action: string, input: any) => {
  if (action === 'knowledge-search') return { items: [...knowledge.values()].filter(item => item.connectionId === input.connectionId).map(item => ({ ...item })) }
  if (action === 'knowledge-get') {
    const item = knowledge.get(input.id)
    if (!item || item.connectionId !== input.connectionId) throw new Error('查询不存在或已被删除。')
    return { ...item }
  }
  if (action === 'knowledge-publish') {
    if (input.id) {
      const existing = knowledge.get(input.id)
      if (!existing || existing.connectionId !== input.connectionId) throw new Error('查询不存在或已被删除。')
      if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) throw new Error('查询已在别处更新，请先刷新。')
      const next = { ...existing, text: input.text, title: input.title?.trim() || existing.title, summary: input.summary ?? existing.summary, tags: input.tags ?? existing.tags, version: existing.version + 1, updatedAt: new Date().toISOString() }
      knowledge.set(existing.id, next)
      return { ...next }
    }
    const duplicate = [...knowledge.values()].find(item => item.connectionId === input.connectionId && item.text === input.text)
    if (duplicate) return { ...duplicate }
    const next = { id: `k${++knowledgeSequence}`, connectionId: input.connectionId, text: input.text, title: input.title?.trim() || '未命名查询', summary: input.summary || '', tags: input.tags || [], version: 1, updatedAt: new Date().toISOString(), analysis: input.analysis }
    knowledge.set(next.id, next)
    return { ...next }
  }
  if (action === 'knowledge-archive') {
    const existing = knowledge.get(input.id)
    if (existing && input.archiveGuard !== undefined && existing.version !== input.archiveGuard) throw new Error('查询状态已变化，请刷新后再试。')
    knowledge.delete(input.id)
    return {}
  }
  return { id: 'k1', text: input.text, title: input.title || '测试经验', summary: '', tags: [], version: 1, analysis: { operation: 'PEEK' } }
}
const bridge = {
  mode: 'host', tables: () => [], catalog: async () => ({ items: [] }), executeText: async (_connection: unknown, text: string) => ({ ...await run(text), executionStatus: 'succeeded', executionId: `fixture-${state.runs}` }),
  explorer: async (_connection: unknown, action: string, input: any, signal?: AbortSignal) => {
    state.calls.push({ action, input })
    if (action === 'read') {
      if (input.ref.startsWith('topic-owners:')) return {kind:'topic-owners',topic:'orders',owners,scannedGroups:1,failed:0,complete:true,collectedAt:new Date().toISOString()}
      if (input.ref.startsWith('topic-groups:')) return {kind:'topic-groups',topic:'orders',associations:[{groupId:'billing',assigned:true,committed:true,complete:true}],complete:true,failed:0,scanned:1,collectedAt:new Date().toISOString()}
      if (input.ref.startsWith('gtopic:')) {
        const topic = decodeURIComponent(input.ref.slice(input.ref.lastIndexOf(':') + 1))
        const call = { action, input, topic, signal, aborted: false }
        state.calls.push(call)
        if (state.backlog || state.backlogTracking && topic.startsWith('topic-')) {
          state.started += 1
          signal?.addEventListener('abort', () => { call.aborted = true; state.aborted += 1 }, { once: true })
          if (state.backlog && state.started <= 4) await new Promise((resolve, reject) => {
            state.pending.push(resolve)
            signal?.addEventListener('abort', () => reject(new DOMException('Kafka 读取已取消。', 'AbortError')), { once: true })
          })
        }
        return {kind:'group-topic',groupId:'billing',topic,state:'Stable',complete:true,partitions:[
        {partition:0,earliest:'0',current:state.lagMode === 'clear' ? '3' : '1',end:'3',lag:state.lagMode === 'clear' ? '0' : '2',consumer:'billing-worker',consumerId:'billing-member-1',clientId:'billing-worker',host:'/10.10.1.11',status:'normal'},
        {partition:1,earliest:'0',current:'3',end:'3',lag:'0',consumer:'billing-worker-2',consumerId:'billing-member-2',clientId:'billing-worker-2',host:'/10.20.1.12',status:'normal'},
      ],collectedAt:new Date().toISOString()}
      }
      if (input.ref.startsWith('group-summary:')) {
        if (input.ref === 'group-summary:billing-backlog') {
          if (state.backlog || state.backlogTracking) {
            const call = { action, input, topic: 'summary', signal, aborted: false }
            state.calls.push(call)
            state.started += 1
            signal?.addEventListener('abort', () => { call.aborted = true; state.aborted += 1 }, { once: true })
            if (state.backlog) await new Promise((resolve, reject) => {
              state.pending.push(resolve)
              signal?.addEventListener('abort', () => reject(new DOMException('Kafka 读取已取消。', 'AbortError')), { once: true })
            })
          }
          return {kind:'group-summary',groupId:'billing-backlog',topics:summaryTopics('billing-backlog'),topicCount:state.groupTopics.length,totalLag:'16',knownLag:'16',knownPartitions:16,partitionCount:16,complete:true,abnormalPartitions:0,uncommittedPartitions:0,collectedAt:new Date().toISOString()}
        }
        return state.lagMode === 'unknown'
        ? {kind:'group-summary',groupId:'billing',topics:[{topic:'orders',assignedPartitions:2,totalLag:null,knownLag:'0',knownPartitions:1,partitionCount:2,complete:false,abnormalPartitions:0,uncommittedPartitions:0}],topicCount:1,totalLag:null,knownLag:'0',knownPartitions:1,partitionCount:2,complete:false,abnormalPartitions:0,uncommittedPartitions:0,collectedAt:new Date().toISOString(),warning:'消费汇总不完整。'}
        : {kind:'group-summary',groupId:'billing',topics:summaryTopics(),topicCount:1,totalLag:state.lagMode === 'clear' ? '0' : '2',knownLag:state.lagMode === 'clear' ? '0' : '2',knownPartitions:2,partitionCount:2,complete:true,abnormalPartitions:state.lagMode === 'clear' ? 0 : 1,uncommittedPartitions:0,collectedAt:new Date().toISOString()}
      }
      return input.ref.startsWith('group:') ? { kind: 'group', groupId: decodeURIComponent(input.ref.slice('group:'.length)), state: 'Stable', protocol: 'range', protocolType: 'consumer', complete: true, members: [
        { memberId: 'billing-member-1', clientId: 'billing-worker', clientHost: '/10.10.1.11', assignment: { orders: [0] } },
        { memberId: 'billing-member-2', clientId: 'billing-worker-2', clientHost: '/10.20.1.12', assignment: { orders: [1] } },
        { memberId: 'billing-member-3', clientId: 'billing-worker-3', clientHost: '/10.30.1.13', assignment: {} },
        { memberId: 'billing-member-4', clientId: 'billing-worker-4', clientHost: '/10.40.1.14', assignment: {}, assignmentKnown: false },
      ] }
        : { kind: 'describe', topic: 'orders', partitions: [{ partition: 0, leader: 1, low: '0', high: '3', replicas: [1], isr:[1], health:'正常' }] }
    }
    if (input.parent === 'folder:groups') return { sourceId: 'kafka', nodes: [group], complete: true }
    if (input.parent === 'group:billing') {
      return { sourceId: 'kafka', nodes: [{ ref: 'gtopic:billing:orders', title: 'orders', kind: 'group-topic', hasChildren: false }], complete: true }
    }
    if (input.search === 'order') return { sourceId: 'kafka', nodes: [topics[0], archivedTopic], complete: true }
    return { sourceId: 'kafka', nodes: String((_connection as any).generation).endsWith('x') ? [{ ref: 'topic:fresh', title: 'fresh', kind: 'topic', hasChildren: false }] : topics, complete: true }
  },
  executions: async (action: string, input: any) => {
    if (action === 'execution-wait') { await new Promise(resolve => setTimeout(resolve, 300)); return { items: [], events: [], revision: 0 } }
    if (action === 'execution-document-get') return { document }
    if (action === 'execution-document-update') { document = { ...document, text: input.text, revision: document.revision + 1, controller: 'user' }; return { document } }
    if (action === 'execution-document-control') { document = { ...document, controller: input.controller, revision: document.revision + 1 }; return { document } }
    if (action === 'execution-document-run') return run(document.text)
    return { items: [] }
  },
  templates: savedTemplates,
}
function Fixture() {
  const [live,setLive]=useState(true)
  const [generation, setGeneration] = useState('g1'), [catalogRoot, setRoot] = useState('topics'), [refreshToken, refresh] = useState(0)
  const [selection, setSelection] = useState<Choice>()
  const connection = { id: 'k1', generation, dialect: 'kafka', name: 'Kafka fixture', environment: 'sit', database: '', live, health: 'ready' }
  ;(window as any).kafkaFixture = { state, setLive, setLag: (mode: 'queued' | 'clear' | 'unknown') => { state.lagMode = mode }, savedQueries: () => [...knowledge.values()] }
  // 左侧目录树由工作台提供；fixture 用一个按钮模拟点选，验证右侧只负责打开详情。
  const choose = (root: Choice['root'], ref: string, title: string, kind: Choice['kind']) => {
    setRoot(root)
    setSelection(previous => ({ root, ref, title, kind, sequence: (previous?.sequence || 0) + 1 }))
  }
  return <><header style={{ height: 40 }}>
    <button onClick={() => choose('topics', 'topic:orders', 'orders', 'topic')}>选择 orders</button>
    <button onClick={() => choose('topics', 'topic:orders-archive', 'orders-archive', 'topic')}>选择 orders-archive</button>
    <button onClick={() => choose('groups', 'group:billing', 'billing', 'group')}>选择 billing</button>
    <button onClick={() => refresh(value => value + 1)}>刷新作用域</button>
    <button onClick={() => { document = { ...document, text: '', revision: 1 }; setGeneration(value => value + 'x') }}>模拟重连</button>
  </header><div className="db-workbench" style={{ height: 'calc(100vh - 40px)' }}><WorkbenchFixture connection={connection as any} bridge={bridge as any} label="Kafka 工作区" /></div></>
}
function BacklogCancellationFixture() {
  const [groupId, setGroupId] = useState('billing')
  const connection = { id: 'k1', generation: 'g1', dialect: 'kafka', name: 'Kafka fixture', environment: 'sit', database: '', live: true, health: 'ready' }
  ;(window as any).kafkaFixture = { state, setBacklogTopics: (names: string[]) => {
    state.groupTopics = names; state.backlog = false; state.backlogTracking = false; state.started = 0; state.aborted = 0; state.pending.length = 0
  }, startBacklog: () => { state.backlog = true; state.backlogTracking = true; state.started = 0; state.aborted = 0; state.pending.length = 0 }, stopHangingBacklog: () => { state.backlog = false }, releaseBacklogTopics: () => { for (const release of state.pending.splice(0)) release() } }
  return <><header style={{ height: 40 }}>
    <button onClick={() => setGroupId('billing')}>选择 billing</button>
    <button onClick={() => setGroupId('billing-backlog')}>选择积压组</button>
    <output data-testid="current-group">{groupId}</output>
  </header><div aria-label="Kafka 工作区" style={{ height: 'calc(100vh - 40px)' }}><KafkaGroupMembers key={groupId} bridge={bridge as any} connection={connection as any} groupId={groupId}/></div></>
}
createRoot(window.document.getElementById('app')!).render(new URLSearchParams(window.location.search).has('b37') ? <BacklogCancellationFixture/> : <Fixture />)
