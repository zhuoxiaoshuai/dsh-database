import {ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import {DbTable, type DbColumn} from '../workspace/parts/layout/db-table.tsx'
import {copyText} from '../workspace/parts/feedback/clipboard.ts'
import {downloadBlob} from '../workspace/parts/feedback/download.ts'
import React, { useEffect, useState } from 'react'
import { formatDate } from '../object-detail-pane.tsx'
import { KafkaGroupDetail, KafkaGroupTopicDetail } from './group-detail.tsx'
import { KafkaDescribeTable } from './describe-table.tsx'
import { ConsumptionDrawer } from './consumption-drawer.tsx'
import { kafkaPeekCommand } from './describe.ts'
import { kafkaJsonPreview, kafkaExportText, type KafkaBytesValue } from './message-view.ts'
import type { KafkaGroupMember, KafkaGroupTopicResult, KafkaTopicGroupsResult } from '../../shared/kafka-inspection.ts'
import type { Connection } from '../../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
export type { KafkaGroupResult, KafkaGroupMember, KafkaGroupTopicResult } from '../../shared/kafka-inspection.ts'

type Bytes = KafkaBytesValue
type KafkaMessage = { offset: string; timestamp: string; key: Bytes; value: Bytes; headers: Record<string, Bytes | Bytes[]> }
export type KafkaResult = {
  kind: 'topics' | 'topic-groups' | 'describe' | 'peek' | 'groups' | 'group' | 'group-topics' | 'group-topic' | 'produce'
    | 'topic-config' | 'time-offsets' | 'scan' | 'produce-batch' | 'tombstone' | 'create-topic' | 'set-group-offsets'
    | 'create-partitions' | 'delete-topic' | 'create-acls'
  topics?: string[]
  groups?: string[]
  associations?: KafkaTopicGroupsResult['associations']
  failed?: number
  truncated?: boolean
  resultTruncated?: boolean
  search?: string
  warning?: string
  nextCursor?: string
  topic?: string
  partitions?: { partition: number; leader: number; replicas: number[]; low: string; high: string }[]
  partition?: number
  low?: string
  high?: string
  start?: string
  messages?: KafkaMessage[]
  complete?: boolean
  reason?: string
  elapsedMs?: number
  collectedAt?: string
  executionId?: string
  groupId?: string
  state?: string
  protocol?: string
  protocolType?: string
  members?: KafkaGroupMember[]
  acknowledged?: boolean
  baseOffset?: string
  valueBytes?: number
  configs?: Record<string, { value: string | null; isDefault: boolean }>
  timestamp?: number
  inspected?: number
  nextOffsets?: Record<string, string>
  key?: string | { base64: string }
  header?: { name: string; value: string | { base64: string } }
  ranges?: { partition: number; low: string; high: string; complete: boolean; reason: string }[]
  receipts?: { index: number; partition: number; baseOffset?: string; valueBytes: number; acknowledged: boolean }[]
  failedIndex?: number
  notSent?: number
  status?: string
  message?: string
  cleanupPolicy?: string
  replicationFactor?: number
  partitionCount?: number
  before?: Record<string, string | null>
  after?: Record<string, string>
  replayFrom?: { topic: string; partition: number; offset: string }
  principal?: string
  host?: string
  operations?: string[]
  permission?: string
  created?: number
}

type ObjectKind = 'topic' | 'group'
type OpenObject = (kind: ObjectKind, name: string, sub?: string) => void

function sourceBytes(value: Bytes): string | { base64: string } | undefined {
  if (value.truncated || value.kind === 'null') return undefined
  return value.kind === 'text' ? value.text || '' : { base64: value.base64 || '' }
}

function replayCommand(topic: string, partition: number, message: KafkaMessage): string | undefined {
  const value = sourceBytes(message.value)
  if (value === undefined) return undefined
  const key = sourceBytes(message.key)
  if (message.key.kind !== 'null' && key === undefined) return undefined
  const headers: Record<string, unknown> = {}
  for (const [name, item] of Object.entries(message.headers || {})) {
    const parts = (Array.isArray(item) ? item : [item]).map(sourceBytes)
    if (parts.some(part => part === undefined)) return undefined
    headers[name] = Array.isArray(item) ? parts : parts[0]
  }
  const size = message.value.length + message.key.length + Object.values(message.headers || {}).flatMap(item => Array.isArray(item) ? item : [item]).reduce((sum, item) => sum + item.length, 0)
  if (size > 64 * 1024) return undefined
  return `PRODUCE ${JSON.stringify({ topic, ...(key !== undefined ? { key } : {}), value,
    ...(Object.keys(headers).length ? { headers } : {}), replayFrom: { topic, partition, offset: message.offset } })}`
}

function ScanMessageView({ message, topic, partition, onUse, canWrite }: { message: KafkaMessage; topic: string; partition: number; onUse?(text: string): void; canWrite: boolean }) {
  const replay = replayCommand(topic, partition, message)
  return <details className="db-kafka-msg-item"><summary><span className="db-kafka-msg-offset">分区 {partition} · Offset {message.offset}</span><span className="db-kafka-msg-time">{message.timestamp}</span></summary>
    <article className="db-kafka-message">
      <p><b>Value</b> <code style={{ whiteSpace: 'pre-wrap' }}>{bytesCopy(message.value)}</code></p>
      <p><b>Key</b> <code>{bytesCopy(message.key)}</code></p>
      <div className="db-kafka-message-actions">
        {onUse && <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(topic, partition, { fromOffset: message.offset }))}>从此处查看</button>}
        {onUse && canWrite && replay && <button type="button" className="db-text-button" onClick={() => onUse(replay)}>填入重发草稿</button>}
      </div>
    </article></details>
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function jsonHtml(raw: string): string {
  return escapeHtml(raw).replace(/("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, match => {
    let cls = 'num'
    if (/^"/.test(match)) cls = /:$/.test(match) ? 'key' : 'str'
    else if (/^(true|false|null)$/.test(match)) cls = 'lit'
    return `<span class="j-${cls}">${match}</span>`
  })
}

function bytesCopy(value: Bytes): string {
  return value.kind === 'null' ? 'null' : value.kind === 'text' ? (value.text || '') : `Base64 · ${value.length} B${value.truncated ? '（截断）' : ''}`
}
function bytesSize(value: Bytes): string { return `${value.length} B${value.truncated ? '（截断）' : ''}` }

function peekPreview(value: Bytes): string {
  if (value.kind === 'null') return 'null'
  if (value.length === 0) return '空字节'
  return value.kind === 'text' ? (value.text || '').slice(0, 90) : `Base64 · ${value.length} B`
}

function PeekResult({ result, topic, partition, onUse, canWrite }: { result: KafkaResult; topic: string; partition: number; onUse?(text: string): void; canWrite: boolean }) {
  const messages = result.messages || []
  const [view, setView] = useState<'list' | 'detail'>('list')
  const [selected, setSelected] = useState(0)
  const [tab, setTab] = useState<'value' | 'headers' | 'key'>('value')
  const [showJson, setShowJson] = useState(true)
  const [copyNote, setCopyNote] = useState('')
  const message = messages[Math.min(selected, Math.max(messages.length - 1, 0))]
  const reason = result.reason === 'limit' ? '达到条数上限' : result.reason === 'bytes' ? '达到结果大小上限' : result.reason === 'deadline' ? '超过读取截止时间' : result.reason === 'cancelled' ? '已请求取消' : result.reason === 'error' ? '读取连接中断' : '读取中断'
  const exportJson = () => downloadBlob(kafkaExportText(result), 'kafka-loaded-preview.json', 'application/json;charset=utf-8')
  const nextDraft = () => {
    const last = messages.at(-1)
    if (last && onUse && result.topic) onUse(kafkaPeekCommand(result.topic, partition, { fromOffset: (BigInt(last.offset) + 1n).toString() }))
  }
  const openDetail = (index: number) => { setSelected(index); setTab('value'); setShowJson(true); setView('detail') }
  const copy = async (text: string, label: string) => {
    try { if (!await copyText(text)) throw new Error(); setCopyNote(`${label} 已复制`) } catch { setCopyNote('复制失败，请选中文字复制') }
  }
  const replay = message ? replayCommand(topic, partition, message) : undefined
  const json = message ? kafkaJsonPreview(message.value) : undefined
  useEffect(() => { setView('list'); setSelected(0); setTab('value'); setCopyNote('') }, [result.topic, partition, result.start])
  const columns: DbColumn<KafkaMessage>[] = [
    { key: 'offset', title: 'Offset', width: 96, render: item => <span className="db-mono">{item.offset}</span> },
    { key: 'key', title: 'Key', width: '18%', render: item => <span className="db-mono db-kafka-cell-ellipsis">{peekPreview(item.key)}</span> },
    { key: 'value', title: 'Value 预览', width: '34%', render: item => <span className="db-mono db-kafka-cell-ellipsis">{peekPreview(item.value)}</span> },
    { key: 'time', title: '时间', width: 168, render: item => <span className="db-muted">{item.timestamp}</span> },
    { key: 'actions', title: '操作', width: 168, align: 'right', render: item => <div className="db-kafka-row-actions">
      <button type="button" className="db-text-button" onClick={event => { event.stopPropagation(); openDetail(messages.indexOf(item)) }}>查看</button>
      {onUse && <button type="button" className="db-text-button" onClick={event => { event.stopPropagation(); onUse(kafkaPeekCommand(topic, partition, { fromOffset: item.offset })) }}>从此处查看</button>}
    </div> },
  ]
  return <div className="db-kafka-results db-kafka-result-list db-kafka-peek">
    <div className="db-kafka-peek-meta">
      <span>分区 <b>{partition}</b></span><span>位点 [{result.start ?? '—'}, {result.high ?? '—'})</span><span>读取 <b>{messages.length}</b> 条</span><span>耗时 {result.elapsedMs || 0} ms</span>
      <span className="grow"/>
      {onUse && messages.length > 0 && <button type="button" className="db-text-button" onClick={nextDraft}>下一段草稿</button>}
      <button type="button" className="db-text-button" onClick={exportJson}>导出 JSON</button>
      <button type="button" className="db-text-button" onClick={() => void copy(`${result.topic} / 分区 ${partition} / [${result.start}, ${result.high}) / ${messages.length} 条 / ${result.complete ? '完整' : '未查完'}`, '排障摘要')}>复制摘要</button>
    </div>
    {!result.complete && <p className="db-warning-note">读取未遍历完整范围（{reason}）。LATEST 可能因压缩或 offset 空洞少于指定条数。</p>}
    {view === 'list' ? (messages.length === 0
      ? <p className="db-muted db-query-result-empty">该范围没有消息，可调整起点或分区后重新读取。</p>
      : <DbTable columns={columns} rows={messages} rowKey={item => item.offset} onRowClick={item => openDetail(messages.indexOf(item))} />) : <>
      <div className="db-kafka-peek-detail-bar"><button type="button" className="db-text-button" onClick={() => setView('list')}>← 返回列表</button><span className="db-muted">消息 {selected + 1} / {messages.length}</span></div>
      <div className="db-kfk-msg-split">
        <div className="db-kfk-msg-split-main">
          <DbTable columns={columns} rows={messages} rowKey={item => item.offset} activeKey={message?.offset} onRowClick={item => openDetail(messages.indexOf(item))} />
        </div>
        {message && <aside className="db-kfk-msg-detail">
          <div className="head"><div><b>分区 {partition} · Offset {message.offset}</b><span>{message.timestamp} · {bytesSize(message.value)}</span></div>
            <button type="button" className="db-text-button" onClick={() => void copy(JSON.stringify(message, null, 2), '消息')}>复制</button></div>
          {copyNote && <div className="note" role="status">{copyNote}</div>}
          <div className="tabs" role="tablist" aria-label="消息详情">
            {(['value', 'headers', 'key'] as const).map(item => <button type="button" key={item} role="tab" aria-selected={tab === item} className={tab === item ? 'db-text-button is-active' : 'db-text-button'} onClick={() => setTab(item)}>{item === 'value' ? 'Value' : item === 'headers' ? 'Headers' : 'Key'}</button>)}
          </div>
          <div className="body">
            {tab === 'value' && (message.value.kind === 'null' ? <span className="db-muted">null</span> : message.value.length === 0 ? <span className="db-muted">空字节 · 0 B</span> : <>
              {json !== undefined && <button type="button" className="db-text-button" onClick={() => setShowJson(value => !value)}>{showJson ? '查看原文' : '查看 JSON'}</button>}
              {showJson && json !== undefined ? <pre className="db-kfk-json" dangerouslySetInnerHTML={{ __html: jsonHtml(json) }}/> : <pre className="db-kfk-json">{message.value.kind === 'text' ? message.value.text : `Base64: ${message.value.base64}`}</pre>}
              {message.value.truncated && <span className="db-muted">预览已截断 · {message.value.length} B</span>}
            </>)}
            {tab === 'headers' && (Object.keys(message.headers || {}).length === 0 ? <span className="db-muted">无 Headers</span> : Object.entries(message.headers).map(([name, value]) => <div className="db-kfk-kv" key={name}><b>{name}</b><span className="mono">{(Array.isArray(value) ? value : [value]).map(bytesCopy).join('；')}</span></div>))}
            {tab === 'key' && (message.key.kind === 'null' ? <span className="db-muted">null</span> : <div className="db-kfk-kv"><b>Key</b><span className="mono">{bytesCopy(message.key)}</span><span className="muted">{bytesSize(message.key)}</span></div>)}
          </div>
          <div className="foot">
            {onUse && <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(topic, partition, { fromOffset: message.offset }))}>从此处查看</button>}
            {canWrite && onUse && replay && <button type="button" className="db-text-button" title="填入重发草稿" onClick={() => onUse(replay)}>生成重发草稿（仅 SIT）</button>}
            {!canWrite && <span className="muted">{onUse ? '重发仅在 SIT 开放' : ''}</span>}
          </div>
        </aside>}
      </div>
    </>}
  </div>
}

