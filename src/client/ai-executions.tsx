import {usePanelSize} from './workspace/parts/hooks/use-panel-size.ts'
import {DrawerBackdrop,DrawerClose} from './workspace/parts/layout/drawer-chrome.tsx'
import React, { useEffect, useRef, useState } from 'react'
import { AiCollabEditorPane, AiCollabRoot } from './ai-collab-pane.tsx'
import { PaneGutter, PANE_GUTTER } from './workspace/shell/pane-gutter.tsx'
import { SaveExperienceDialog } from './save-experience-dialog.tsx'
import { publishExperienceFromSql } from '../shared/publish-experience.ts'
import { AiStepChain } from './ai-step-chain.tsx'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { EXECUTION_INITIATOR_LABELS, EXECUTION_STATUS_LABELS, executionChain, executionInitiator, executionOutcomeSummary, executionReason, executionTitle, groupExecutionsByLocalDay, historyItemsForConnection, isDisplayHistoryExecution, isTerminalStatus, type DisplayResult, type ExecutionInitiator, type ExecutionRecord } from '../shared/execution.ts'
import { type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import type { ExecutionDocumentController } from './workspace/source/use-execution-document.ts'
import { activeExecution, useExecutionItems } from './ai-query-bus.ts'
import { useTabVisible } from './workspace/tab-host.tsx'
import { executionDetailSource } from './workspace/source/execution-details.tsx'
import type { ExecutionResultEnvelope } from '../shared/execution-result.ts'
import { previewJson } from './workspace/parts/preview-json.tsx'
import { useDrawerFocus } from './workspace/parts/overlay/use-drawer-focus.ts'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import { EmptyState } from './workspace/parts/feedback/empty-state.tsx'
import { TabBackButton } from './workspace/tab-back.tsx'

/** 历史列表只经由共享查询条件产出；subject 缺省时保留混合视图（如 Nacos 操作记录）。 */
function visibleHistory(items: ExecutionRecord[], connection?: Connection, subject?: ExecutionInitiator): ExecutionRecord[] {
  const source = executionDetailSource(connection?.dialect)
  return historyItemsForConnection(items, connection?.id, source?.legacyHistoryVisible, subject)
}

function sameSubject(items: ExecutionRecord[], subject?: ExecutionInitiator): ExecutionRecord[] {
  return subject ? items.filter(item => executionInitiator(item) === subject) : items
}


function elapsedLabel(item: ExecutionRecord): string {
  const ms = Date.parse(item.updatedAt) - Date.parse(item.createdAt)
  return Number.isFinite(ms) && ms >= 0 ? `${ms} ms` : ''
}

function clockLabel(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function ExecutionRecordDrawer({
  record, connection, bridge, cache, onWriteSql, onVerifyOriginal, onClose,
}: {
  record: ExecutionRecord & { result?: unknown; resultEnvelope?: ExecutionResultEnvelope; resultMissing?: boolean }
  connection?: Connection
  cache?: SchemaCache
  bridge: WorkspaceBridge
  onWriteSql?(sql: string, schema?: string): void
  onVerifyOriginal?(record: ExecutionRecord): void
  onClose(): void
}) {
  const [useCurrent, setUseCurrent] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState('')
  useEffect(() => { setUseCurrent(false); setCancelError('') }, [connection?.id, connection?.generation, record.executionId])
  // 停止请求失败必须看得见：void 掉 promise 会变成 unhandled rejection，用户以为已经停了。
  const cancel = async () => {
    setCancelling(true); setCancelError('')
    try { await bridge.executions!('execution-cancel', { executionId: record.executionId }) }
    catch (error) { setCancelError(error instanceof Error ? error.message : '停止请求未确认。') }
    finally { setCancelling(false) }
  }
  const sameGeneration = record.connectionId === connection?.id && record.generation === connection?.generation
  const initiatorLabel = EXECUTION_INITIATOR_LABELS[executionInitiator(record)]
  const elapsed = elapsedLabel(record) || '—'
  return <aside className="db-ai-drawer" aria-label="执行详情">
    <header className="db-ai-drawer-head">
      <strong>执行详情</strong>
      <DrawerClose label="关闭详情" close={onClose}/>
    </header>
    <div className="db-ai-drawer-body">
      <div className="db-ai-record-card">
        <section className="db-ai-record-section db-ai-record-summary">
          <p className="db-ai-record-title">{executionTitle(record)}</p>
          <p className="db-ai-record-status" role="status">{EXECUTION_STATUS_LABELS[record.status]}<span className="db-ai-subject">{initiatorLabel}发起</span></p>
          <p className="db-ai-record-outcome">{executionOutcomeSummary(record)}</p>
        </section>
        <div className="db-ai-record-actions">
          {!isTerminalStatus(record.status) && <Button variant="danger" busy={cancelling} onClick={() => void cancel()}>{cancelling ? '正在停止…' : '取消'}</Button>}
          {cancelError && <p className="db-error" role="alert">{cancelError}</p>}
        </div>
        {record.status === 'unknown' && <section className="db-ai-record-section" aria-label="未知结果核验">
          <strong>原执行身份</strong><p>{record.connectionName || record.connectionId} · {record.schema || '未记录目标'} · {record.generation || '未记录代次'} · {record.createdAt}</p>
          <p>数据库效果未知，原始状态保持不变。请查看下方原操作，在原目标读取核验。</p>
          {!sameGeneration && <label><input type="checkbox" checked={useCurrent} onChange={event => setUseCurrent(event.target.checked)} />原代次已失效；我已明确选择当前连接进行核验</label>}
          <Button disabled={!onVerifyOriginal || record.connectionId !== connection?.id || (!sameGeneration && !useCurrent)} onClick={() => onVerifyOriginal?.(record)}>打开原目标核验</Button>
          <Button onClick={event => event.currentTarget.closest('aside')?.querySelector('.db-ai-record-sql')?.scrollIntoView({ block: 'nearest' })}>查看原操作</Button>
        </section>}
        {executionReason(record) && <section className="db-ai-record-section"><strong>原因</strong><p>{executionReason(record)}</p></section>}
        {executionDetailSource(record.dialect)?.renderText(record, onWriteSql) || <section className="db-ai-record-section"><strong>操作</strong><p>{record.operation}</p></section>}
        {(record.resultEnvelope || record.result != null) && <section className="db-ai-record-section"><strong>结果预览</strong>{(() => {
          const source = executionDetailSource(record.dialect)
          const envelope = record.resultEnvelope || source?.resultEnvelope(record, record.result)
          return source && envelope ? source.renderResult(envelope, sameGeneration && connection && cache ? { connection, cache } : undefined) : previewJson(record.resultEnvelope?.payload ?? record.result)
        })()}</section>}
        {record.resultMissing && <section className="db-ai-record-section"><p className="db-muted">结果预览未保留。</p></section>}
        <section className="db-ai-record-section">
          <div className="db-ai-record-meta"><strong>执行事件</strong><span className="db-meta-tail" title={`${initiatorLabel} · ${elapsed}`}>{initiatorLabel} · {elapsed}</span></div>
          <span className="db-code-id" title={`executionId ${record.executionId} · callId ${record.callId || '（无）'}`}>{record.executionId}</span>
          <ol>{record.events.map((event, i) => <li key={i}>{event.kind} · {event.elapsedMs} ms{event.message ? ` · ${event.message}` : ''}</li>)}</ol>
        </section>
        {!isDisplayHistoryExecution(record) && !record.historyVisible && !executionDetailSource(record.dialect)?.legacyHistoryVisible?.(record) && <section className="db-ai-record-section"><strong>工具调用</strong><p>{record.operation}</p></section>}
      </div>
    </div>
  </aside>
}

function AiExecutionChrome({
  label, hidden, items, error, emptyNote, connection, bridge, cache, children, flushDetail, onWriteSql, onVerifyOriginal, focusId, onFocus, extra, subject,
}: {
  label: string
  hidden?: boolean
  items: ExecutionRecord[]
  error?: string
  emptyNote: string
  /** 执行主体：AI 查询历史固定为 ai；缺省表示混合视图（如 Nacos 操作记录）。 */
  subject?: ExecutionInitiator
  connection?: Connection
  cache?: SchemaCache
  bridge: WorkspaceBridge
  children: React.ReactNode
  flushDetail?: boolean
  onWriteSql?(sql: string, schema?: string): void
  onVerifyOriginal?(record: ExecutionRecord): void
  focusId?: string
  onFocus?(id?: string): void
  extra?: React.ReactNode
}): React.ReactElement {
  const [selected, setSelected] = useState<string>()
  const [detail, setDetail] = useState<(ExecutionRecord & { result?: unknown; resultEnvelope?: ExecutionResultEnvelope; resultMissing?: boolean })>()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [collapsedDays, setCollapsedDays] = useState<Set<string>>(() => new Set())
  const [listWidth, setListWidth] = useState(220)
  const [listCollapsed, setListCollapsed] = useState(false)
  const [detailWidth, setDetailWidth] = useState(320)
  const rootRef = useRef<HTMLDivElement>(null)
  const {width:availableWidth}=usePanelSize(rootRef)
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false)
  const compact = availableWidth > 0 && availableWidth < 760
  const overlayDetail = availableWidth > 0 && availableWidth < 1120
  const historyRef = useRef<HTMLDivElement>(null), historyTrigger = useRef<HTMLButtonElement>(null)
  const detailRef = useRef<HTMLDivElement>(null), detailTrigger = useRef<HTMLElement | null>(null)
  useDrawerFocus(compact && historyDrawerOpen,historyRef,historyTrigger,()=>setHistoryDrawerOpen(false))
  useDrawerFocus(overlayDetail && drawerOpen,detailRef,detailTrigger,()=>setDrawerOpen(false))
  const visibleListCollapsed = compact ? !historyDrawerOpen : listCollapsed

  useEffect(() => {
    if (!compact) setHistoryDrawerOpen(false)
  }, [compact])

  const startListResize = useDragResize((start, next) => {
    setListWidth(Math.round(Math.min(320, Math.max(180, listWidth + (next.clientX - start.clientX)))))
  })

  const startDetailResize = useDragResize((start, next) => {
    setDetailWidth(Math.round(Math.min(520, Math.max(260, detailWidth + (start.clientX - next.clientX)))))
  })

  useEffect(() => {
    if (focusId) setSelected(focusId)
  }, [focusId])

  useEffect(() => {
    if (!selected || !bridge.executions) { setDetail(undefined); return }
    let alive = true
    void bridge.executions('execution-get', { executionId: selected }).then(value => {
      if (alive) setDetail(value as unknown as ExecutionRecord & { result?: unknown; resultEnvelope?: ExecutionResultEnvelope; resultMissing?: boolean })
    }).catch(() => { if (alive) setDetail(undefined) })
    return () => { alive = false }
  }, [bridge, selected, items])

  const listed = visibleHistory(items, connection, subject)
  const dayGroups = groupExecutionsByLocalDay(listed)
  const toggleDay = (dayKey: string) => {
    setCollapsedDays(old => {
      const next = new Set(old)
      if (next.has(dayKey)) next.delete(dayKey)
      else next.add(dayKey)
      return next
    })
  }
  const current = listed.find(item => item.executionId === selected) || sameSubject(items, subject).find(item => item.executionId === selected)
  // 详情回退也必须落在同一主体，不能凭 executionId 把人工记录带进 AI 详情。
  const detailInSubject = !subject || (!!detail && executionInitiator(detail) === subject)
  const detailCurrent: (ExecutionRecord & { result?: unknown; resultEnvelope?: ExecutionResultEnvelope; resultMissing?: boolean }) | undefined = current && detail?.executionId === selected ? { ...current, ...detail } : current || (detailInSubject ? detail : undefined)
  const pick = (id: string) => {
    setSelected(id)
    onFocus?.(id)
  }
  const openDetail = (id: string) => { detailTrigger.current=document.activeElement as HTMLElement; pick(id); setDrawerOpen(true); setHistoryDrawerOpen(false) }

  const gridColumns = compact ? 'minmax(0,1fr)' : drawerOpen && !overlayDetail
    ? `${listCollapsed ? PANE_GUTTER : listWidth}px minmax(0, 1fr) 7px ${detailWidth}px`
    : `${listCollapsed ? PANE_GUTTER : listWidth}px minmax(0, 1fr)`

  return <div ref={rootRef} className={`db-ai-executions${compact ? ' is-compact' : ''}${overlayDetail?' is-detail-overlay':''}`} hidden={hidden} aria-label={label} style={{ gridTemplateColumns: gridColumns }}>
    {compact && <div className="db-ai-compact-head">
      <TabBackButton />
      <button ref={historyTrigger} type="button" className="db-text-button db-ai-history-trigger" aria-label="打开执行历史" aria-expanded={historyDrawerOpen} onClick={()=>setHistoryDrawerOpen(value=>!value)}>执行历史</button>
    </div>}
    {compact && historyDrawerOpen && <DrawerBackdrop label="关闭执行历史" close={()=>setHistoryDrawerOpen(false)}/>}
    <div ref={historyRef} tabIndex={-1} className={`db-ai-list${visibleListCollapsed ? ' is-collapsed' : ''}${compact && historyDrawerOpen ? ' is-drawer' : ''}`}>
      {visibleListCollapsed && <div className="db-ai-collapsed-back"><TabBackButton /></div>}
      {!visibleListCollapsed && <>
      <div className="db-ai-list-head">
        <TabBackButton />
        <strong>执行历史</strong>
      </div>
      {compact && <DrawerClose label="关闭执行历史" close={()=>setHistoryDrawerOpen(false)}/>}
      {error && <ResourceError message={error}/>}
      {!listed.length && <EmptyState>{emptyNote}</EmptyState>}
      {dayGroups.map(group => {
        const open = !collapsedDays.has(group.dayKey)
        return <section key={group.dayKey || group.label} className="db-ai-day">
          <button type="button" className="db-ai-day-head" aria-expanded={open} onClick={() => toggleDay(group.dayKey)}>
            <span>{group.label}</span>
            <small>{group.items.length}</small>
          </button>
          {open && group.items.map(item => {
            const time = clockLabel(item.createdAt)
            const elapsed = elapsedLabel(item)
            return <div key={item.executionId} className={`db-ai-item-row ${selected === item.executionId ? 'is-active' : ''}`}>
              <button type="button" className="db-ai-item-main" onClick={() => openDetail(item.executionId)}>
                <strong>{executionTitle(item)}</strong>
                <small>{EXECUTION_INITIATOR_LABELS[executionInitiator(item)]} · {EXECUTION_STATUS_LABELS[item.status]} · {item.connectionName || '未绑定连接'}{elapsed ? ` · ${elapsed}` : ''}</small>
              </button>
            {time && <time className="db-ai-item-time" dateTime={item.createdAt}>{time}</time>}
            </div>
          })}
        </section>
      })}
      </>}
      <PaneGutter
        axis="x"
        collapsed={visibleListCollapsed}
        onToggle={() => compact ? setHistoryDrawerOpen(false) : setListCollapsed(value => !value)}
        onExpand={() => compact ? setHistoryDrawerOpen(true) : setListCollapsed(false)}
        onResize={compact || visibleListCollapsed ? undefined : startListResize}
      />
    </div>
    <div className={`db-ai-detail${flushDetail ? ' is-flush' : ''}`}>{children}</div>
    {drawerOpen && <>
      {!overlayDetail && <div className="db-ai-drawer-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整详情宽度" onPointerDown={startDetailResize} />}
      {overlayDetail && <DrawerBackdrop label="关闭执行详情" close={()=>setDrawerOpen(false)}/>}
      <div ref={detailRef} tabIndex={-1} className="db-ai-detail-slot">
      {detailCurrent ? <ExecutionRecordDrawer
        record={detailCurrent}
        cache={cache}
        connection={connection}
        bridge={bridge}

        onWriteSql={onWriteSql}
        onVerifyOriginal={onVerifyOriginal}
        onClose={() => setDrawerOpen(false)}

      /> : <aside className="db-ai-drawer"><p className="db-info-note">选择一条记录后查看详情。</p></aside>}</div>
    </>}
    {extra}
  </div>
}

/** History belongs to AI 查询. Workspaces pass only the AI editor, not the rest of the page. */
export function AiQueryFrame(props: React.ComponentProps<typeof AiExecutionChrome> | {
  bridge: WorkspaceBridge
  connection: Connection
  children: React.ReactNode
  subject?: ExecutionInitiator
}): React.ReactElement {
  if ('items' in props) return <AiExecutionChrome {...props} />
  return <SubscribedAiQueryFrame {...props} />
}

function SubscribedAiQueryFrame({ bridge, connection, children, subject }: { bridge: WorkspaceBridge; connection: Connection; children: React.ReactNode; subject?: ExecutionInitiator }): React.ReactElement {
  const visible = useTabVisible()
  const { items, error } = useExecutionItems(bridge, undefined, undefined, !visible || !connection.live)
  return <AiQueryFrame
    label="AI 查询"
    items={items}
    error={error}
    subject={subject}
    emptyNote={subject === 'ai' ? '还没有 AI 执行历史。人工手动执行只留在对应工作台，不进入这里。' : '还没有执行历史。此连接上的 AI 与人工执行会出现在这里。'}
    connection={connection}
    bridge={bridge}
    flushDetail
  >{children}</AiQueryFrame>
}

export function AiExecutions({
  bridge, connection, schema, schemas, cache, documentController, stale, focusId, onFocus, onWriteSql, onVerifyOriginal, items, display, onRun, hidden, onRestoreSchema, onOpenTemplates, templateReloadKey, error, structureTabId,
}: {
  bridge: WorkspaceBridge
  connection?: Connection
  schema?: string
  schemas?: string[]
  cache?: SchemaCache
  documentController?: ExecutionDocumentController
  structureTabId?: string
  focusId?: string
  onFocus?(id?: string): void
  onWriteSql?(sql: string, schema?: string): void
  onVerifyOriginal?(record: ExecutionRecord): void
  items?: ExecutionRecord[]
  stale?: boolean
  display?: DisplayResult
  onRun(text: string): Promise<unknown>
  hidden?: boolean
  onRestoreSchema?(schemaName: string): void
  onOpenTemplates?(templateId?: string): void
  templateReloadKey?: number
  error?: string
}): React.ReactElement {
  const [focus, setFocus] = useState<string>()
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveSuccess, setSaveSuccess] = useState('')

  const listed = visibleHistory(items || [], connection, 'ai')
  const current = listed.find(item => item.executionId === focus) || sameSubject(items || [], 'ai').find(item => item.executionId === focus)
  const chain = executionChain(listed, current)
  const stepChain = <AiStepChain chain={chain} selectedId={focus} onPick={id => { setFocus(id); onFocus?.(id) }} />
  const active = activeExecution(items || [], connection?.id)
  const canRunCollab = connection?.live && cache && documentController
  const center = canRunCollab ? (
    <AiCollabRoot key={`${connection.id}:${connection.generation || ''}`} bridge={bridge} connection={connection} schema={schema || ''} cache={cache} documentController={documentController} schemas={schemas} onSchemaChange={onRestoreSchema} templateReloadKey={templateReloadKey} stale={stale} display={display} onRun={onRun} activeExecutionId={active?.executionId} active={!hidden} structureTabId={structureTabId}>
      <div className="db-ai-split">
        {stepChain}
        <div className="db-ai-editor-pane"><AiCollabEditorPane onSave={() => setSaveOpen(true)} /></div>
      </div>
    </AiCollabRoot>
  ) : (
    <div className="db-ai-split db-ai-split-fallback">
      {stepChain}
      {connection && !connection.live && <p className="db-info-note" role="status">当前连接未打开，请先双击连接后再运行 AI 查询。</p>}
      {connection?.live && !cache && <p className="db-info-note" role="status">正在准备编辑器。</p>}
    </div>
  )

  return <AiQueryFrame
      label="AI 查询"
      hidden={hidden}
      items={items || []}
      error={error}
      emptyNote="还没有 AI 执行历史。人工手动执行只留在对应工作台，不进入这里。"
      subject="ai"
      cache={cache}
      connection={connection}
      bridge={bridge}

      onWriteSql={onWriteSql}
      onVerifyOriginal={onVerifyOriginal}
      focusId={focusId || focus}
      onFocus={id => { setFocus(id); onFocus?.(id) }}
      extra={connection && <SaveExperienceDialog
      open={saveOpen}
      busy={saveBusy}
      error={saveError}
      success={saveSuccess}
      onCancel={() => { setSaveOpen(false); setSaveError(''); setSaveSuccess('') }}
      onConfirm={name => {
        setSaveBusy(true)
        setSaveError('')
        setSaveSuccess('')
        void publishExperienceFromSql(bridge, { sql: documentController?.text || '', dialect: connection.dialect, connectionId: connection.id, schema: schema || undefined, title: name }).then(outcome => {
          // 保存成功后直接关闭弹框；不再停在弹框里等用户点「关闭」。
          setSaveOpen(false)
          setSaveSuccess('')
          try { onOpenTemplates?.(outcome.id) } catch { /* 跳转失败不影响已保存 */ }
        }).catch(e => setSaveError(e instanceof Error ? e.message : '保存失败')).finally(() => setSaveBusy(false))
      }}
    />}
    >
      {center}
    </AiQueryFrame>
}

export function AiActivityBanner({ items, onOpen }: {
  items: ExecutionRecord[]
  onOpen(id: string): void
}): React.ReactElement | null {
  const active = items.find(item => !isTerminalStatus(item.status))
  if (!active) return null
  return <button className="db-info-note" onClick={() => onOpen(active.executionId)}>{executionTitle(active)} · {EXECUTION_STATUS_LABELS[active.status]} · {elapsedLabel(active)} · 打开 AI 查询</button>
}
