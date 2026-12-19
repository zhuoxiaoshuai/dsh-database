import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Database, FileCode2, Lock, RotateCcw, Search, Terminal, X, Zap } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { KafkaNameInput, KafkaPartitionInput, useKafkaPartitions } from './builder-candidates.tsx'
import { Button } from '../workspace/parts/controls/button.tsx'
import type { CommandToolbarContext } from '../workspace/source/source-workspace.tsx'
import {
  ACL_OPERATIONS, byteDraft, generateKafkaCommand, kafkaBuilderOperations, messageDraft, needsPartitionCandidates, newBuilderDraft, partitionDraft, needsGroup as kafkaNeedsGroup, needsTopic as kafkaNeedsTopic,
  type BuilderDraft, type BuilderKind, type ByteDraft, type MessageDraft,
} from './builder-model.ts'
import { trapDialogTabKey } from './dialog-focus.ts'

const FAVORITES: { kind: BuilderKind; label: string }[] = [
  { kind: 'peek', label: '读取消息' }, { kind: 'describe', label: 'Topic 详情' },
  { kind: 'group-topic', label: '消费进度' }, { kind: 'time-offsets', label: '分区水位' },
]
const GROUP_TITLES: Record<string, string> = { view: '查看', read: '读取', change: '变更' }
const READ_KINDS: BuilderKind[] = ['peek', 'scan']
const isWrite = (kind: BuilderKind) => !!((kafkaBuilderOperations.find(item => item.kind === kind) as { write?: boolean } | undefined)?.write)

function ByteField({ label, value, onChange, disabled }: { label: string; value: ByteDraft; onChange(next: ByteDraft): void; disabled?: boolean }) {
  return <div className="db-kfk-qc-field">
    <label>{label}
      <select aria-label={`${label} 编码`} value={value.encoding} disabled={disabled} onChange={event => onChange({ ...value, encoding: event.target.value as 'utf8' | 'base64' })}>
        <option value="utf8">UTF-8</option><option value="base64">Base64</option>
      </select>
    </label>
    <input aria-label={`${label} 值`} disabled={disabled} value={value.value} onChange={event => onChange({ ...value, value: event.target.value })}/>
  </div>
}

function MessageFields({ prefix, value, onChange, tombstone, partitions = [] }: { prefix: string; value: MessageDraft; onChange(next: MessageDraft): void; tombstone?: boolean; partitions?: readonly number[] }) {
  const set = (patch: Partial<MessageDraft>) => onChange({ ...value, ...patch })
  return <>
    {!tombstone && <ByteField label={`${prefix} Value`} value={value.value} onChange={next => set({ value: next })}/>}
    <div className="db-kfk-qc-field"><label><span>Key</span><span><input type="checkbox" checked={tombstone ? true : value.keyEnabled} disabled={tombstone} onChange={event => set({ keyEnabled: event.target.checked })}/> {tombstone ? '必填' : '启用'}</span></label>
      {(tombstone || value.keyEnabled) && <input aria-label={`${prefix} Key 值`} value={value.key.value} onChange={event => set({ key: { ...value.key, value: event.target.value } })}/>}</div>
    <div className="db-kfk-qc-field"><label><span>分区</span><span><input type="checkbox" checked={value.partitionEnabled} onChange={event => set({ partitionEnabled: event.target.checked })}/> 指定</span></label>
      {value.partitionEnabled && <KafkaPartitionInput value={value.partition} onChange={partition => set({ partition })} candidates={partitions} label={`${prefix} 分区`}/>}</div>
    <div className="db-kfk-qc-field"><label><span>Headers</span><span><input type="checkbox" checked={value.headersEnabled} onChange={event => set({ headersEnabled: event.target.checked })}/> 启用</span></label>
      {value.headersEnabled && <div className="db-kfk-qc-fields">
        {value.headers.map((header, index) => <div className="db-kfk-qc-row" key={index}>
          <input aria-label={`${prefix} Header 名称 ${index + 1}`} placeholder="名称" value={header.name} onChange={event => { const headers = [...value.headers]; headers[index] = { ...header, name: event.target.value }; set({ headers }) }}/>
          <div style={{ display: 'flex', gap: 6 }}><input aria-label={`${prefix} Header 值 ${index + 1}`} placeholder="值" value={header.bytes.value} onChange={event => { const headers = [...value.headers]; headers[index] = { ...header, bytes: { ...header.bytes, value: event.target.value } }; set({ headers }) }}/><button type="button" className="db-kfk-btn sm" onClick={() => set({ headers: value.headers.filter((_, i) => i !== index) })}>删除</button></div>
        </div>)}
        <button type="button" className="db-kfk-btn sm" onClick={() => set({ headers: [...value.headers, { name: '', bytes: byteDraft() }] })}>添加 Header</button>
      </div>}
    </div>
  </>
}