function nextListCommand(result: KafkaResult): string | undefined {
  if (!result.nextCursor || !/^(0|[1-9]\d*)$/.test(result.nextCursor)) return undefined
  const base = result.kind === 'topics' ? 'TOPICS' : result.kind === 'groups' ? 'GROUPS' : result.kind === 'group-topics' && result.groupId ? `GROUP ${JSON.stringify(result.groupId)} TOPICS` : undefined
  return base ? `${base}${result.search !== undefined && result.kind !== 'group-topics' ? ` SEARCH ${JSON.stringify(result.search)}` : ''} CURSOR ${result.nextCursor}` : undefined
}

function nextPageHint(next: string | undefined, onUse?: (text: string) => void): React.ReactNode {
  if (!next || !onUse) return null
  return <div className="db-kafka-result-more"><span className="db-muted">列表变化可能导致重复或遗漏；需要完整重新遍历时请刷新第一页。</span><button type="button" className="db-text-button" onClick={() => onUse(next)}>下一页草稿</button></div>
}

function TopicResultList({ result, onUse, onOpenObject, grouped = false }: { result: KafkaResult; onUse?: (text: string) => void; onOpenObject?: OpenObject; grouped?: boolean }) {
  const topics = result.topics || []
  const columns: DbColumn<string>[] = [
    { key: 'topic', title: 'Topic', width: '68%', render: topic => <span className="db-mono db-kafka-cell-text">{topic}</span> },
    { key: 'actions', title: '操作', width: 200, align: 'right', render: topic => <div className="db-kafka-row-actions">
      {onOpenObject ? <>
        {grouped && result.groupId && onUse && <button type="button" className="db-text-button" onClick={() => onUse(`GROUP ${JSON.stringify(result.groupId)} TOPIC ${JSON.stringify(topic)}`)}>消费进度</button>}
        <button type="button" className="db-text-button" onClick={() => onOpenObject('topic', topic, 'partitions')}>分区</button>
        <button type="button" className="db-text-button" onClick={() => onOpenObject('topic', topic, 'consumption')}>消费概览</button>
      </> : onUse ? <button type="button" className="db-text-button" onClick={() => onUse(grouped && result.groupId ? `GROUP ${JSON.stringify(result.groupId)} TOPIC ${JSON.stringify(topic)}` : `DESCRIBE ${JSON.stringify(topic)}`)}>查看</button> : null}
    </div> },
  ]
  return <div className="db-kafka-results db-kafka-result-list">
    {result.truncated && <p className="db-muted">本页还有后续页，结果可能不完整。</p>}
    <DbTable columns={columns} rows={topics} rowKey={topic => topic} empty="没有 Topic。" />
    {nextPageHint(nextListCommand(result), onUse)}
  </div>
}

