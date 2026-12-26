import { useEffect, useRef, useState } from 'react'
import { formatSqlParseIssue, type SqlParseIssue } from '../../shared/sql-parse-issue.ts'
import type { Connection, KnowledgeTabBinding, WorkspaceBridge } from '../../shared/workbench.ts'
import type { SimilarHit } from './knowledge-dialogs.tsx'
import { useKnowledgeRevision } from '../workspace/knowledge/knowledge-revision.ts'

type Entry = { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] }

export function isUnavailableSqlEntry(error: unknown): boolean {
  return error instanceof Error && /不存在|已归档|不属于此连接|不属于当前连接/.test(error.message)
}

type KnowledgeState = {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  binding?: KnowledgeTabBinding
  tabName?: string
  active: boolean
  templateReloadKey?: number
  contentEpoch?: number
  initialSql: string
  savedExperience?: boolean
  viewIdentity: string
  sql: string
  setSql(value: string): void
  onStatus(status: { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }): void
  onTitle?(title: string): void
  onBound?(binding: KnowledgeTabBinding): void
  onCloseTab?(): void
  onSaveHandle?(handler: (() => Promise<boolean>) | undefined): void
}

/** 绑定页签的镜像、远端版本检查与保存动作；正文仍归页签组件所有。 */
export function useSqlTabKnowledge(state: KnowledgeState) {
  const { bridge, connection, schema, binding, tabName, active, templateReloadKey, contentEpoch, initialSql, savedExperience, viewIdentity, sql, setSql, onStatus, onTitle, onBound, onSaveHandle } = state
  const revision = useKnowledgeRevision(connection.id)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState('')
  const [saveDefaultName, setSaveDefaultName] = useState('')
  const [saveNameHint, setSaveNameHint] = useState('')
  const [saveParseHint, setSaveParseHint] = useState('')
  const [saveNameLoading, setSaveNameLoading] = useState(false)
  const [saveSimilar, setSaveSimilar] = useState<{ id: string; title: string; exact?: boolean }[]>([])
  const [similarHits, setSimilarHits] = useState<SimilarHit[]>([])
  const [title, setTitle] = useState(binding ? (tabName || binding.title) : '')
  const [meta, setMeta] = useState({ summary: '', tags: '' })
  const [savedMeta, setSavedMeta] = useState({ summary: '', tags: '' })
  const [savedTitle, setSavedTitle] = useState(binding?.title || '')
  const [remote, setRemote] = useState<{ title: string; version: number; item: Entry }>()
  const [unavailable, setUnavailable] = useState(false)
  const metaLoaded = useRef(false)
  const checkedEntry = useRef<Entry>()
  const remoteSeq = useRef(0)
  // 卸载或改绑后，旧读取不能再更新页签的版本和标题。
  useEffect(() => () => { remoteSeq.current++ }, [binding?.entryId, binding?.version])
  // 冷页签首次挂载前也可能收到插入，不能把追加后的正文认作已保存。
  const originalDraft = useRef(initialSql)
  const lastSavedSql = useRef(savedExperience === false ? undefined : initialSql)
  const savingRef = useRef(false)
  const dirty = !!binding && (sql !== lastSavedSql.current || title !== savedTitle
    || meta.summary !== savedMeta.summary || meta.tags !== savedMeta.tags)
  const unverified = !!binding && !unavailable && !contentEpoch && lastSavedSql.current === undefined && !metaLoaded.current
    && sql === originalDraft.current && title === savedTitle && meta.summary === savedMeta.summary && meta.tags === savedMeta.tags
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const contentRef = useRef({ sql, title, meta })
  contentRef.current = { sql, title, meta }
  const savedTitleRef = useRef(savedTitle)
  savedTitleRef.current = savedTitle
  const saveOwner = useRef('')
  saveOwner.current = JSON.stringify([viewIdentity, binding?.entryId, binding?.version, contentEpoch])

  useEffect(() => { const handler = binding && !unavailable ? () => saveRef.current() : undefined; onSaveHandle?.(handler); return () => onSaveHandle?.(undefined) }, [binding?.entryId, unavailable])

  // 弹窗打开时就要显示与落盘一致的解析名（含去重序号），不能等保存完才补。
  useEffect(() => {
    if (!saveOpen) return
    const controller = new AbortController()
    let alive = true
    setSaveNameLoading(true)
    setSaveDefaultName('')
    setSaveNameHint('')
    setSaveParseHint('')
    setSaveSimilar([])
    void bridge.templates?.('knowledge-template-preview', { sql, dialect: connection.dialect, connectionId: connection.id, schema: schema || undefined }, controller.signal).then(raw => {
      if (!alive) return
      const result = raw as { generatedTitle?: string; generatedBase?: string; similar?: { id: string; title: string; exact?: boolean }[]; draft?: { parseIssue?: SqlParseIssue } }
      const generated = result.generatedTitle || ''
      setSaveDefaultName(generated)
      setSaveSimilar((result.similar || []).slice(0, 3))
      setSaveNameHint(generated && result.generatedBase && generated !== result.generatedBase ? `当前库下已有同名条目，保存时会改成「${generated}」。` : '')
      setSaveParseHint(result.draft?.parseIssue ? formatSqlParseIssue(result.draft.parseIssue) : '')
    }).catch(() => undefined).finally(() => { if (alive) setSaveNameLoading(false) })
    return () => { alive = false; controller.abort() }
  }, [saveOpen, sql, bridge, connection.id, connection.dialect, schema])

  // 版本检查：干净静默刷新；脏只出横幅，绝不自动覆盖。条目归档/不存在时转只读。
  const checkRemote = async () => {
    if (!binding || !bridge.templates) return
    const seq = ++remoteSeq.current
    try {
      const raw = await bridge.templates('knowledge-template-get', { id: binding.entryId, connectionId: connection.id, latest: true })
      if (seq !== remoteSeq.current) return
      const item = raw as Entry
      if (!item || !item.id) throw new Error('条目不存在')
      const advanced = item.version !== binding.version || item.id !== binding.entryId
      // 恢复时先核对草稿所属版本。只有最新版本不同才额外读取历史正文。
      if (lastSavedSql.current === undefined) {
        const base = advanced ? await bridge.templates('knowledge-template-get', {
          id: binding.entryId, connectionId: connection.id,
        }) as Entry : item
        if (seq !== remoteSeq.current) return
        if (base?.id === binding.entryId && base.version === binding.version && typeof base.originalSql === 'string') {
          lastSavedSql.current = base.originalSql
        }
      }
      checkedEntry.current = item
      const remoteMeta = { summary: item.summary || '', tags: (item.tags || []).join(', ') }
      if (!metaLoaded.current) {
        metaLoaded.current = true
        // 首次读取期间用户仍可编辑。只填充没有本地改动的字段。
        setMeta(current => ({
          summary: current.summary === savedMeta.summary ? remoteMeta.summary : current.summary,
          tags: current.tags === savedMeta.tags ? remoteMeta.tags : current.tags,
        }))
        setSavedMeta(remoteMeta)
        if (!contentRef.current.title.trim()) setTitle(item.title)
      }
      if (advanced) {
        const current = contentRef.current
        const edited = current.sql !== lastSavedSql.current || current.title !== savedTitleRef.current
          || current.meta.summary !== savedMeta.summary || current.meta.tags !== savedMeta.tags
        if (edited) setRemote({ title: item.title, version: item.version, item })
        else applyRemote(item)
      } else if (item.title !== savedTitleRef.current) {
        // SQL 改名原地落盘，版本号不变；靠知识域 revision 唤起重查并仅同步标题。
        const localTitleUntouched = contentRef.current.title === savedTitleRef.current
        if (localTitleUntouched || !dirtyRef.current) setTitle(item.title)
        setSavedTitle(item.title)
        if (localTitleUntouched) onTitle?.(item.title)
        onBound?.({ entryId: binding.entryId, version: binding.version, title: item.title })
      }
      setUnavailable(false)
      return item
    } catch (error) {
      if (seq !== remoteSeq.current) return
      const message = error instanceof Error ? error.message : ''
      if (isUnavailableSqlEntry(error)) setUnavailable(true)
      else if (message) onStatus({ message: `条目状态未确认：${message}` })
    }
  }
  const applyRemote = (item: Entry) => {
    checkedEntry.current = item
    const text = item.originalSql || ''
    setSql(text); lastSavedSql.current = text
    setTitle(item.title); setSavedTitle(item.title)
    const nextMeta = { summary: item.summary || '', tags: (item.tags || []).join(', ') }
    setMeta(nextMeta); setSavedMeta(nextMeta); metaLoaded.current = true
    setRemote(undefined); setUnavailable(false); setSaveError('')
    onStatus({ message: '条目已在别处更新，已刷新' })
    onTitle?.(item.title)
    onBound?.({ entryId: item.id, version: item.version, title: item.title })
  }
  useEffect(() => {
    if (!active || !binding) return
    void checkRemote()
  }, [active, binding?.entryId, binding?.version, templateReloadKey, revision])
  const previewSql = lastSavedSql.current
  useEffect(() => {
    if (!active || !binding || !bridge.templates || unavailable || previewSql === undefined) { setSimilarHits([]); return }
    const controller = new AbortController()
    let alive = true
    const timer = window.setTimeout(() => {
      void bridge.templates!('knowledge-template-preview', { sql: previewSql, dialect: connection.dialect, connectionId: connection.id }, controller.signal)
        .then(raw => {
          if (!alive) return
          const hits = ((raw as { similar?: SimilarHit[] }).similar || []).filter(hit => hit.id !== binding.entryId)
          setSimilarHits(hits.slice(0, 9))
        })
        .catch(() => { if (alive) setSimilarHits([]) })
    }, 600)
    return () => { alive = false; window.clearTimeout(timer); controller.abort() }
  }, [active, binding?.entryId, binding?.version, templateReloadKey, previewSql, unavailable, bridge, connection.id, connection.dialect])

  // 合并改绑等外部动作：递增 contentEpoch 才刷新正文，避免用户输入被父级同步覆盖。
  useEffect(() => {
    if (!contentEpoch) return
    setSql(initialSql)
    // 插入是本地编辑，只有合并改绑才替换保存基线。
    if (savedExperience === false) return
    lastSavedSql.current = initialSql
    metaLoaded.current = false
    if (binding) { setTitle(binding.title); setSavedTitle(binding.title) }
    setRemote(undefined); setUnavailable(false); setSaveError('')
  }, [contentEpoch])

  const parseTags = (value: string) => value.split(/[,，\s]+/).map(tag => tag.trim()).filter(Boolean)
  const performSave = async (mode: 'update' | 'create', extra: Record<string, unknown>,
    versionFallback: number, okLabel: string, failLabel: string): Promise<boolean> => {
    if (saveBusy || savingRef.current || !sql.trim()) return false
    const owner = saveOwner.current
    const requested = { sql, title, savedTitle: title.trim() || binding!.title, summary: meta.summary, tags: meta.tags }
    savingRef.current = true
    setSaveBusy(true)
    setSaveError('')
    try {
      // 首次读取可能仍在路上。核对版本并补齐未编辑的字段后才允许发布。
      if (!metaLoaded.current && binding && (mode === 'update' || !unavailable)) {
        const item = await checkRemote()
        if (!item || owner !== saveOwner.current || item.id !== binding.entryId || item.version !== binding.version) return false
        if (meta.summary === savedMeta.summary) requested.summary = item.summary || ''
        if (meta.tags === savedMeta.tags) requested.tags = (item.tags || []).join(', ')
        if (title === savedTitle) requested.savedTitle = item.title
      }
      // 改名不会增加版本号，提交时一并校验最近一次读取的原始字段。
      const base = checkedEntry.current
      if (mode === 'update' && base && base.id === extra.targetId && typeof base.originalSql === 'string') {
        extra.expectedSnapshot = { text: base.originalSql, title: base.title, summary: base.summary || '', tags: base.tags || [] }
      }
      const raw = await bridge.templates!('knowledge-template-publish', {
        sql: requested.sql,
        dialect: connection.dialect,
        connectionId: connection.id,
        schema: schema || undefined,
        title: requested.savedTitle,
        summary: requested.summary,
        tags: parseTags(requested.tags),
        ...extra,
      })
      if (owner !== saveOwner.current) return false
      const saved = raw as Entry & { parseIssue?: SqlParseIssue }
      checkedEntry.current = { ...saved, originalSql: saved.originalSql ?? requested.sql }
      const current = contentRef.current
      const acceptTitle = current.title === requested.title
      const acceptSummary = current.meta.summary === requested.summary || current.meta === meta
      const acceptTags = current.meta.tags === requested.tags || current.meta === meta
      const nextSavedTitle = acceptTitle ? saved.title || requested.savedTitle : requested.savedTitle
      const nextMeta = {
        summary: acceptSummary && typeof saved.summary === 'string' ? saved.summary : current.meta.summary,
        tags: acceptTags && Array.isArray(saved.tags) ? saved.tags.join(', ') : current.meta.tags,
      }
      const nextSavedMeta = {
        summary: acceptSummary && typeof saved.summary === 'string' ? saved.summary : requested.summary,
        tags: acceptTags && Array.isArray(saved.tags) ? saved.tags.join(', ') : requested.tags,
      }
      lastSavedSql.current = requested.sql
      if (acceptTitle) setTitle(nextSavedTitle)
      setSavedTitle(nextSavedTitle)
      setMeta(nextMeta); setSavedMeta(nextSavedMeta)
      setRemote(undefined); setUnavailable(false)
      if (acceptTitle && nextSavedTitle !== current.title) onTitle?.(nextSavedTitle)
      const issue = saved.parseIssue ? formatSqlParseIssue(saved.parseIssue) : ''
      onStatus({ message: issue ? `${okLabel}《${nextSavedTitle}》v${saved.version}；${issue}，修好后重新保存即可恢复解析` : `${okLabel}《${nextSavedTitle}》v${saved.version}` })
      onBound?.({
        entryId: saved.id || (mode === 'update' ? binding!.entryId : ''),
        version: saved.version ?? versionFallback,
        title: nextSavedTitle,
      })
      // 旧快照保存成功仍须保留提交后继续编辑的页签。
      return current.sql === requested.sql && acceptTitle && acceptSummary && acceptTags
    } catch (error) {
      const message = error instanceof Error ? error.message : failLabel
      setSaveError(message)
      onStatus({ failed: true, message })
      if (mode === 'update') void checkRemote()
      return false
    } finally { savingRef.current = false; setSaveBusy(false) }
  }
  const saveBound = async (overwriteVersion?: number): Promise<boolean> => {
    if (!binding || unavailable) return false
    if (!dirty) return false
    if (remote ? overwriteVersion !== remote.version : overwriteVersion !== undefined) return false
    const expectedVersion = remote?.version ?? binding.version
    return performSave('update', {
      publishAction: 'newVersion',
      targetId: remote?.item.id ?? binding.entryId,
      expectedVersion,
    }, expectedVersion + 1, '已保存到', '保存失败')
  }
  const saveRef = useRef(saveBound)
  saveRef.current = saveBound
  const saveAsNew = async (): Promise<boolean> => {
    if (!binding) return false
    return performSave('create', {
      publishAction: 'create',
    }, 1, '已另存为', '另存失败')
  }
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        // Ctrl+S 是宿主也在用的键：焦点不在本工作台时不能吞掉（宿主的保存/浏览器行为归宿主）。
        const focus = document.activeElement
        const inWorkbench = !focus || focus === document.body || (focus instanceof Element && !!focus.closest('.db-workbench'))
        if (!inWorkbench) return
        event.preventDefault()
        if (!sql.trim()) { onStatus({ failed: true, message: '没有可保存的 SQL' }); return }
        if (saveBusy || unavailable) return
        if (binding) { void saveRef.current(); return }
        setSaveError('')
        setSaveOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, sql, saveBusy, binding, unavailable])

  return {
    title, setTitle, meta, setMeta, savedTitle, setSavedTitle, savedMeta, remote, unavailable, similarHits, dirty, unverified,
    saveOpen, setSaveOpen, saveError, setSaveError, saveBusy, setSaveBusy, saveSuccess, setSaveSuccess, saveDefaultName, saveNameHint, saveParseHint, saveNameLoading, saveSimilar,
    checkRemote, applyRemote, saveBound, saveAsNew, lastSavedSql,
  }
}
