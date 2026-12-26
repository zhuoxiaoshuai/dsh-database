import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionTreeList } from '../../src/client/workspace/shell/connection-tree-list.tsx'
import { KafkaCatalogList } from '../../src/client/kafka/catalog-list.tsx'
import { KafkaCatalogTree } from '../../src/client/kafka/catalog-tree.tsx'
import { KafkaTopicPartitions } from '../../src/client/kafka/topic-partitions.tsx'
import type { Connection, WorkspaceBridge } from '../../src/shared/workbench.ts'
import '../../src/client/style.css'

const fixture = window as any
const kafkaTreeProbe = { scrolls: [] as any[] }
const params = new URLSearchParams(window.location.search)
fixture.holdFirstList = params.get('hold') === '1'
const connection = (id: string, dialect = 'kafka'): Connection => ({
  id,
  generation: 'g1',
  name: id,
  dialect,
  environment: 'sit',
  database: '',
  live: true,
  health: 'ready',
} as Connection)

function ConnectionTreeCase() {
  const [folders, setFolders] = useState<any[]>([])
  const [connections, setConnections] = useState<any[]>([])
  fixture.reviewFix = {
    setDeepFolders: () => setFolders(Array.from({ length: 5 }, (_, index) => ({
      id: `deep-${index + 1}`,
      name: `L${index + 1}`,
      ...(index ? { parentId: `deep-${index}` } : {}),
    }))),
    // 只就地改夹具数据，不触发父组件重渲染：草稿组件保持同一实例，才能区分 finished 锁是否重置。
    allowDeepDraft: () => {
      const deepest = folders.find(folder => folder.id === 'deep-5')
      if (deepest) delete deepest.parentId
    },
  }
  return <div className="db-workbench" style={{ height: '100%' }}>
    <div style={{ width: 420, height: '100%', overflow: 'auto' }}>
      <ConnectionTreeList
        connections={connections}
        folders={folders}
        activeId=""
        search=""
        onAddConnection={() => undefined}
        onArrange={(nextConnections, nextFolders) => {
          setConnections(nextConnections)
          setFolders(nextFolders)
          return true
        }}
        renderConnection={item => <div data-connection-id={item.id}>{item.name}</div>}
      />
    </div>
    <button id="outside" style={{ marginLeft: 24 }}>树外按钮</button>
    <output id="state" hidden>{JSON.stringify(folders)}</output>
  </div>
}

function KafkaListCase() {
  const [active, setActive] = useState(true)
  const [live, setLive] = useState(true)
  const probe = useRef({ topicListCalls: 0 }).current
  fixture.reviewFix = {
    setActive,
    setLive,
    probe,
  }
  const bridge = {
    explorer: async (_connection: Connection, _action: string, input: any, signal: AbortSignal) => {
      if (input.parent === 'folder:groups') return { nodes: [], complete: true }
      probe.topicListCalls += 1
      if (probe.topicListCalls === 1) {
        if (fixture.holdFirstList) {
          await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }))
        }
        throw new Error('FIRST_LIST_FAILED')
      }
      return { nodes: [{ ref: 'topic:recovered', title: 'recovered-topic', kind: 'topic', hasChildren: false }], complete: true }
    },
  } as unknown as WorkspaceBridge
  const item = { ...connection('b19-list'), live }
  return <div data-fixture-case="b19" data-active={String(active)} data-live={String(live)}>
    <KafkaCatalogList bridge={bridge} connection={item} mode="topics" active={active} onOpen={() => undefined}/>
  </div>
}

function KafkaPartitionsCase() {
  const probe = useRef({ reads: [] as string[] }).current
  fixture.reviewFix = { probe }
  const bridge = {
    explorer: async (_connection: Connection, action: string, input: any) => {
      if (action !== 'read') throw new Error('unexpected action')
      probe.reads.push(input.ref)
      if (input.ref.startsWith('topic-groups:')) {
        return {
          kind: 'topic-groups',
          topic: 'orders',
          associations: [
            { groupId: 'good', assigned: true, committed: true, complete: true },
            { groupId: 'bad', assigned: true, committed: true, complete: true },
          ],
          complete: true,
          failed: 0,
          scanned: 2,
        }
      }
      if (input.ref.startsWith('gtopic:good:')) {
        return {
          kind: 'group-topic',
          groupId: 'good',
          topic: 'orders',
          complete: true,
          partitions: [{ partition: 0, lag: '4', host: '/10.0.0.1' }],
        }
      }
      if (input.ref.startsWith('gtopic:bad:')) throw new Error('BAD_GROUP_FAILED')
      throw new Error(`unexpected ref ${input.ref}`)
    },
  } as unknown as WorkspaceBridge
  return <div data-fixture-case="b21">
    <KafkaTopicPartitions
      bridge={bridge}
      connection={connection('b21-partitions')}
      topic="orders"
      partitions={[
        { partition: 0, leader: 1, replicas: [1, 2], isr: [1, 2], low: '0', high: '12' },
        { partition: 1, leader: 1, replicas: [1, 2], isr: [1, 2], low: '0', high: '3' },
      ]}
    />
  </div>
}

function KafkaTreeRoot({ id, bridge, selection, onSelect }: {
  id: string
  bridge: WorkspaceBridge
  selection?: any
  onSelect(selection: any): void
}) {
  return <div className="db-object-sidebar" data-fixture-root={id} style={{ height: 260, overflow: 'auto', marginBottom: 16 }}>
    <KafkaCatalogTree
      bridge={bridge}
      connection={connection(id)}
      selection={selection}
      onSelectObject={(_root, next) => onSelect({ ...next, sequence: Date.now() })}
    />
  </div>
}

function KafkaTreeCase() {
  const [first, setFirst] = useState<any>()
  const [second, setSecond] = useState<any>()
  const makeBridge = (): WorkspaceBridge => ({
    explorer: async () => ({ nodes: [
      { ref: 'topic:orders-decoy', title: 'orders', kind: 'topic', hasChildren: false },
      { ref: 'topic:orders', title: 'orders', kind: 'topic', hasChildren: false },
    ], complete: true }),
  } as unknown as WorkspaceBridge)
  fixture.reviewFix = kafkaTreeProbe
  return <div data-fixture-case="b45">
    <KafkaTreeRoot id="connection-a" bridge={makeBridge()} selection={first} onSelect={setFirst}/>
    <KafkaTreeRoot id="connection-b" bridge={makeBridge()} selection={second} onSelect={setSecond}/>
  </div>
}

const testCase = params.get('case')
const component = testCase === 'b16' ? <ConnectionTreeCase/>
  : testCase === 'b19' ? <KafkaListCase/>
    : testCase === 'b21' ? <KafkaPartitionsCase/>
      : testCase === 'b45' ? <KafkaTreeCase/>
        : <div>unknown case</div>
createRoot(document.getElementById('app')!).render(component)