function GroupResultList({ result, onUse, onOpenObject }: { result: KafkaResult; onUse?: (text: string) => void; onOpenObject?: OpenObject }) {
  const groups = result.groups || []
  const columns: DbColumn<string>[] = [
    { key: 'group', title: '消费组', width: '68%', render: group => <span className="db-mono db-kafka-cell-text">{group}</span> },
    { key: 'actions', title: '操作', width: 170, align: 'right', render: group => <div className="db-kafka-row-actions">
      {onOpenObject ? <>
        <button type="button" className="db-text-button" onClick={() => onOpenObject('group', group, 'members')}>成员</button>
        <button type="button" className="db-text-button" onClick={() => onOpenObject('group', group, 'topics')}>Topic 汇总</button>
      </> : onUse ? <button type="button" className="db-text-button" onClick={() => onUse(`GROUP ${JSON.stringify(group)}`)}>查看</button> : null}
    </div> },
  ]
  return <div className="db-kafka-results db-kafka-result-list">
    {result.truncated && <p className="db-muted">本页还有后续页，结果可能不完整。</p>}
    <DbTable columns={columns} rows={groups} rowKey={group => group} empty="没有消费组。" />
    {nextPageHint(nextListCommand(result), onUse)}
  </div>
}

function TopicGroupsResultList({ result, onUse, onOpenObject }: { result: KafkaResult; onUse?: (text: string) => void; onOpenObject?: OpenObject }) {
  const associations = result.associations || []
  type Association = NonNullable<KafkaResult['associations']>[number]
  const columns: DbColumn<Association>[] = [
    { key: 'group', title: '消费组', width: '42%', render: item => <span className="db-mono db-kafka-cell-text">{item.groupId}</span> },
    { key: 'kind', title: '分配', width: 150, render: item => <span className="db-muted">{item.assigned ? '当前分配' : item.committed ? '历史提交' : '—'}</span> },
    { key: 'complete', title: '完整性', width: 100, render: item => <span className="db-muted">{item.complete ? '完整' : '信息不完整'}</span> },
    { key: 'actions', title: '操作', width: 150, align: 'right', render: item => <div className="db-kafka-row-actions">
      {onUse && result.topic && <button type="button" className="db-text-button" onClick={() => onUse(`GROUP ${JSON.stringify(item.groupId)} TOPIC ${JSON.stringify(result.topic)}`)}>消费进度</button>}
      {onOpenObject && <button type="button" className="db-text-button" onClick={() => onOpenObject('group', item.groupId, 'members')}>成员</button>}
    </div> },
  ]
  return <div className="db-kafka-results db-kafka-result-list">
    {result.warning && <p className="db-warning-note">{result.warning}</p>}
    <DbTable columns={columns} rows={associations} rowKey={item => item.groupId} empty={result.complete && !result.resultTruncated ? '未发现关联组。' : '尚未找到关联组，结果不完整。'} />
    {result.nextCursor && onUse && <div className="db-kafka-result-more"><button type="button" className="db-text-button" onClick={() => onUse(`TOPIC_GROUPS ${JSON.stringify(result.topic)} CURSOR ${result.nextCursor}`)}>下一页草稿</button></div>}
  </div>
}

