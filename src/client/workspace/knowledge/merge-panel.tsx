import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { KnowledgeArchiveGuard } from '../../../shared/knowledge.ts'
import type { WorkspaceBridge } from '../../../shared/workbench.ts'
import { mergeTemplates, previewTemplateMerge, unmergeTemplates, type TemplateMergePreview, type TemplateMergeSide } from '../../sql-knowledge.ts'
import { diffSegments, type MergeLayout } from './merge-diff.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { useDragResize } from '../parts/hooks/use-drag-resize.ts'
import { assistNativeInputKeyDown } from '../parts/controls/native-input-assist.ts'

type MergeTarget = {
  id: string
  title: string
  version: number
  archiveGuard?: KnowledgeArchiveGuard
  mergedFrom?: string[]
}

/** 单侧处理结果：采用=写入中间；关闭=不采纳，但该侧这一块也算处理过。 */
type SideState = 'adopted' | 'closed'

/** 按冲突块记录两侧处理状态；manual 表示用户在中间手改过正文。 */
type Resolution = { left?: SideState; right?: SideState; manual?: string[] }

export type TemplateMergePanelProps = {
  bridge: WorkspaceBridge
  connectionId: string
  dialect: string
  /** 当前库：不合并直接另存为新条目时，归属必须与从该库保存一致。 */
  schema?: string
  target?: MergeTarget
  sources: readonly { id: string; title: string }[]
  busy?: boolean
  onClose(): void
  onMerged(id: string): void
  onUnmerged(restored: string[]): void
}

const STRUCT_ROWS: { label: string; value(side: TemplateMergeSide): string }[] = [
  { label: '操作', value: side => side.features.operation || '未知' },
  { label: '风险', value: side => side.features.risk || '未知' },
  { label: '表', value: side => side.features.tables.join(', ') || '—' },
  { label: '列', value: side => side.features.columns.join(', ') || '—' },
  { label: '条件列', value: side => side.features.conditionColumns.join(', ') || '—' },
  { label: 'JOIN', value: side => side.features.joins.join(', ') || '—' },
  { label: '语句条数', value: side => String(side.statements) },
]

const SIDE_LABEL: Record<SideState, string> = { adopted: '已采用', closed: '已关闭' }

function normalizeText(value: string): string {
  return String(value).replace(/\r\n?/g, '\n').trimEnd()
}

function splitTags(value: string): string[] {
  return value.split(/[,，\s]+/).filter(Boolean)
}

function sideOf(preview: TemplateMergePreview | undefined, id: string): TemplateMergeSide | undefined {
  return preview?.sides.find(side => side.id === id)
}

/** 两侧都要：左前右后，去掉完全相同的行，不写任何标记。 */
function bothLines(left: string[], right: string[]): string[] {
  const seen = new Set(left)
  return [...left, ...right.filter(line => !seen.has(line))]
}

