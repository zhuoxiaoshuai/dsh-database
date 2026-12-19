import React from 'react'
import { createRoot } from 'react-dom/client'
import { KafkaOverview } from '../../src/client/kafka/overview.tsx'
import { KafkaQueryWorkspace } from '../../src/client/kafka/query-workspace.tsx'
import '../../src/client/style.css'

const parts = Array.from({ length: 12 }, (_, i) => {
  const high = [108220, 106880, 107004, 108760, 107410, 106290, 108040, 107860, 107220, 108380, 107640, 107980][i]
  return { partition: i, leader: (i % 3) + 1, low: '0', high: String(high), replicas: [(i % 3) + 1, ((i + 1) % 3) + 1, ((i + 2) % 3) + 1], isr: [(i % 3) + 1, ((i + 1) % 3) + 1], offlineReplicas: [], health: '正常' }
})
const lags = [5220, 3460, 592, 5640, 510, 250, 4920, 160, 120, 80, 40, 0]
const hosts = ['10.2.0.14', '10.2.0.14', '10.2.0.18', '10.2.0.22', '10.2.0.18', '10.2.0.22', '10.2.0.14', '10.2.0.18', '10.2.0.22', '10.2.0.14', '10.2.0.18', '']
const topic = 'prod.audit.trail'
const bridge: any = {
  explorer: async (_c: unknown, action: string, input: any) => {
    if (action === 'list') {
      if (input.parent === 'folder:groups') return { sourceId: 'kafka', complete: true, nodes: ['audit-indexer', 'settlement-writer', 'behavior-etl'].map(name => ({ ref: `group:${name}`, title: name, kind: 'group', metadata: {} })) }
      return { sourceId: 'kafka', complete: true, nodes: [
        { ref: `topic:${topic}`, title: topic, kind: 'topic', metadata: { partitionCount: 12, replicationFactor: 3, health: '正常' } },
        { ref: 'topic:prod.app.log', title: 'prod.app.log', kind: 'topic', metadata: { partitionCount: 6, replicationFactor: 3, health: '正常' } },
        { ref: 'topic:__consumer_offsets', title: '__consumer_offsets', kind: 'topic', metadata: { partitionCount: 50, replicationFactor: 3, health: '正常' } },
      ] }
    }
    if (action !== 'read') return { sourceId: 'kafka', nodes: [], complete: true }
    if (input.ref.startsWith('topic-groups:')) return { kind: 'topic-groups', topic, associations: [
      { groupId: 'audit-indexer', assigned: true, committed: true, complete: true },
      { groupId: 'settlement-writer', assigned: true, committed: true, complete: true },
      { groupId: 'behavior-etl', assigned: false, committed: true, complete: true }], complete: true, failed: 0, scanned: 3, collectedAt: new Date().toISOString() }
    if (input.ref.startsWith('group-summary:')) { const known = lags.reduce((a, b) => a + b, 0); return { kind: 'group-summary', groupId: 'audit-indexer', topics: [{ topic, assignedPartitions: 12, totalLag: String(known), knownLag: String(known), knownPartitions: 12, partitionCount: 12, complete: true, abnormalPartitions: 9, uncommittedPartitions: 0 }], topicCount: 1, totalLag: String(known), knownLag: String(known), knownPartitions: 12, partitionCount: 12, complete: true, abnormalPartitions: 9, uncommittedPartitions: 0, collectedAt: new Date().toISOString() } }
    if (input.ref.startsWith('gtopic:')) { const groupId = decodeURIComponent(input.ref.split(':')[1]); return { kind: 'group-topic', groupId, topic, state: 'Stable', complete: true, partitions: parts.map((p, i) => ({ partition: i, earliest: '0', current: String(Number(p.high) - (groupId === 'audit-indexer' ? lags[i] : lags[i] * 2)), end: p.high, lag: String(groupId === 'audit-indexer' ? lags[i] : lags[i] * 2), host: hosts[i], consumer: hosts[i], status: 'normal' })), collectedAt: new Date().toISOString() } }
    if (input.ref.startsWith('group:')) return { kind: 'group', groupId: 'audit-indexer', state: 'Stable', protocol: 'range', protocolType: 'consumer', complete: true, members: [
      { memberId: 'm1', clientId: 'audit-worker-1', clientHost: '/10.2.0.14', assignment: { [topic]: [0, 1, 2, 3] } },
      { memberId: 'm2', clientId: 'audit-worker-2', clientHost: '/10.2.0.18', assignment: { [topic]: [4, 5, 6, 7] } },
      { memberId: 'm3', clientId: 'audit-worker-3', clientHost: '/10.2.0.22', assignment: { [topic]: [8, 9, 10, 11] } }] }
    return { kind: 'describe', topic, partitions: parts, collectedAt: new Date().toISOString() }
  },
  executions: async () => ({ items: [] }),
  templates: async () => ({ items: [] }),
}
const connection: any = { id: 'k1', generation: 'g1', dialect: 'kafka', name: 'prod.kafka-01', environment: 'sit', database: '', live: true, health: 'ready' }
const view = new URLSearchParams(location.search).get('view') || 'topic'
const group = view === 'group' ? 'audit-indexer' : undefined
const relation = view === 'relation' ? { root: 'groups', sequence: 1, kind: 'group-topic' as const, ref: `gtopic:audit-indexer:${topic}`, title: `audit-indexer · ${topic}` } : undefined
function Preview() {
  const [text, setText] = React.useState('SELECT partition, offset, timestamp, key, value\nFROM "prod.audit.trail"\nLIMIT 50;')
  const Result = React.useMemo(() => function Result() { return <p className="db-muted">查询结果预览</p> }, [])
  return <div className="db-workbench" style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    {view.startsWith('query')
      ? <KafkaQueryWorkspace bridge={bridge} connection={connection} value={text} onChange={setText} onUse={() => {}} Result={Result}
          editorContext={{ topics: [topic, 'prod.app.log'], groups: ['audit-indexer', 'settlement-writer'] }}/>
      : <KafkaOverview bridge={bridge} connection={connection} catalog={group || relation ? 'groups' : 'topics'} topic={view === 'catalog' ? undefined : (group || relation ? undefined : topic)} group={group} selection={relation} onUse={() => {}} active/>}
  </div>
}
createRoot(document.getElementById('app')!).render(<Preview />)