export function KafkaResultView({ result, onUse, canWrite = false, bridge, connection, onOpenObject }: {
  result?: KafkaResult
  onUse?(text: string): void
  canWrite?: boolean
  bridge?: ConnectionWorkspaceBridge
  connection?: Connection
  onOpenObject?: OpenObject
}): React.ReactElement {
  const [drawer, setDrawer] = useState<{ partition: KafkaGroupTopicResult['partitions'][number]; tab: 'lag' | 'history' } | null>(null)
  useEffect(() => { setDrawer(null) }, [result])
  if (!result) return <p className="db-muted db-query-result-empty">执行后在此显示 Kafka 结果。</p>
  const warning = result.resultTruncated ? <p className="db-warning-note">详情达到大小上限，仅显示部分信息。</p> : undefined
  if (result.kind === 'topic-groups') return <TopicGroupsResultList result={result} onUse={onUse} onOpenObject={onOpenObject} />
  if (result.kind === 'topics') return <TopicResultList result={result} onUse={onUse} onOpenObject={onOpenObject} />
  if (result.kind === 'group-topics') return <TopicResultList result={result} onUse={onUse} onOpenObject={onOpenObject} grouped />
  if (result.kind === 'describe') return <div className="db-kafka-results">{warning}{result.warning && <p className="db-warning-note">{result.warning}</p>}<KafkaDescribeTable topic={result.topic || ''} partitions={result.partitions || []} onUse={onUse} /></div>
  if (result.kind === 'groups') return <GroupResultList result={result} onUse={onUse} onOpenObject={onOpenObject} />
  if (result.kind === 'group') return <div className="db-kafka-results">{warning}<KafkaGroupDetail group={{ kind: 'group', groupId: result.groupId || '', state: result.state || '', protocol: result.protocol || '', protocolType: result.protocolType || '', members: result.members || [], complete: result.complete, resultTruncated: result.resultTruncated, warning: result.warning, collectedAt: result.collectedAt }} />{onUse && result.groupId && <button type="button" className="db-text-button" onClick={() => onUse(`GROUP ${JSON.stringify(result.groupId)} TOPICS`)}>关联 Topic 草稿</button>}</div>
  if (result.kind === 'group-topic') {
    const topic = result as unknown as KafkaGroupTopicResult
    return <div className="db-kfk-root db-kafka-results">{warning}{result.warning && <p className="db-warning-note">{result.warning}</p>}
      <KafkaGroupTopicDetail detail={{ kind: 'group-topic', groupId: topic.groupId, topic: topic.topic, state: topic.state, partitions: topic.partitions || [] }}
        heading={false} offsetDraft={false} onUse={onUse} canWrite={canWrite}
        onOpenDrawer={(partition, tab) => setDrawer({ partition, tab })} />
      {drawer && bridge && connection && <ConsumptionDrawer bridge={bridge} connection={connection} topic={topic.topic} groupId={topic.groupId}
        partition={drawer.partition} initialTab={drawer.tab} canWrite={connection.environment === 'sit' && canWrite}
        onUse={onUse} onClose={() => setDrawer(null)} />}
    </div>
  }
  if (result.kind === 'produce') return <div className="db-kafka-results"><p>Broker 已确认发布到 {result.topic} · 分区 {result.partition ?? '未知'}{result.baseOffset !== undefined ? ` · Offset ${result.baseOffset}` : ''}。</p>
    <p className="db-muted">Value {result.valueBytes ?? 0} B。回执不包含消息正文；发布后请按 Key 或业务标识核对消费链路。</p>
    {result.replayFrom && <p className="db-muted">修正来源：{result.replayFrom.topic} / 分区 {result.replayFrom.partition} / Offset {result.replayFrom.offset}</p>}
    {onUse && result.topic && result.partition !== undefined && result.baseOffset !== undefined && <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(result.topic!, result.partition!, { fromOffset: result.baseOffset!, limit: 1 }))}>回读此 Offset 草稿</button>}</div>
  if (result.kind === 'topic-config') return <div className="db-kafka-results"><ResourceHeading title={result.topic} summary="Topic 配置"/>
    <ul>{Object.entries(result.configs || {}).map(([name, item]) => <li key={name}>{name}: {item.value ?? '未知'}{item.isDefault ? '（默认）' : ''}</li>)}</ul></div>
  if (result.kind === 'time-offsets') return <div className="db-kafka-results"><ResourceHeading title={result.topic} summary={formatDate(result.timestamp||0)}/>
    <ul>{(result.partitions as unknown as { partition: number; offset: string; noLaterMessage: boolean }[] || []).map(item => <li key={item.partition}>
      分区 {item.partition} · Offset {item.offset}{item.noLaterMessage ? ' · 该时间之后无消息，定位到末尾' : ''}
      {onUse && <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(result.topic || '', item.partition, { fromOffset: item.offset }))}>查看</button>}
    </li>)}</ul>{onUse && result.topic && <button type="button" className="db-text-button" onClick={() => {
      const parts = (result.partitions as unknown as { partition: number }[] || []).slice(0, 8).map(item => item.partition)
      if (parts.length) onUse(`SCAN ${JSON.stringify({ topic: result.topic, partitions: parts, timestamp: result.timestamp })}`)
    }}>跨分区取样草稿</button>}</div>
  if (result.kind === 'scan') return <div className="db-kafka-results"><p>{result.topic} · 已检查 {result.inspected ?? 0} 条 · 匹配 {result.messages?.length || 0} 条。</p>
    {!result.complete && <p className="db-warning-note">范围未查完（{result.reason || '部分分区未读取'}）；下方续读位置仅适用于本次扫描快照。</p>}
    {onUse && !result.complete && result.nextOffsets && result.topic && result.partitions && <button type="button" className="db-text-button" onClick={() => onUse(`SCAN ${JSON.stringify({ topic: result.topic, partitions: result.partitions, offsets: result.nextOffsets,
      ...(result.key !== undefined ? { key: result.key } : {}), ...(result.header !== undefined ? { header: result.header } : {}) })}`)}>下一段扫描草稿</button>}
    {(result.messages as (KafkaMessage & { partition: number })[] || []).map(message => <ScanMessageView key={`${message.partition}/${message.offset}`} topic={result.topic || ''} partition={message.partition} message={message} onUse={onUse} canWrite={canWrite} />)}</div>
  if (result.kind === 'produce-batch') return <div className="db-kafka-results"><p>{result.topic} · 已确认 {result.receipts?.length || 0} 条 · 未发送 {result.notSent ?? 0} 条。</p>
    {result.failedIndex !== undefined && <p className="db-warning-note">第 {result.failedIndex + 1} 条：{result.status === 'unknown' ? '结果未知，请先核对。' : '未确认发布。'}</p>}
    <ul>{(result.receipts || []).map(item => <li key={item.index}>第 {item.index + 1} 条 · 分区 {item.partition}{item.baseOffset ? ` · Offset ${item.baseOffset}` : ''}
      {onUse && item.baseOffset && <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(result.topic || '', item.partition, { fromOffset: item.baseOffset!, limit: 1 }))}>回读</button>}</li>)}</ul></div>
  if (result.kind === 'tombstone') return <div className="db-kafka-results"><p>墓碑已获 Broker 确认：{result.topic} · 分区 {result.partition ?? '未知'}{result.baseOffset ? ` · Offset ${result.baseOffset}` : ''}。</p><p className="db-muted">历史记录的压缩异步发生；请按业务协议核对效果。</p></div>
  if (result.kind === 'create-topic') return <div className="db-kafka-results"><p>已创建 {result.topic} · {result.partitionCount ?? '未知'} 个分区 · {result.cleanupPolicy}。</p>{onUse && <button type="button" className="db-text-button" onClick={() => onUse(`DESCRIBE ${JSON.stringify(result.topic)}`)}>查看 Topic 草稿</button>}</div>
  if (result.kind === 'set-group-offsets') return <div className="db-kafka-results"><p>{result.groupId} / {result.topic} · 位点调整后已回读。</p>
    <ul>{Object.entries(result.after || {}).map(([partition, offset]) => <li key={partition}>分区 {partition}: {result.before?.[partition] ?? '未提交'} → {offset}</li>)}</ul></div>
  if (result.kind === 'create-partitions') return <div className="db-kafka-results"><p>已调整 {result.topic} · 目标 {result.partitionCount ?? '未知'} 个分区。</p>{result.message && <p className="db-muted">{result.message}</p>}{onUse && result.topic && <button type="button" className="db-text-button" onClick={() => onUse(`DESCRIBE ${JSON.stringify(result.topic)}`)}>查看 Topic 草稿</button>}</div>
  if (result.kind === 'delete-topic') return <div className="db-kafka-results"><p>已删除 {result.topic}。</p>{result.message && <p className="db-muted">{result.message}</p>}</div>
  if (result.kind === 'create-acls') return <div className="db-kafka-results"><p>ACL 创建请求已提交{result.created !== undefined ? ` · 已创建 ${result.created} 条` : ''}。</p>{(result.principal || result.host || result.permission || result.operations?.length) && <p className="db-muted">{[result.principal, result.host, result.permission, result.operations?.join(', ')].filter(Boolean).join(' · ')}</p>}{result.message && <p className="db-muted">{result.message}</p>}</div>
  if (result.kind !== 'peek') { const unsupported: never = result.kind; throw new Error(`无法显示 Kafka 结果：${unsupported}`) }
  return <PeekResult result={result} topic={result.topic || ''} partition={result.partition || 0} onUse={onUse} canWrite={canWrite}/>
}