export function TemplateMergePanel({ bridge, connectionId, dialect, schema, target, sources, busy = false, onClose, onMerged, onUnmerged }: TemplateMergePanelProps): React.ReactElement {
  const [preview, setPreview] = useState<TemplateMergePreview>()
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [focusedId, setFocusedId] = useState('')
  const [resolutions, setResolutions] = useState<Record<number, Resolution>>({})
  // 仅用于「上一处/下一处」定位与高亮，不再代表“点击块体即采用”。
  const [focusBlock, setFocusBlock] = useState<number | null>(null)
  const [pendingOverwrite, setPendingOverwrite] = useState<{ block: number; side: 'left' | 'right' } | null>(null)
  const [pendingAdoptAll, setPendingAdoptAll] = useState<'left' | 'right' | null>(null)
  const [unresolvedOpen, setUnresolvedOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState('')
  const [saving, setSaving] = useState(false)
  const [unmerging, setUnmerging] = useState(false)
  const [saveError, setSaveError] = useState('')
  // 抽屉高度默认交给 CSS 容器查询：两栏 38%，<760 55%；只有用户拖动后才写内联值。
  const [drawer, setDrawer] = useState<number | null>(null)
  const [pendingEqual, setPendingEqual] = useState<'left' | 'right' | null>(null)
  const [discardRight, setDiscardRight] = useState(false)
  const [noopArchiving, setNoopArchiving] = useState(false)
  const columns = useRef<HTMLDivElement>(null)
  const sourceKey = sources.map(source => source.id).sort().join('\u0000')
  const savedTitle = useRef(target?.title || '')
  // bridge 由上层每次渲染新建也不该重发预览请求，否则用户点选的来源会被迟到的响应覆盖。
  const bridgeRef = useRef(bridge)
  bridgeRef.current = bridge
  const startPercentRef = useRef<number | null>(null)
  /** 抽屉高度拖拽：复用全站共用的 useDragResize，省去自内联的 pointer 事件管理。 */
  const dragDrawer = useDragResize((start, current) => {
    const element = columns.current
    if (!element) return
    const box = element.getBoundingClientRect()
    if (startPercentRef.current == null) {
      const computed = Number.parseFloat(getComputedStyle(element).getPropertyValue('--merge-drawer'))
      startPercentRef.current = drawer ?? (Number.isFinite(computed) ? computed : 38)
    }
    // 以按下点为原点做增量映射：按下本身不改变高度，拖动 N px 结果区就变化 N px。
    // 不能用 columns.bottom - clientY 绝对值：手柄中心比结果区顶边低 30px+，按下瞬间会先掉一段。
    const nextPercent = startPercentRef.current + ((start.clientY - current.clientY) / box.height) * 100
    const clamped = Math.min(70, Math.max(30, nextPercent))
    // 百分比行高最终要落成像素：先按容器折算成整数像素，再换回百分比，避免抽屉顶边落在半像素。
    if (!box.height) { setDrawer(clamped); return }
    setDrawer((Math.round(box.height * clamped / 100) / box.height) * 100)
  }, () => { startPercentRef.current = null })

  useEffect(() => {
    setPreview(undefined)
    setLoadError('')
    setSaveError('')
    setResolutions({})
    setFocusBlock(null)
    if (!target || !sourceKey) return
    const controller = new AbortController()
    let alive = true
    setLoading(true)
    void previewTemplateMerge(bridgeRef.current, {
      targetId: target.id,
      sourceIds: sources.map(source => source.id),
      connectionId,
      dialect,
    }, controller.signal).then(result => {
      if (!alive) return
      setPreview(result)
      const ids = result.sides.map(side => side.id)
      // 预览可能因来源列表刷新而重取：保留用户已勾选的来源，只有失效时才回落到第一条。
      setSelectedIds(prev => {
        const kept = prev.filter(id => ids.includes(id))
        return kept.length ? kept : ids.slice(0, 1)
      })
      setFocusedId(prev => ids.includes(prev) ? prev : ids[0] || '')
      // 元信息：未改名沿用目标标题；简介与标签按并集回填，避免合并后丢标签。
      savedTitle.current = result.target.title
      setTitle(result.target.title)
      setSummary('')
      setTags('')
    }).catch(error => {
      if (alive && !controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '无法读取合并预览')
    }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false; controller.abort() }
  }, [connectionId, dialect, target?.id, sourceKey])

  const leftSide = preview?.target
  // 右栏必须永远对应当前勾选的来源：取消勾选后焦点自动落到下一条，避免“显示的是 Original、并入的却是另一条”。
  const activeId = selectedIds.includes(focusedId) ? focusedId : selectedIds[0] || ''
  const rightSide = sideOf(preview, activeId)
  const layout: MergeLayout = useMemo(() => diffSegments(leftSide?.sql || '', rightSide?.sql || ''), [leftSide?.sql, rightSide?.sql])
  const blockCount = layout.blocks.length

  /** 冲突块是否已解决：两侧都处理过（采用或关闭），或用户在中间手改过。 */
  const isResolved = (block: number): boolean => {
    const resolution = resolutions[block]
    return !!resolution && (resolution.manual !== undefined || (!!resolution.left && !!resolution.right))
  }
  /** 中间结果只拼接「已采用」的侧：先左后右，完全相同的行不重复。 */
  const resolvedLines = (block: number): string[] | undefined => {
    const resolution = resolutions[block]
    const lines = layout.blocks[block]
    if (!resolution || !lines) return undefined
    if (resolution.manual !== undefined) return resolution.manual
    const left = resolution.left === 'adopted' ? lines.left : []
    const right = resolution.right === 'adopted' ? lines.right : []
    return bothLines(left, right)
  }
  const resultSql = useMemo(() => layout.segments.flatMap(segment => segment.kind === 'same' ? segment.lines : resolvedLines(segment.block) ?? []).join('\n'), [layout, resolutions])
  const unresolved = layout.blocks.map((_, index) => index).filter(index => !isResolved(index))
  const resolvedCount = blockCount - unresolved.length
  const manualBlocks = Object.entries(resolutions).filter(([, value]) => value.manual !== undefined).map(([key]) => Number(key) + 1)
  const crossConnection = preview?.blocked.find(blocked => blocked.code === 'cross-connection')
  const resultEmpty = !resultSql.trim()
  const sidesDiffer = !!leftSide && !!rightSide && normalizeText(leftSide.sql) !== normalizeText(rightSide.sql)
  const resultEqualsLeft = sidesDiffer && normalizeText(resultSql) === normalizeText(leftSide!.sql)
  const resultEqualsRight = sidesDiffer && normalizeText(resultSql) === normalizeText(rightSide!.sql)
  // 结果等于某一侧不是「假合并」，而是用户明确选择只保留那一条：保存时把另一侧整链归档，仍可撤销。
  const equalMode: 'left' | 'right' | null = resultEqualsLeft ? 'left' : resultEqualsRight ? 'right' : null
  const sidesIdentical = !!leftSide && !!rightSide && preview?.sides.length === 1 && normalizeText(leftSide.sql) === normalizeText(rightSide.sql)
  const canSave = !!target && !!leftSide && !!rightSide && selectedIds.length > 0 && !busy && !saving && !unmerging && !resultEmpty && !crossConnection
  const saveLabel = equalMode === 'left' ? '保存并归档右侧' : equalMode === 'right' ? '保存（结果取自右侧）' : '保存'

  /** 采用某一侧：写入中间；同侧重复点击由按钮禁用兜底，不再需要幂等闪动。 */
  const adopt = (block: number, side: 'left' | 'right') => {
    if (!layout.blocks[block] || resolutions[block]?.[side]) return
    if (resolutions[block]?.manual !== undefined) { setPendingOverwrite({ block, side }); return }
    setFocusBlock(block)
    setResolutions(prev => ({ ...prev, [block]: { ...prev[block], [side]: 'adopted' } }))
  }

  /** 关闭某一侧：不写入中间，但这一侧这一块记为已处理；两侧都关闭则该冲突按“无内容”解决。 */
  const closeSide = (block: number, side: 'left' | 'right') => {
    if (!layout.blocks[block] || resolutions[block]?.[side]) return
    setFocusBlock(block)
    setResolutions(prev => ({ ...prev, [block]: { ...prev[block], [side]: 'closed' } }))
  }

  /** 手改后确认覆盖：丢掉 manual 正文，改用该侧原文。 */
  const overwriteSide = (block: number, side: 'left' | 'right') => {
    setResolutions(prev => {
      const next: Resolution = { ...prev[block], [side]: 'adopted' }
      delete next.manual
      return { ...prev, [block]: next }
    })
  }

  const adoptAll = (side: 'left' | 'right', force = false) => {
    if (!force && manualBlocks.length) { setPendingAdoptAll(side); return }
    // 全量采用会覆盖手改正文；另一侧记为已关闭，这样每个冲突都算处理完。
    const other: 'left' | 'right' = side === 'left' ? 'right' : 'left'
    setResolutions(Object.fromEntries(layout.blocks.map((_, index) => [index, { [side]: 'adopted', [other]: 'closed' }])) as Record<number, Resolution>)
  }

  const editBlock = (block: number, value: string) => {
    setResolutions(prev => ({ ...prev, [block]: { ...prev[block], manual: value.split('\n') } }))
  }

  /** 上一处 / 下一处：只在未解决的冲突之间循环，并滚动到该块。 */
  const jump = (direction: 1 | -1) => {
    if (!unresolved.length) return
    const at = focusBlock === null ? -1 : unresolved.indexOf(focusBlock)
    const next = direction > 0
      ? unresolved[at < 0 ? 0 : (at + 1) % unresolved.length]
      : unresolved[at <= 0 ? unresolved.length - 1 : at - 1]
    setFocusBlock(next)
    document.querySelector(`[data-merge-block="${next}"]`)?.scrollIntoView({ block: 'center' })
  }

  // 三栏共用同一组跳转按钮：只在未解决冲突之间循环。
  const conflictNav = (where: string) => <span className="db-merge-nav" role="group" aria-label={`冲突跳转（${where}）`}>
    <button type="button" className="db-text-button" disabled={!unresolved.length} aria-label={`上一个冲突（${where}）`} onClick={() => jump(-1)}>上一处</button>
    <button type="button" className="db-text-button" disabled={!unresolved.length} aria-label={`下一个冲突（${where}）`} onClick={() => jump(1)}>下一处</button>
  </span>

  /** 单侧冲突块：采用=写入中间，×=不采纳；处理过以后按钮禁用并挂牌。 */
  const sideBlock = (block: number, side: 'left' | 'right', lines: string[]) => {
    const state = resolutions[block]?.[side]
    const label = side === 'left' ? '左侧' : '右侧'
    return <div key={`${side}-${block}`} data-merge-block={block} data-merge-side={side}
      className={`db-merge-block${focusBlock === block ? ' is-selected' : ''}${state ? ' is-processed' : ''}${state === 'adopted' ? ' is-adopted' : ''}${state === 'closed' ? ' is-closed' : ''}`}>
      <div className="db-merge-block-head">
        <span className="db-merge-block-tag">冲突 {block + 1}{state && <em className="db-merge-block-state">{SIDE_LABEL[state]}</em>}</span>
        <span className="db-merge-block-actions">
          <button type="button" className="db-merge-adopt" disabled={!!state} aria-label={`采用冲突 ${block + 1} ${label}`} onClick={() => adopt(block, side)}>采用</button>
          <button type="button" className="db-merge-close" disabled={!!state} aria-label={`关闭冲突 ${block + 1} ${label}`} title="不采纳这一侧，该冲突记为已处理" onClick={() => closeSide(block, side)}>×</button>
        </span>
      </div>
      {lines.length ? lines.map((line, index) => <code key={index}>{line || ' '}</code>) : <em>（{label}无内容）</em>}
    </div>
  }

  // keep 为结果完全采用的那一侧：合并方向随之切换，被放弃的一侧整链归档，撤销时优先恢复它。
  const save = async (keep: 'left' | 'right' = 'left', keepTarget = false) => {
    if (!target || !leftSide || !rightSide || !canSave) return
    if (unresolved.length) { setUnresolvedOpen(true); return }
    const keepSide = keep === 'right' ? rightSide : leftSide
    const dropSide = keep === 'right' ? leftSide : rightSide
    const sourceIds = keep === 'right'
      ? [dropSide.id, ...selectedIds.filter(id => id !== rightSide.id)]
      : selectedIds
    setSaving(true)
    setSaveError('')
    try {
      const result = await mergeTemplates(bridge, {
        targetId: keepSide.id,
        sourceIds,
        sql: resultSql,
        connectionId,
        dialect,
        title: title.trim() === savedTitle.current ? undefined : title.trim(),
        summary: summary.trim(),
        tags: splitTags(tags),
        expectedVersion: keepSide.version,
        keepTarget,
        guards: [leftSide, rightSide, ...selectedIds.filter(id => id !== rightSide.id).map(id => sideOf(preview, id)).filter((side): side is TemplateMergeSide => !!side)]
          .map(side => ({ id: side.id, archiveGuard: side.archiveGuard })),
      })
      onMerged(result.id)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '合并保存失败')
    } finally {
      setSaving(false)
    }
  }

  // 底部保存与 Ctrl+Enter 共用一个入口：未处理块先拦，等于某一侧先确认（§5.6）。
  const requestSave = () => {
    if (unresolved.length) { setUnresolvedOpen(true); return }
    if (equalMode) { setDiscardRight(false); setPendingEqual(equalMode); return }
    void save()
  }

  // 不合并出口：把当前结果另存为新版本/新条目，不动两侧原条目。
  const skipPublish = async (publishAction: 'newVersion' | 'create') => {
    if (!target || !leftSide) return
    setSaving(true)
    setSaveError('')
    try {
      const saved = await bridge.templates!('knowledge-template-publish', {
        sql: resultSql,
        dialect,
        connectionId,
        title: title.trim() || target.title,
        summary: summary.trim(),
        tags: splitTags(tags),
        publishAction,
        ...(publishAction === 'newVersion' ? { targetId: target.id, expectedVersion: target.version } : {}),
        ...(publishAction === 'create' && schema ? { schema } : {}),
      }) as { id: string }
      onMerged(saved.id)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '另存失败')
    } finally {
      setSaving(false)
    }
  }

  const archiveSide = async (side: TemplateMergeSide) => {
    setNoopArchiving(true)
    setSaveError('')
    try {
      await bridge.templates!('knowledge-template-archive', { id: side.id, dialect, connectionId, archiveGuard: side.archiveGuard })
      onUnmerged([leftSide?.id || ''])
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '归档失败')
    } finally {
      setNoopArchiving(false)
    }
  }

  const undo = async () => {
    if (!target?.mergedFrom?.length || saving || unmerging) return
    setUnmerging(true)
    setSaveError('')
    try {
      const receipt = await unmergeTemplates(bridge, { resultId: target.id, connectionId, ...(target.archiveGuard ? { archiveGuard: target.archiveGuard } : {}) })
      onUnmerged(receipt.restored)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '撤销合并失败')
    } finally {
      setUnmerging(false)
    }
  }

  if (crossConnection) {
    return <DialogFrame title="无法合并：连接不同" ariaLabel="合并经验" close={onClose} size="xwide" className="db-merge-dialog"
      footer={<button type="button" className="db-sql-toolbar-btn" onClick={onClose}>关闭</button>}>
      <section className="db-merge-panel">
        <p className="db-info-note">《{leftSide?.title}》属于 <code>{leftSide?.connectionId}</code>，《{crossConnection.title}》属于另一个连接。合并只发生在同一连接内。</p>
      </section>
    </DialogFrame>
  }

  if (!target) {
    return <DialogFrame title="合并经验" ariaLabel="合并经验" close={onClose} size="xwide" className="db-merge-dialog"
      footer={<button type="button" className="db-sql-toolbar-btn" onClick={onClose}>关闭</button>}>
      <section className="db-merge-panel">
        <p className="db-info-note">当前是未保存的新草稿，还没有可合并的条目。先点「保存」，再回到这条经验的「相似 N」入口打开对比页。</p>
      </section>
    </DialogFrame>
  }

  if (preview && sidesIdentical && leftSide && rightSide) {
    return <DialogFrame title="两侧内容相同，无需合并" ariaLabel="合并经验" close={onClose} busy={noopArchiving} size="xwide" className="db-merge-dialog"
      footer={<>
        <button type="button" className="db-text-button" onClick={onClose}>关闭</button>
        <button type="button" className="db-sql-toolbar-btn db-primary" disabled={noopArchiving} onClick={() => void archiveSide(rightSide)}>
          {noopArchiving ? '正在归档…' : `归档《${rightSide.title}》`}
        </button>
      </>}>
      <section className="db-merge-panel">
        <p className="db-info-note">《{leftSide.title}》与《{rightSide.title}》正文完全一致，只差元信息。可以只保留一条，把另一条归档。</p>
        {saveError && <p className="db-error" role="alert">{saveError}</p>}
      </section>
    </DialogFrame>
  }

  // 统一走工作区通用弹窗：标题/关闭/身体滚动/焦点陷阱由 DialogFrame 负责，业务只提供内容。
  return <DialogFrame title={`合并 ${1 + selectedIds.length} 条经验 →《${title || target.title}》`} ariaLabel="合并经验"
    close={onClose} busy={saving || unmerging} size="xwide" className="db-merge-dialog"
    context="在冲突块上点「采用」写入中间、点 × 表示这一侧不采纳；两侧都处理完才算解决。上一处/下一处 只跳到未解决冲突，Ctrl+Enter 保存。"
    footer={<>
      <span className="db-merge-foot-count db-muted">已解决 {resolvedCount} / {blockCount}（按冲突计，采用或关闭都只算一次）</span>
      <details className="db-merge-skip">
        <summary className="db-text-button">不合并</summary>
        <div className="db-merge-skip-menu">
          <button type="button" className="db-text-button" disabled={saving} onClick={() => void skipPublish('newVersion')}>把结果另存为新版本</button>
          <button type="button" className="db-text-button" disabled={saving} onClick={() => void skipPublish('create')}>把结果另存为新条目</button>
        </div>
      </details>
      {equalMode && <span className="db-merge-equal-note" role="status">
        结果与《{equalMode === 'left' ? leftSide?.title : rightSide?.title}》相同，保存会归档《{equalMode === 'left' ? rightSide?.title : leftSide?.title}》
      </span>}
      <button type="button" className="db-sql-toolbar-btn db-primary" disabled={saving || (!canSave && !unresolved.length)}
        onClick={requestSave}>{saving ? '正在保存…' : unresolved.length ? `保存（还有 ${unresolved.length} 块未处理）` : saveLabel}</button>
      <button type="button" className="db-text-button" disabled={saving} onClick={onClose}>取消</button>
      {target.mergedFrom?.length ? <button type="button" className="db-text-button" disabled={saving || unmerging} onClick={() => void undo()}>{unmerging ? '正在撤销…' : '撤销合并'}</button> : null}
    </>}>
    <section className="db-merge-panel" onKeyDown={event => {
      // 采用动作由每块两侧的按钮驱动，键盘只保留跳转与保存；输入框内不截获 [ / ]。
      if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); requestSave(); return }
      if ((event.target as HTMLElement).closest('input,textarea,select')) return
      if (event.key === '[') { event.preventDefault(); jump(-1) }
      else if (event.key === ']') { event.preventDefault(); jump(1) }
    }}>
    {loading && <p className="db-muted" role="status">正在读取两侧原文…</p>}
    {loadError && <p className="db-error" role="alert">{loadError}</p>}
    {!loading && !preview && target.mergedFrom?.length ? <p className="db-info-note">这条经验是合并结果。撤销会把被并入的条目恢复回列表，正文不变。</p> : null}
    {preview && <>
      {preview.blocked.length > 0 && <div className="db-merge-blocked" role="alert">
        <strong>以下条目不能并入</strong>
        {preview.blocked.map(blocked => <p key={blocked.id}>{blocked.title}：{blocked.reason}</p>)}
      </div>}
      {preview.sides.length > 1 && <div className="db-merge-pick" role="group" aria-label="选择被并入条目">
        {preview.sides.map(side => {
          const on = selectedIds.includes(side.id)
          return <button key={side.id} type="button" className={`db-merge-chip${on ? ' is-on' : ''}`} aria-pressed={on}
            onClick={() => {
              setSelectedIds(prev => on ? prev.filter(id => id !== side.id) : [...prev, side.id])
              setFocusedId(side.id)
              setResolutions({})
              setFocusBlock(null)
            }}>{side.title}</button>
        })}
      </div>}
      {preview.sides.length >= 3 && <details className="db-merge-sources-wrap" open>
        <summary>来源摘要（{preview.sides.length} 条）</summary>
        <table className="db-merge-sources" aria-label="来源摘要">
          <thead><tr><th>标题</th><th>版本</th><th>语句</th><th>解析</th><th>并入</th></tr></thead>
          <tbody>{preview.sides.map(side => {
            const on = selectedIds.includes(side.id)
            return <tr key={side.id} className={on ? 'is-on' : undefined} onClick={() => {
              setFocusedId(side.id)
              if (!on) { setSelectedIds(prev => [...prev, side.id]); setResolutions({}); setFocusBlock(null) }
            }}>
              <td>{side.title}</td>
              <td>v{side.version}</td>
              <td>{side.statements}</td>
              <td>{side.features.parseOk ? '正常' : '有未解析片段'}</td>
              <td><button type="button" className="db-text-button" aria-pressed={on} onClick={event => {
                event.stopPropagation()
                setSelectedIds(prev => on ? prev.filter(id => id !== side.id) : [...prev, side.id])
                setFocusedId(side.id)
                setResolutions({})
                setFocusBlock(null)
              }}>{on ? '已勾选' : '勾选'}</button></td>
            </tr>
          })}</tbody>
        </table>
      </details>}
      {leftSide && rightSide ? <>
        {layout.degraded && <p className="db-warning-note" role="status">文本较大，已按行比对，未做精细对齐。</p>}
        <div ref={columns} className="db-merge-columns" style={drawer == null ? undefined : { '--merge-drawer': `${drawer}%` } as React.CSSProperties}>
          <section className="db-merge-col" aria-label="保留条目">
            <div className="db-merge-col-head">
              <span>保留：{leftSide.title}</span>
              <span className="db-merge-col-tools">{conflictNav('保留条目')}
                <button type="button" className="db-text-button" onClick={() => adoptAll('left')}>全部采用左侧</button></span>
            </div>
            {layout.segments.map(segment => segment.kind === 'same' ? null : sideBlock(segment.block, 'left', segment.left))}
          </section>
          <section className="db-merge-col db-merge-result" aria-label="合并结果">
            <div className="db-merge-col-head">
              <span>结果</span>
              <span className="db-merge-col-tools"><span className="db-muted">已解决 {resolvedCount} / {blockCount}</span>{conflictNav('合并结果')}</span>
            </div>
            <div className="db-merge-drawer" role="separator" aria-label="调整结果抽屉高度" aria-orientation="horizontal" onPointerDown={dragDrawer} />
            {resultEmpty && <p className="db-merge-result-error" role="status">结果为空，合并不会产生内容。</p>}
            {layout.segments.map((segment, index) => segment.kind === 'same'
              ? segment.folded
                ? <details key={index} className="db-merge-same-fold"><summary>相同 {segment.lines.length} 行</summary>
                    <div className="db-merge-same">{segment.lines.map((line, lineIndex) => <code key={lineIndex}>{line || ' '}</code>)}</div>
                  </details>
                : <div key={index} className="db-merge-same">{segment.lines.map((line, lineIndex) => <code key={lineIndex}>{line || ' '}</code>)}</div>
              : (() => {
                const resolution = resolutions[segment.block]
                const part = (side: 'left' | 'right') => resolution?.[side] ? SIDE_LABEL[resolution[side]!] : '待处理'
                const lines = resolvedLines(segment.block) || []
                // 只要有一侧已采用就先显示中间内容；但块要两侧都处理完才算“已解决”。
                if (!lines.length) {
                  if (isResolved(segment.block)) return <div key={index} className="db-merge-seg is-empty" data-merge-block={segment.block}>
                    <span className="db-merge-block-tag">冲突 {segment.block + 1} · 两侧都不采纳</span>
                  </div>
                  return <div key={index} className="db-merge-placeholder" data-merge-block={segment.block}>
                    <strong>冲突 {segment.block + 1}</strong>
                    <span className="db-muted">左：{part('left')} · 右：{part('right')}</span>
                  </div>
                }
                return <label key={index} className={`db-merge-seg${resolution?.manual !== undefined ? ' is-manual' : ''}`} data-merge-block={segment.block}>
                  <span className="db-merge-block-tag">冲突 {segment.block + 1} · {resolution?.manual !== undefined ? '手改' : `左${part('left')} · 右${part('right')}`}</span>
                  <textarea aria-label={`冲突 ${segment.block + 1} 结果`} value={lines.join('\n')}
                    onChange={event => editBlock(segment.block, event.target.value)}
                    onKeyDown={event => { assistNativeInputKeyDown(event, lines.join('\n'), value => editBlock(segment.block, value)) }}
                    spellCheck={false} />
                </label>
              })())}
          </section>
          <section className="db-merge-col" aria-label="被并入条目">
            <div className="db-merge-col-head">
              <span>并入：{rightSide.title}</span>
              <span className="db-merge-col-tools">{conflictNav('被并入条目')}
                <button type="button" className="db-text-button" onClick={() => adoptAll('right')}>全部采用右侧</button></span>
            </div>
            {layout.segments.map(segment => segment.kind === 'same' ? null : sideBlock(segment.block, 'right', segment.right))}
          </section>
        </div>
        <details className="db-merge-struct-wrap"><summary>结构差异（7 项）</summary>
          <table className="db-merge-struct" aria-label="结构差异">
            <thead><tr><th>对比项</th><th>左：{leftSide.title}</th><th>右：{rightSide.title}</th></tr></thead>
            <tbody>{STRUCT_ROWS.map(row => {
              const left = row.value(leftSide), right = row.value(rightSide)
              return <tr key={row.label} className={left === right ? undefined : 'is-different'}><th scope="row">{row.label}</th><td>{left}</td><td>{right}</td></tr>
            })}</tbody>
          </table>
        </details>
        <div className="db-merge-meta">
          <label>标题<input aria-label="合并结果标题" value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label>摘要<input aria-label="合并结果摘要" value={summary} onChange={event => setSummary(event.target.value)} placeholder={leftSide.title} /></label>
          <label>标签<input aria-label="合并结果标签" value={tags} onChange={event => setTags(event.target.value)} /></label>
        </div>
      </> : <p className="db-info-note">右侧还没有选中条目，请在上方「选择被并入条目」里勾选一条。</p>}
    </>}
    {saveError && <p className="db-error" role="alert">{saveError}</p>}
    </section>
    {pendingEqual === 'left' && leftSide && rightSide && <DialogFrame title="结果与左侧原文相同" close={() => setPendingEqual(null)}
      footer={<>
        <button type="button" className="db-text-button" onClick={() => setPendingEqual(null)}>取消</button>
        <button type="button" className="db-text-button" disabled={!discardRight} onClick={() => { setPendingEqual(null); void save('left', true) }}>只保留左侧，不新增版本</button>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => { setPendingEqual(null); void save('left') }}>保存并归档右侧</button>
      </>}>
      <p>保存将新增 v{leftSide.version + 1}，正文与《{leftSide.title}》v{leftSide.version} 完全一致，并把《{rightSide.title}》v{rightSide.version} 归档进本族。若不想新增一个正文相同的版本，可改用「只保留左侧并归档右侧」。</p>
      <label className="db-merge-confirm-check"><input type="checkbox" checked={discardRight} onChange={event => setDiscardRight(event.target.checked)} /> 丢弃右侧差异</label>
    </DialogFrame>}
    {pendingEqual === 'right' && leftSide && rightSide && <DialogFrame title="结果与右侧原文相同" close={() => setPendingEqual(null)}
      footer={<>
        <button type="button" className="db-text-button" onClick={() => setPendingEqual(null)}>取消</button>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => { setPendingEqual(null); void save('right') }}>保存（结果取自右侧）</button>
      </>}>
      <p>《{leftSide.title}》v{leftSide.version} 将归档进结果，结果正文与《{rightSide.title}》v{rightSide.version} 完全一致。</p>
    </DialogFrame>}
    {unresolvedOpen && <DialogFrame title="还有未处理冲突" close={() => setUnresolvedOpen(false)}
      footer={<button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => setUnresolvedOpen(false)}>去处理</button>}>
      <p>还有 {unresolved.length} 块未处理：{unresolved.map(index => `冲突 ${index + 1}`).join('、')}。全部处理完才能保存合并结果。</p>
    </DialogFrame>}
    {pendingOverwrite && <DialogFrame title="覆盖手改确认" close={() => setPendingOverwrite(null)}
      footer={<>
        <button type="button" className="db-text-button" onClick={() => setPendingOverwrite(null)}>取消</button>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => { overwriteSide(pendingOverwrite.block, pendingOverwrite.side); setPendingOverwrite(null) }}>覆盖</button>
      </>}>
      <p>冲突 {pendingOverwrite.block + 1} 已手改，覆盖？</p>
    </DialogFrame>}
    {pendingAdoptAll && <DialogFrame title="覆盖手改确认" close={() => setPendingAdoptAll(null)}
      footer={<>
        <button type="button" className="db-text-button" onClick={() => setPendingAdoptAll(null)}>取消</button>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => { adoptAll(pendingAdoptAll, true); setPendingAdoptAll(null) }}>覆盖并继续</button>
      </>}>
      <p>将覆盖你已手改的 {manualBlocks.length} 处：{manualBlocks.map(index => `冲突 ${index}`).join('、')}。继续用{pendingAdoptAll === 'left' ? '左侧' : '右侧'}原文替换？</p>
    </DialogFrame>}
  </DialogFrame>
}
