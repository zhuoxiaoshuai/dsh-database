import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CheckCircle2, Clock3, Copy, Database, LoaderCircle, Lock, RefreshCw, X } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'
import { kafkaPeekCommand } from './describe.ts'
import {
  LAGD_PAGE, kafkaBytesSize, kafkaBytesText, kafkaTimeFull, kafkaTimeText, lagdEmptyMeta, lagdNextCursor, lagdParsePeek,
  lagdReplayCommand, lagdSortDedupe, lagdStatusKind, lagdWindow, parseOffset, type LagdMessage, type LagdPartition, type LagdTab,
} from './lagd-model.ts'

type Props = {
  bridge: WorkspaceBridge
  connection: Connection
  topic: string
  groupId: string
  partition: LagdPartition
  initialTab?: LagdTab
  canWrite?: boolean
  onUse?(text: string): void
  onClose(): void
}

function renderJson(text: string): React.ReactNode {
  let pretty = text
  try { pretty = JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
  const parts: React.ReactNode[] = []
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g
  let last = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = re.exec(pretty))) {
    if (match.index > last) parts.push(pretty.slice(last, match.index))
    if (match[1] !== undefined) {
      if (match[2] !== undefined) parts.push(<span key={index++} className="jk">{match[1]}</span>, match[2])
      else parts.push(<span key={index++} className="js">{match[1]}</span>)
    } else if (match[3] !== undefined) parts.push(<span key={index++} className="jn">{match[3]}</span>)
    else parts.push(<span key={index++} className="jn">{match[4]}</span>)
    last = match.index + match[0].length
  }
  if (last < pretty.length) parts.push(pretty.slice(last))
  return parts
}

function bytesView(value: LagdMessage['value'], raw = false): React.ReactNode {
  if (!value || value.kind === 'null') return <span className="sb-muted">null</span>
  if (value.kind === 'text') {
    const text = value.text || ''
    return raw ? <pre className="db-kfk-lagd-json">{renderJson(text)}</pre> : <span>{text || '空字符串'}</span>
  }
  const b64 = value.base64 || ''
  if (!b64) return '空字节 · 0 B'
  return raw ? <pre className="db-kfk-lagd-json">{b64.length > 20000 ? `${b64.slice(0, 20000)}\n…` : b64}</pre> : <span>Base64（{value.length ?? b64.length} B）</span>
}

function jsonPreview(value: LagdMessage['value']): string {
  if (!value || value.kind === 'null') return 'null'
  if (value.kind === 'text') return value.text || ''
  return `base64:${value.base64 || ''}`
}