export function QuickCreateDialog({ bridge, connection, open, onClose, onFill, onExecute }: {
  bridge: WorkspaceBridge
  connection: Connection
  open: boolean
  onClose(): void
  /** 写入编辑器，不执行 */
  onFill(command: string): void
  /** 仅读操作：写入并执行 */
  onExecute?(command: string): void
}): React.ReactElement | null {
  const [kind, setKind] = useState<BuilderKind>('peek')
  const [draft, setDraft] = useState<BuilderDraft>(() => newBuilderDraft('peek'))
  const [search, setSearch] = useState('')
  const [touched, setTouched] = useState(false)
  const [showList, setShowList] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const canWrite = connection.environment === 'sit'
  const meta = kafkaBuilderOperations.find(item => item.kind === kind)!
  const write = isWrite(kind)
  const locked = write && !canWrite
  const generated = useMemo(() => generateKafkaCommand(kind, draft), [kind, draft])
  const defaults = useMemo(() => newBuilderDraft(kind), [kind])
  const dirty = JSON.stringify(draft) !== JSON.stringify(defaults)
  const firstError = Object.values(generated.errors)[0]
  const err = (path: string) => touched ? generated.errors[path] : undefined

  const partitionFields = needsPartitionCandidates(kind, draft)
  const partitions = useKafkaPartitions(bridge, connection, draft.topic, open && partitionFields)

  useEffect(() => {
    if (!open) return
    previous.current = document.activeElement as HTMLElement | null
    setSearch(''); setTouched(false); setShowList(false)
    setKind('peek'); setDraft(newBuilderDraft('peek'))
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeRef.current(); return }
      trapDialogTabKey(event, panelRef.current)
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = overflow
      const target = previous.current
      if (target && document.contains(target)) target.focus()
    }
  }, [open])

  if (!open) return null
  const set = (patch: Partial<BuilderDraft>) => { setDraft(previous => ({ ...previous, ...patch })); setTouched(true) }
  const pick = (next: BuilderKind) => {
    if (isWrite(next) && !canWrite) return
    setKind(next); setDraft(newBuilderDraft(next)); setTouched(false); setShowList(false); panelRef.current?.focus()
  }
  const q = search.trim().toLowerCase()
  const filtered = kafkaBuilderOperations.filter(item => !q || `${item.label} ${item.command} ${item.kind}`.toLowerCase().includes(q))
  const groups = ['view', 'read', 'change'] as const
  const groupOf = (item: typeof kafkaBuilderOperations[number]) => isWrite(item.kind) ? 'change' : READ_KINDS.includes(item.kind) ? 'read' : 'view'

  const partitionNote = partitionFields && (partitions.loading || partitions.error)
    ? <div className="db-kfk-qc-field"><span className="db-muted" role="status">{partitions.loading ? '正在读取分区候选…' : <>{partitions.error} <button type="button" className="db-kfk-btn sm" onClick={partitions.retry}>重试分区读取</button></>}</span></div>
    : null
  const kindFields = () => {
    const needsTopic = kafkaNeedsTopic(kind)
    const needsGroup = kafkaNeedsGroup(kind)
    return <>
      {needsTopic && <div className="db-kfk-qc-field"><label>Topic</label>{kind === 'create-topic'
        ? <input aria-label="Topic" value={draft.topic} onChange={event => set({ topic: event.target.value })} placeholder="orders-events"/>
        : <KafkaNameInput bridge={bridge} connection={connection} category="topics" value={draft.topic} onChange={topic => set({ topic })} label="Topic"/>}{err('topic') && <span className="err">{err('topic')}</span>}</div>}
      {needsGroup && <div className="db-kfk-qc-field"><label>消费组</label><KafkaNameInput bridge={bridge} connection={connection} category="groups" value={draft.groupId} onChange={groupId => set({ groupId })} label="消费组"/>{err('groupId') && <span className="err">{err('groupId')}</span>}</div>}
      {(kind === 'topics' || kind === 'groups') && <div className="db-kfk-qc-field"><label>名称筛选</label><input aria-label="名称筛选" value={draft.search} onChange={event => set({ search: event.target.value })}/>{err('search') && <span className="err">{err('search')}</span>}</div>}
      {['topics', 'groups', 'topic-groups', 'group-topics'].includes(kind) && <div className="db-kfk-qc-field"><label>分页游标</label><input aria-label="分页游标" value={draft.cursor} onChange={event => set({ cursor: event.target.value })}/>{err('cursor') && <span className="err">{err('cursor')}</span>}</div>}
      {kind === 'peek' && <>
        <div className="db-kfk-qc-row">
          <div className="db-kfk-qc-field"><label>分区</label><KafkaPartitionInput value={draft.partition} onChange={partition => set({ partition })} candidates={partitions.items} label="分区"/>{err('partition') && <span className="err">{err('partition')}</span>}</div>
          <div className="db-kfk-qc-field"><label>起点</label><select aria-label="起点" value={draft.from} onChange={event => set({ from: event.target.value as BuilderDraft['from'] })}><option value="latest">latest（末尾）</option><option value="beginning">beginning（最早）</option><option value="offset">指定 Offset</option></select></div>
        </div>
        {draft.from === 'offset' && <div className="db-kfk-qc-field"><label>起始 Offset</label><input aria-label="起始 Offset" value={draft.offset} onChange={event => set({ offset: event.target.value })}/>{err('offset') && <span className="err">{err('offset')}</span>}</div>}
        <div className="db-kfk-qc-field"><label>返回条数</label>
          <div className="db-kfk-qc-limit">
            <input aria-label="返回条数" value={draft.limit} onChange={event => set({ limit: event.target.value })}/>
            <div className="db-kfk-qc-chips">{[10, 20, 50, 100].map(value => <button type="button" key={value} className={`db-kfk-qc-chip${draft.limit === String(value) ? ' on' : ''}`} onClick={() => set({ limit: String(value) })}>{value}</button>)}</div>
          </div>{err('limit') && <span className="err">{err('limit')}</span>}
        </div>
        {partitionNote}
      </>}
      {kind === 'time-offsets' && <div className="db-kfk-qc-field"><label>时间</label><input aria-label="时间" type="datetime-local" value={draft.time} onChange={event => set({ time: event.target.value })}/>{err('time') && <span className="err">{err('time')}</span>}</div>}
      {(kind === 'scan' || kind === 'set-group-offsets') && <>
        <div className="db-kfk-qc-field"><label>目标方式</label><select aria-label="目标方式" value={draft.targetMode} onChange={event => set({ targetMode: event.target.value as 'offset' | 'time' })}><option value="time">按时间</option><option value="offset">按 Offset</option></select></div>
        {draft.targetMode === 'time' && <div className="db-kfk-qc-field"><label>时间</label><input aria-label="时间" type="datetime-local" value={draft.time} onChange={event => set({ time: event.target.value })}/>{err('time') && <span className="err">{err('time')}</span>}</div>}
        {draft.partitions.map((row, index) => <div className="db-kfk-qc-row" key={index}>
          <div className="db-kfk-qc-field"><label>分区 {index + 1}</label><KafkaPartitionInput value={row.partition} onChange={partition => { const partitions = [...draft.partitions]; partitions[index] = { ...row, partition }; set({ partitions }) }} candidates={partitions.items} label={`分区 ${index + 1}`}/>{err(`partitions.${index}.partition`) && <span className="err">{err(`partitions.${index}.partition`)}</span>}</div>
          {kind === 'set-group-offsets' && draft.targetMode === 'offset' && <div className="db-kfk-qc-field"><label>目标 Offset</label><input aria-label={`目标 Offset ${index + 1}`} value={row.offset} onChange={event => { const partitions = [...draft.partitions]; partitions[index] = { ...row, offset: event.target.value }; set({ partitions }) }}/>{err(`partitions.${index}.offset`) && <span className="err">{err(`partitions.${index}.offset`)}</span>}</div>}
          {kind === 'set-group-offsets' && <div className="db-kfk-qc-field"><label>期望当前位点</label><input aria-label={`期望当前位点 ${index + 1}`} value={row.expected} disabled={row.uncommitted} onChange={event => { const partitions = [...draft.partitions]; partitions[index] = { ...row, expected: event.target.value }; set({ partitions }) }}/></div>}
          <button type="button" className="db-kfk-btn sm" onClick={() => set({ partitions: draft.partitions.filter((_, i) => i !== index) })}>移除</button>
        </div>)}
        {err('partitions') && <span className="err">{err('partitions')}</span>}
        {draft.partitions.length < 8 && <button type="button" className="db-kfk-btn sm" onClick={() => set({ partitions: [...draft.partitions, partitionDraft()] })}>添加分区</button>}
        {partitionNote}
        {kind === 'scan' && <div className="db-kfk-qc-row">
          <div className="db-kfk-qc-field"><label>Key 过滤 <input type="checkbox" checked={draft.keyEnabled} onChange={event => set({ keyEnabled: event.target.checked })}/></label>
            {draft.keyEnabled && <input aria-label="Key 过滤值" value={draft.key.value} onChange={event => set({ key: { ...draft.key, value: event.target.value } })}/>}</div>
          <div className="db-kfk-qc-field"><label>Header 过滤 <input type="checkbox" checked={draft.headerEnabled} onChange={event => set({ headerEnabled: event.target.checked })}/></label>
            {draft.headerEnabled && <div className="db-kfk-qc-row"><input aria-label="Header 名称" placeholder="名称" value={draft.header.name} onChange={event => set({ header: { ...draft.header, name: event.target.value } })}/><input aria-label="Header 值" placeholder="值" value={draft.header.bytes.value} onChange={event => set({ header: { ...draft.header, bytes: { ...draft.header.bytes, value: event.target.value } } })}/></div>}</div>
        </div>}
      </>}
      {(kind === 'produce' || kind === 'tombstone') && <>{partitionNote}<MessageFields prefix="消息" value={draft.message} onChange={message => set({ message })} tombstone={kind === 'tombstone'} partitions={partitions.items}/></>}
      {kind === 'produce-batch' && <>
        {partitionNote}
        {draft.messages.map((message, index) => <div key={index} className="db-kfk-qc-field" style={{ border: '1px solid var(--kfk-grid)', borderRadius: 9, padding: 10 }}>
          <label>消息 {index + 1}<button type="button" className="db-kfk-btn sm" onClick={() => set({ messages: draft.messages.filter((_, i) => i !== index) })}>移除</button></label>
          <MessageFields prefix={`消息 ${index + 1}`} value={message} onChange={next => { const messages = [...draft.messages]; messages[index] = next; set({ messages }) }} partitions={partitions.items}/>
        </div>)}
        {draft.messages.length < 10 && <button type="button" className="db-kfk-btn sm" onClick={() => set({ messages: [...draft.messages, messageDraft()] })}>添加消息</button>}
        {err('messages') && <span className="err">{err('messages')}</span>}
      </>}
      {kind === 'create-topic' && <div className="db-kfk-qc-row">
        <div className="db-kfk-qc-field"><label>分区数</label><input aria-label="分区数" value={draft.partitionCount} onChange={event => set({ partitionCount: event.target.value })}/>{err('partitionCount') && <span className="err">{err('partitionCount')}</span>}</div>
        <div className="db-kfk-qc-field"><label>副本因子</label><input aria-label="副本因子" value={draft.replicationFactor} onChange={event => set({ replicationFactor: event.target.value })}/>{err('replicationFactor') && <span className="err">{err('replicationFactor')}</span>}</div>
        <div className="db-kfk-qc-field"><label>清理策略</label><select aria-label="清理策略" value={draft.cleanupPolicy} onChange={event => set({ cleanupPolicy: event.target.value as 'delete' | 'compact' })}><option value="delete">delete</option><option value="compact">compact</option></select></div>
      </div>}
      {kind === 'create-partitions' && <div className="db-kfk-qc-field"><label>分区总数</label><input aria-label="分区总数" value={draft.partitionCount} onChange={event => set({ partitionCount: event.target.value })}/>{err('partitionCount') && <span className="err">{err('partitionCount')}</span>}</div>}
      {kind === 'create-acls' && <>
        <div className="db-kfk-qc-row">
          <div className="db-kfk-qc-field"><label>Principal</label><input aria-label="Principal" value={draft.principal} onChange={event => set({ principal: event.target.value })}/>{err('principal') && <span className="err">{err('principal')}</span>}</div>
          <div className="db-kfk-qc-field"><label>Host</label><input aria-label="Host" value={draft.aclHost} onChange={event => set({ aclHost: event.target.value })}/></div>
          <div className="db-kfk-qc-field"><label>Permission</label><select aria-label="Permission" value={draft.aclPermission} onChange={event => set({ aclPermission: event.target.value as 'allow' | 'deny' })}><option value="allow">allow</option><option value="deny">deny</option></select></div>
        </div>
        <div className="db-kfk-qc-field"><label>Operations</label><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{ACL_OPERATIONS.map(op => <label key={op} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={draft.aclOperations.includes(op)} onChange={event => set({ aclOperations: event.target.checked ? [...draft.aclOperations, op] : draft.aclOperations.filter(item => item !== op) })}/>{op}</label>)}</div>{err('aclOperations') && <span className="err">{err('aclOperations')}</span>}</div>
      </>}
    </>
  }

  const fill = () => {
    setTouched(true)
    if (!generated.command || locked) return
    onFill(generated.command); closeRef.current()
  }
  const fillRun = () => {
    setTouched(true)
    if (!generated.command || locked || write || !onExecute) return
    onExecute(generated.command); closeRef.current()
  }

  return <>
    <div className="db-kfk-qc-scrim" onClick={onClose} aria-hidden="true"/>
    <div ref={panelRef} className={`db-kfk-root db-kfk-qc-panel${showList ? ' show-list' : ''}`} role="dialog" aria-modal="true" aria-label="快速创建" tabIndex={-1}>
      <div className="db-kfk-qc-head">
        <span className="db-kfk-qc-head-ic"><Zap size={17} strokeWidth={1.9} aria-hidden="true"/></span>
        <span className="db-kfk-qc-head-t">快速创建</span>
        <span className="env"><Lock size={11} aria-hidden="true"/>{canWrite ? 'SIT · 可变更' : `${(connection.environment || 'PROD').toUpperCase()} · 只读`}</span>
        <button type="button" className="db-kfk-qc-close" aria-label="关闭快速创建" onClick={onClose}><X size={17} aria-hidden="true"/></button>
      </div>
      <div className="db-kfk-qc-shell">
        <aside className="db-kfk-qc-side">
          <div className="db-kfk-qc-side-top">
            <div className="db-kfk-qc-search"><Search size={14} aria-hidden="true"/><input aria-label="搜索命令" placeholder="搜索命令" value={search} onChange={event => setSearch(event.target.value)}/></div>
          </div>
          <div className="db-kfk-qc-scroll">
            {!q && <>
              <div className="db-kfk-qc-sec">常用</div>
              <div className="db-kfk-qc-favs">{FAVORITES.map(item => <button type="button" key={item.kind} className={`db-kfk-qc-fav${kind === item.kind ? ' on' : ''}`} onClick={() => pick(item.kind)}><i><Database size={12} aria-hidden="true"/></i><span>{item.label}</span></button>)}</div>
            </>}
            {groups.map(group => {
              const rows = filtered.filter(item => groupOf(item) === group)
              if (!rows.length) return null
              return <React.Fragment key={group}>
                <div className="db-kfk-qc-sec">{GROUP_TITLES[group]}{group === 'change' && !canWrite && <Lock size={11} aria-label="非 SIT 已锁定"/>}</div>
                {rows.map(item => {
                  const lockedItem = isWrite(item.kind) && !canWrite
                  return <button type="button" key={item.kind} disabled={lockedItem} className={`db-kfk-qc-item${kind === item.kind ? ' on' : ''}${lockedItem ? ' locked' : ''}`} onClick={() => pick(item.kind)}>
                    <span className={`db-kfk-qc-mini ${group === 'view' ? 'info' : group === 'change' ? 'warn' : ''}`}><Terminal size={12} aria-hidden="true"/></span>
                    <span className="name">{item.label}</span>
                    {lockedItem && <Lock size={12} aria-hidden="true"/>}
                  </button>
                })}
              </React.Fragment>
            })}
            {!filtered.length && <div className="db-kfk-empty"><span>没有匹配的命令</span></div>}
          </div>
        </aside>
        <div className="db-kfk-qc-main">
          <div className="db-kfk-qc-main-scroll">
            <button type="button" className="db-kfk-btn ghost sm db-kfk-qc-back" onClick={() => setShowList(true)}>← 命令列表</button>
            <div className="db-kfk-qc-hero">
              <span className={`db-kfk-qc-hero-ic${write ? ' warn' : READ_KINDS.includes(kind) ? '' : ' info'}`}>{write ? <Lock size={20} aria-hidden="true"/> : <FileCode2 size={20} aria-hidden="true"/>}</span>
              <div>
                <div className="db-kfk-qc-hero-title">{meta.label}<span className="db-kfk-qc-code">{meta.command}</span></div>
              </div>
            </div>
            <div className="db-kfk-qc-sec-head"><span>参数</span>{dirty && <button type="button" className="reset" onClick={() => { setDraft(newBuilderDraft(kind)); setTouched(false) }}><RotateCcw size={12} aria-hidden="true"/> 恢复默认</button>}</div>
            <div className="db-kfk-qc-fields">{kindFields()}</div>
            {Object.keys(generated.errors).length > 0 && touched && firstError && <div className="db-kfk-qc-field" style={{ marginTop: 10 }}><span className="err" role="alert">{firstError}</span></div>}
          </div>
          <div className="db-kfk-qc-foot">
            <div className="db-kfk-qc-preview">
              <div className="db-kfk-qc-preview-head"><FileCode2 size={13} aria-hidden="true"/>命令预览</div>
              <pre>{generated.command || '—'}</pre>
              {locked && <div className="db-kfk-qc-write"><Lock size={13} aria-hidden="true"/><span>非 SIT 环境已锁定变更类操作，仅可查看与读取。</span></div>}
              {write && canWrite && <div className="db-kfk-qc-write"><Lock size={13} aria-hidden="true"/><span>变更操作只填入编辑器，执行前仍需确认。</span></div>}
            </div>
            <div className="db-kfk-qc-foot-actions">
              <button type="button" className="db-kfk-qc-btn" disabled={!generated.command || locked} onClick={fill}>填入编辑器</button>
              {!write && onExecute && <button type="button" className="db-kfk-qc-btn primary" disabled={!generated.command || locked} onClick={fillRun}>填入并执行</button>}
            </div>
          </div>
        </div>
      </div>
    </div>
  </>
}

/** 标准命令页工具栏里的「快速创建指令」：复用同一个快速创建弹层，填入或直接执行当前命令页。 */
export function KafkaCommandToolbar({ bridge, connection, setText, run, busy, live, active }: CommandToolbarContext): React.ReactElement {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      if (busy || !live) return
      event.preventDefault()
      setOpen(value => !value)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, busy, live])
  useEffect(() => { if (!active) setOpen(false) }, [active])
  const ensureNewline = (command: string) => command.endsWith('\n') ? command : `${command}\n`
  return <>
    <Button variant="text" className="db-kfk-quick-action" disabled={busy || !live} title="快速创建 Kafka 指令（Ctrl/⌘ K）" onClick={() => setOpen(true)}>
      <Zap size={14} aria-hidden="true"/><span>快速创建指令</span>
    </Button>
    <QuickCreateDialog bridge={bridge} connection={connection} open={open} onClose={() => setOpen(false)}
      onFill={command => setText(ensureNewline(command))}
      onExecute={command => { const value = ensureNewline(command); setText(value); run(value, { source: 'quick-create' }) }} />
  </>
}