export function ConsumptionDrawer({ bridge, connection, topic, groupId, partition, initialTab = 'lag', canWrite = false, onUse, onClose }: Props): React.ReactElement {
  const [tab, setTab] = useState<LagdTab>(initialTab)
  const [messages, setMessages] = useState<LagdMessage[]>([])
  const messagesRef = useRef<LagdMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [cursor, setCursor] = useState<bigint | null>(null)
  const [done, setDone] = useState(false)
  const [detailOffset, setDetailOffset] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<'value' | 'headers' | 'key'>('value')
  const [copyNote, setCopyNote] = useState('')
  const panelRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController>()
  const previousFocus = useRef<HTMLElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const generation = useRef(0)
  const inFlight = useRef(false)
  const meta = lagdEmptyMeta(partition)
  const status = lagdStatusKind(partition.status)
  const current = parseOffset(partition.current), earliest = parseOffset(partition.earliest), end = parseOffset(partition.end)
  const lagCount = meta ? meta.end - meta.current : null
  const historyCount = meta ? meta.current - meta.earliest : null
  const zero = tab === 'lag' ? (lagCount === 0n) : (historyCount === 0n)
  const invalidMeta = !meta || status !== 'normal'

  useEffect(() => {
    previousFocus.current = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panelRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeRef.current(); return }
      if (event.key !== 'Tab') return
      const nodes = panelRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      if (!nodes?.length) return
      const first = nodes[0], last = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = overflow
      const target = previousFocus.current
      if (target && document.contains(target)) target.focus()
    }
  }, [])

  const close = useCallback(() => { abortRef.current?.abort(); onClose() }, [onClose])

  const fetchPage = useCallback(async (targetTab: LagdTab, nextCursor: bigint | null, append: boolean) => {
    if (inFlight.current) return
    if (!current || earliest === null || end === null || current === null || status !== 'normal') return
    const win = lagdWindow(targetTab, current, earliest, end, nextCursor, LAGD_PAGE)
    if (!win) { setDone(true); return }
    if (!bridge.executeText) { setError('当前运行环境不支持读取消息。'); setDone(true); return }
    const myGen = ++generation.current
    const controller = new AbortController()
    abortRef.current = controller
    inFlight.current = true
    if (append) setLoadingMore(true); else { setLoading(true); messagesRef.current = []; setMessages([]); setDetailOffset(null) }
    setError(''); setWarning('')
    try {
      const raw = await bridge.executeText(connection, kafkaPeekCommand(topic, partition.partition, { fromOffset: win.fromOffset, limit: win.limit }), {}, controller.signal)
      if (controller.signal.aborted || generation.current !== myGen) return
      const page = lagdParsePeek(raw)
      if (page.warning) setWarning(page.warning)
      const sorted = lagdSortDedupe(targetTab, page.messages)
      const merged = append ? lagdSortDedupe(targetTab, [...messagesRef.current, ...sorted]) : sorted
      messagesRef.current = merged
      setMessages(merged)
      const boundary = lagdNextCursor(targetTab, nextCursor, merged)
      const fallback = targetTab === 'lag' ? (BigInt(win.fromOffset) + BigInt(win.limit)) : BigInt(win.fromOffset)
      const next = boundary !== null ? (targetTab === 'lag' ? (boundary > fallback ? boundary : fallback) : (boundary < fallback ? boundary : fallback)) : fallback
      setCursor(next)
      const finished = targetTab === 'lag' ? next >= end : next <= earliest
      setDone(finished || (!sorted.length && !append))
    } catch (caught) {
      if (!controller.signal.aborted && generation.current === myGen) setError(caught instanceof Error ? caught.message : '读取消息失败。')
    } finally {
      if (generation.current === myGen) { inFlight.current = false; setLoading(false); setLoadingMore(false) }
    }
  }, [bridge, connection, topic, partition.partition, current, earliest, end, status])

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab, partition.partition, groupId, topic])

  useEffect(() => {
    abortRef.current?.abort()
    generation.current += 1
    inFlight.current = false
    setCursor(null); setDone(false); messagesRef.current = []; setMessages([]); setError(''); setWarning(''); setDetailOffset(null); setLoading(false); setLoadingMore(false)
    if (invalidMeta) return
    const count = tab === 'lag' ? lagCount : historyCount
    if (count === 0n) { setDone(true); return }
    void fetchPage(tab, null, false)
    return () => { abortRef.current?.abort(); generation.current += 1; inFlight.current = false }
  }, [tab, partition.partition, groupId, topic, connection.id, connection.generation, invalidMeta, lagCount, historyCount])

  const detail = detailOffset != null ? messages.find(item => item.offset === detailOffset) : undefined
  const more = !done && !zero && !invalidMeta
  const total = tab === 'lag' ? lagCount : historyCount
  const fmtOffset = (value: bigint | null) => value == null ? '—' : value.toLocaleString('en-US')

  const switchTab = (next: LagdTab) => {
    if (next === tab) return
    abortRef.current?.abort(); inFlight.current = false
    setDetailOffset(null); setTab(next)
  }

  const copyMessage = async (message: LagdMessage) => {
    try { await copyText(JSON.stringify(message, null, 2)); setCopyNote('已复制'); setTimeout(() => setCopyNote(''), 1500) }
    catch { setCopyNote('复制失败'); setTimeout(() => setCopyNote(''), 1500) }
  }

  const replay = detail ? lagdReplayCommand(topic, partition.partition, detail) : undefined
  const totalGauge = current !== null && earliest !== null && end !== null ? (() => {
    const span = end - earliest
    if (span <= 0n) return { hist: 0, lag: 0 }
    return { hist: Math.max(0, Math.min(100, Number((current - earliest) * 1000n / span) / 10)), lag: Math.max(0, Math.min(100, Number((end - current) * 1000n / span) / 10)) }
  })() : { hist: 0, lag: 0 }

  return <>
    <div className="db-kfk-lagd-scrim" onClick={close} aria-hidden="true"/>
    <aside ref={panelRef} className={`db-kfk-root db-kfk-lagd-drawer db-kfk-lagd-tab-${tab}`} role="dialog" aria-modal="true" aria-label="消费消息" tabIndex={-1}>
      <div className="db-kfk-lagd-head">
        <span className="db-kfk-lagd-hic"><Database size={18} strokeWidth={1.8} aria-hidden="true"/></span>
        <div className="db-kfk-lagd-htxt">
          <h3>消费消息</h3>
          <div className="db-kfk-lagd-ctx">
            <span className="mono">{groupId}</span><span>/</span><span className="mono">{topic}</span>
            <span className="part">分区 {partition.partition}</span>
          </div>
        </div>
        <span className="db-kfk-lagd-ro" title="只读读取：使用临时消费组 PEEK，不提交或重置位点"><Lock size={12} aria-hidden="true"/><span>只读读取</span></span>
        <button type="button" className="db-kfk-iconbtn" aria-label="关闭消费消息" onClick={close}><X size={17} aria-hidden="true"/></button>
      </div>
      <div className="db-kfk-lagd-tabs" role="tablist" aria-label="消息范围">
        <button type="button" role="tab" aria-selected={tab === 'lag'} className={`db-kfk-lagd-tab amber${tab === 'lag' ? ' on' : ''}${lagCount === 0n ? ' green' : ''}`} onClick={() => switchTab('lag')}>
          积压 <span className="db-kfk-lagd-tabn">{lagCount == null ? '—' : lagCount.toString()}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} className={`db-kfk-lagd-tab${tab === 'history' ? ' on' : ''}`} onClick={() => switchTab('history')}>
          已提交 <span className="db-kfk-lagd-tabn">{historyCount == null ? '—' : historyCount.toString()}</span>
        </button>
      </div>
      <div className="db-kfk-lagd-body">
        {!detail && <div className="db-kfk-lagd-stats">
          <div className={`db-kfk-lagd-stat${tab === 'history' ? ' on' : ''}`}>
            <span className="db-kfk-lagd-stat-ic"><CheckCircle2 size={17} aria-hidden="true"/></span>
            <div><span className="db-kfk-lagd-stat-k">已提交位点</span><b className="db-kfk-lagd-stat-v">{fmtOffset(current)}</b></div>
          </div>
          <div className={`db-kfk-lagd-stat${tab === 'lag' ? ' on amber' : ''}`}>
            <span className="db-kfk-lagd-stat-ic amber"><Clock3 size={17} aria-hidden="true"/></span>
            <div><span className="db-kfk-lagd-stat-k">末尾位点</span><b className="db-kfk-lagd-stat-v">{fmtOffset(end)}</b></div>
          </div>
          <div className={`db-kfk-lagd-stat${tab === 'lag' ? ' on' : ''}`}>
            <span className="db-kfk-lagd-stat-ic info"><Database size={17} aria-hidden="true"/></span>
            <div><span className="db-kfk-lagd-stat-k">{tab === 'lag' ? '积压' : '历史范围'}</span><b className={`db-kfk-lagd-stat-v${tab === 'lag' && (lagCount ?? 0n) > 0n ? ' amber' : ''}`}>{fmtOffset(total)}</b></div>
          </div>
        </div>}

        {!detail && meta && <div className="db-kfk-lagd-range">
          <div className="db-kfk-lagd-range-top"><span>Earliest <b>{fmtOffset(earliest)}</b></span><span>Committed <b>{fmtOffset(current)}</b></span><span>End <b>{fmtOffset(end)}</b></span></div>
          <div className="db-kfk-lagd-track" aria-hidden="true">
            <i className="db-kfk-lagd-seg hist" style={{ width: `${totalGauge.hist}%` }}/><i className="db-kfk-lagd-seg lag" style={{ width: `${totalGauge.lag}%` }}/>
          </div>
        </div>}

        {invalidMeta && <div className="db-kfk-lagd-alert amber" role="alert"><AlertTriangle size={16} aria-hidden="true"/><span><b>当前分区状态不可读取</b>{partition.status && partition.status !== 'normal' ? `状态：${partition.status}。` : ''}积压/已提交位点不完整，无法规划读取窗口。</span></div>}
        {warning && !error && <div className="db-kfk-lagd-alert" role="status"><AlertTriangle size={15} aria-hidden="true"/><span>{warning}</span></div>}

        {detail ? <div className="db-kfk-lagd-detail">
          <div className="db-kfk-lagd-dtop">
            <button type="button" className="db-kfk-lagd-back" onClick={() => setDetailOffset(null)}><ArrowLeft size={14} aria-hidden="true"/>全部消息</button>
            <span className="db-kfk-lagd-dtime">{kafkaTimeFull(detail.timestamp)}</span>
          </div>
          <div className="db-kfk-lagd-dcard">
            <div className="db-kfk-lagd-card-head">
              <div className="db-kfk-lagd-card-title"><span className="db-kfk-lagd-off blue">#{detail.offset}</span><span>分区 {partition.partition}</span></div>
              <button type="button" className="db-kfk-btn sm" onClick={() => void copyMessage(detail)}><Copy size={13} aria-hidden="true"/>{copyNote || '复制'}</button>
            </div>
            <div className="db-kfk-lagd-dtabs" role="tablist" aria-label="消息内容">
              <button type="button" role="tab" aria-selected={detailTab === 'value'} className={`db-kfk-lagd-dtab${detailTab === 'value' ? ' on' : ''}`} onClick={() => setDetailTab('value')}>Value</button>
              <button type="button" role="tab" aria-selected={detailTab === 'headers'} className={`db-kfk-lagd-dtab${detailTab === 'headers' ? ' on' : ''}`} onClick={() => setDetailTab('headers')}>Headers <span className="db-kfk-lagd-dtabn">{Object.keys(detail.headers || {}).length}</span></button>
              <button type="button" role="tab" aria-selected={detailTab === 'key'} className={`db-kfk-lagd-dtab${detailTab === 'key' ? ' on' : ''}`} onClick={() => setDetailTab('key')}>Key</button>
            </div>
            <div className="db-kfk-lagd-dbody">
              {detailTab === 'value' && bytesView(detail.value, true)}
              {detailTab === 'key' && bytesView(detail.key, true)}
              {detailTab === 'headers' && <div className="db-kfk-lagd-kv">
                {Object.keys(detail.headers || {}).length === 0 && <div><span>Headers</span><span className="mono">—</span></div>}
                {Object.entries(detail.headers || {}).map(([name, raw]) => {
                  const parts = Array.isArray(raw) ? raw : [raw]
                  return <div key={name}><span>{name}</span><span className="mono" title={parts.map(item => kafkaBytesText(item, 400)).join('；')}>{parts.map(item => kafkaBytesText(item, 120)).join('；')}</span></div>
                })}
              </div>}
            </div>
            <div className="db-kfk-lagd-foot">
              <span className="mono">partition {partition.partition} · offset {detail.offset} · {kafkaBytesSize(detail.value)} B</span>
              {canWrite && onUse && replay && <button type="button" className="db-kfk-btn sm" onClick={() => { onUse(replay); close() }}>生成重发草稿</button>}
            </div>
          </div>
        </div> : <>
          {error ? <div className="db-kfk-lagd-card">
            <div className="db-kfk-lagd-empty">
              <span className="db-kfk-lagd-empty-ic error"><AlertTriangle size={21} aria-hidden="true"/></span>
              <b>读取消息失败</b><span>{error}</span>
              <button type="button" className="db-kfk-btn sm" onClick={() => { setError(''); void fetchPage(tab, cursor, false) }}><RefreshCw size={13} aria-hidden="true"/>重试</button>
            </div>
          </div> : invalidMeta ? <div className="db-kfk-lagd-card">
            <div className="db-kfk-lagd-empty">
              <span className="db-kfk-lagd-empty-ic amber"><AlertTriangle size={21} aria-hidden="true"/></span>
              <b>无法查看消息</b><span>分区状态或位点水位不完整，暂不能规划读取窗口。</span>
            </div>
          </div> : zero ? <div className="db-kfk-lagd-card">
            <div className="db-kfk-lagd-empty">
              <span className="db-kfk-lagd-empty-ic green"><CheckCircle2 size={22} aria-hidden="true"/></span>
              <b>{tab === 'lag' ? '当前没有积压' : '没有已提交历史消息'}</b>
              <span>{tab === 'lag' ? '已提交位点已到达分区末尾。' : '已提交位点等于最早可读位点。'}</span>
            </div>
          </div> : <div className="db-kfk-lagd-card">
            <div className="db-kfk-lagd-card-head">
              <div className="db-kfk-lagd-card-title">
                <span className={`db-kfk-lagd-card-ic${tab === 'history' ? ' blue' : ''}`}>{tab === 'lag' ? <Clock3 size={14} aria-hidden="true"/> : <CheckCircle2 size={14} aria-hidden="true"/>}</span>
                {tab === 'lag' ? '积压消息' : '已提交历史'}
              </div>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--kfk-ink3)' }}>{tab === 'lag' ? '升序 · [已提交, 末尾)' : '倒序 · [最早, 已提交)'}</span>
            </div>
            <div className="db-kfk-lagd-rows" aria-busy={loading || loadingMore}>
              {loading && !messages.length && <div className="db-kfk-lagd-empty"><LoaderCircle size={20} className="db-spin" aria-hidden="true"/><span>正在读取消息…</span></div>}
              {!loading && !messages.length && done && <div className="db-kfk-lagd-empty"><span className="db-kfk-lagd-empty-ic"><Database size={20} aria-hidden="true"/></span><b>没有读到消息</b><span>位点区间内没有可读消息，可能是事务或压缩空洞。</span></div>}
              {messages.map(message => <button type="button" key={message.offset} className="db-kfk-lagd-msg" onClick={() => { setDetailOffset(message.offset); setDetailTab('value') }}>
                <span className={`db-kfk-lagd-off ${tab === 'lag' ? 'amber' : 'blue'}`}>#{message.offset}</span>
                <span className="db-kfk-lagd-main">
                  <span className="db-kfk-lagd-key">{kafkaBytesText(message.key, 60)}</span>
                  <span className="db-kfk-lagd-val">{jsonPreview(message.value).slice(0, 120) || '—'}</span>
                </span>
                <span className="db-kfk-lagd-time">{kafkaTimeText(message.timestamp)}</span>
              </button>)}
            </div>
            <div className="db-kfk-lagd-foot">
              <span>已读 <b>{messages.length}</b> 条{total != null ? ` · 窗口内共 ${total.toString()} 条` : ''}</span>
              {more && <button type="button" className="db-kfk-btn sm" disabled={loadingMore} onClick={() => void fetchPage(tab, cursor, true)}>
                {loadingMore ? <><LoaderCircle size={13} className="db-spin" aria-hidden="true"/>读取中…</> : `再读 ${LAGD_PAGE} 条`}
              </button>}
            </div>
          </div>}
        </>}
      </div>
    </aside>
  </>
}