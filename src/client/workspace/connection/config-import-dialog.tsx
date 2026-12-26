import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, FileText, LoaderCircle, Search, X } from 'lucide-react'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button, IconButton } from '../parts/controls/button.tsx'
import { SelectionCheckbox } from '../parts/controls/selection-checkbox.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { checkState, toggleIds } from '../../selection-model.ts'
import {
  CONFIG_IMPORT_BATCH_LIMIT,
  CONFIG_IMPORT_MAX_FILES,
  CONFIG_IMPORT_MAX_FILE_BYTES,
  CONFIG_IMPORT_MAX_TOTAL_BYTES,
  configCandidateDisplayMeta,
  configFormatFromName,
  parseConfigDocuments,
  type ConfigCandidate,
  type ConfigDocument,
  type ConfigImportParseResult,
} from '../../../shared/config-import.ts'
import { CONNECTION_ENVIRONMENTS } from '../../../shared/connection-permission.ts'
import { environmentLabel, type Connection, type Environment, type ImportConnectionItem, type ImportPreviewItem, type WorkspaceBridge } from '../../../shared/workbench.ts'
import type { DiscoveredPrefill } from './connection-form.tsx'

const UNSUPPORTED = '当前版本不支持从配置文件导入。'
const ENVIRONMENTS: readonly Environment[] = ['unset', ...CONNECTION_ENVIRONMENTS]
const ENV_SHORT: Record<Environment, string> = { unset: '未设置', sit: 'SIT', uat: 'UAT', pvt: 'PVT' }
const FILE_ACCEPT = '.yml,.yaml,.properties,.json'
const FILE_EXTENSIONS = ['.yml', '.yaml', '.properties', '.json']

type ViewStatus = 'ok' | 'existing' | 'incomplete' | 'conflict' | 'unsupported'
const STATUS_VIEW: Record<ViewStatus, { label: string; tone: string }> = {
  ok: { label: '可导入', tone: 'ok' },
  existing: { label: '已存在', tone: 'muted' },
  incomplete: { label: '待补全', tone: 'warn' },
  conflict: { label: '冲突', tone: 'err' },
  unsupported: { label: '不支持', tone: 'muted' },
}
const STATUS_FILTERS: { value: 'all' | ViewStatus; label: string }[] = [
  { value: 'all', label: '全部状态' },
  { value: 'ok', label: '可导入' },
  { value: 'existing', label: '已存在' },
  { value: 'incomplete', label: '待补全' },
  { value: 'conflict', label: '冲突' },
  { value: 'unsupported', label: '不支持' },
]

type DocumentIssue = { sourceLabel: string; message: string }
type Recognized = {
  candidates: ConfigCandidate[]
  preview: ImportPreviewItem[]
  scanned: number
  truncated: boolean
  issues: DocumentIssue[]
}
type NacosScope = {
  connectionId: string
  connectionName: string
  namespaceId: string
  namespaceLabel: string
  targets: { group: string; dataIds?: string[] }[]
  description: string
}
type NacosConfigItem = { group: string; dataId: string; type: string }
type NamespaceOption = { id: string; label: string }
type ImportOutcome = {
  created: { name: string; meta: string }[]
  skipped: { name: string; meta: string }[]
  summary: string
  env: string
}

const errorText = (error: unknown, fallback: string) => {
  const raw = error instanceof Error ? error.message : ''
  const line = (raw.split('\n')[0] || fallback).trim()
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}
const unsupportedError = (error: unknown, fallback: string) => {
  const text = errorText(error, fallback)
  return /不支持|未知.*操作|unsupported/i.test(text) ? UNSUPPORTED : text
}
const byteLength = (text: string) => new TextEncoder().encode(text).length
const shortEnv = (value: Environment) => ENV_SHORT[value] || environmentLabel[value].split(' · ')[0]

function previewPayload(candidates: ConfigCandidate[]): ImportConnectionItem[] {
  return candidates.map(candidate => {
    const fields = candidate.fields
    return {
      name: fields.name || candidate.name || candidate.typeLabel,
      dialect: fields.dialect || candidate.dialect,
      ...fields,
    } as ImportConnectionItem
  })
}

function candidateStatus(candidate: ConfigCandidate, preview: ImportPreviewItem | undefined): ViewStatus {
  if (candidate.dialect === 'other' || candidate.issues.some(issue => issue.kind === 'unsupported')) return 'unsupported'
  if (candidate.issues.length) return 'incomplete'
  if (preview?.status === 'existing') return 'existing'
  if (preview?.status === 'conflict') return 'conflict'
  if (preview?.status === 'importable') return 'ok'
  return 'incomplete'
}

function candidateDetail(candidate: ConfigCandidate, status: ViewStatus, preview: ImportPreviewItem | undefined): string {
  if (status === 'ok') return configCandidateDisplayMeta(candidate)
  if (status === 'existing') return `已存在相同连接：${configCandidateDisplayMeta(candidate)}`
  if (status === 'conflict') return preview?.message || '已存在相同端点的连接，但关键字段不同，未覆盖。'
  const issues = candidate.issues.map(issue => issue.message).filter(Boolean).slice(0, 2).join('；')
  return issues || preview?.message || '字段不完整。'
}

function candidateSource(candidate: ConfigCandidate): string {
  const evidence = candidate.evidence
  const source = candidate.source === 'nacos' && evidence.group ? `${evidence.group} / ${evidence.dataId || evidence.sourceLabel}` : evidence.sourceLabel
  return `${source} · ${evidence.keyPath}`
}

function parseNamespaces(value: unknown): NamespaceOption[] {
  const items = value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : []
  const options = items.map(item => {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    return { id: typeof row.namespace === 'string' ? row.namespace : '', label: String(row.namespaceShowName || row.namespace || 'public') }
  })
  if (!options.some(option => option.id === '')) options.unshift({ id: '', label: 'public' })
  return options
}

function parseConfigPage(value: unknown): { items: NacosConfigItem[]; total?: number } {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const raw = Array.isArray(record.items) ? record.items : []
  const items: NacosConfigItem[] = []
  for (const entry of raw) {
    const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
    if (typeof row.group !== 'string' || !row.group || typeof row.dataId !== 'string' || !row.dataId) continue
    const typeText = typeof row.type === 'string' ? row.type : ''
    items.push({ group: row.group, dataId: row.dataId, type: configFormatFromName(row.dataId, typeText) || typeText.toLowerCase() || 'text' })
  }
  const total = Number(record.total)
  return { items, total: Number.isFinite(total) ? total : undefined }
}

function fileTypeLabel(type: string, dataId?: string): string {
  const normalized = dataId ? configFormatFromName(dataId, type) : type
  return (normalized || type || 'TEXT').toUpperCase()
}

function parseDiscovered(value: unknown): { engine: 'mysql' | 'oracle'; host: string; port: number; database: string; username: string; password?: string; oracleMode?: 'service' | 'sid' }[] {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const sources = Array.isArray(record.sources) ? record.sources : []
  return sources.flatMap(entry => {
    const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
    if ((row.engine !== 'mysql' && row.engine !== 'oracle') || typeof row.host !== 'string' || typeof row.port !== 'number') return []
    return [{
      engine: row.engine,
      host: row.host,
      port: row.port,
      database: typeof row.database === 'string' ? row.database : '',
      username: typeof row.username === 'string' ? row.username : '',
      password: typeof row.password === 'string' && row.password ? row.password : undefined,
      oracleMode: row.oracleMode === 'sid' ? 'sid' : row.oracleMode === 'service' ? 'service' : undefined,
    }]
  })
}

export function ConfigImportDialog({ bridge, onBack, onClose, onImported, onPrefill }: {
  bridge: WorkspaceBridge
  onBack(): void
  onClose(): void
  onImported(): void
  onPrefill?(prefill: DiscoveredPrefill): void
}) {
  const supported = typeof bridge.importPreview === 'function' && typeof bridge.importConnections === 'function'
  const [tab, setTab] = useState<'file' | 'nacos'>('file')
  const [environment, setEnvironment] = useState<Environment>('unset')
  const [reading, setReading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [outcome, setOutcome] = useState<ImportOutcome>()
  const [localDocs, setLocalDocs] = useState<ConfigDocument[]>([])
  const [fileIssues, setFileIssues] = useState<DocumentIssue[]>([])
  const [localState, setLocalState] = useState<Recognized>()
  const [filter, setFilter] = useState<'all' | ViewStatus>('all')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [nacosConnections, setNacosConnections] = useState<Connection[]>()
  const [nacosError, setNacosError] = useState('')
  const [selectedConnectionId, setSelectedConnectionId] = useState('')
  const [namespaces, setNamespaces] = useState<NamespaceOption[]>()
  const [namespaceError, setNamespaceError] = useState('')
  const [namespaceId, setNamespaceId] = useState('')
  const [configRows, setConfigRows] = useState<NacosConfigItem[]>()
  const [configError, setConfigError] = useState('')
  const [configTruncated, setConfigTruncated] = useState(false)
  const [treeSearch, setTreeSearch] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [pickedDataIds, setPickedDataIds] = useState<Set<string>>(new Set())
  const [manualGroup, setManualGroup] = useState('')
  const [nacosStage, setNacosStage] = useState<'select' | 'preview'>('select')
  const [nacosScope, setNacosScope] = useState<NacosScope>()
  const [nacosState, setNacosState] = useState<Recognized>()
  const [prefillingId, setPrefillingId] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const requestId = useRef(0)
  const actionController = useRef<AbortController>()
  const busy = reading || submitting

  useEffect(() => () => {
    alive.current = false
    requestId.current += 1
    actionController.current?.abort()
  }, [])

  const cancelAction = () => {
    requestId.current += 1
    actionController.current?.abort()
    actionController.current = undefined
    if (alive.current) { setReading(false); setPrefillingId('') }
  }

  const runPreview = async (candidates: ConfigCandidate[]): Promise<ImportPreviewItem[]> => {
    if (!candidates.length) return []
    if (!bridge.importPreview) throw new Error(UNSUPPORTED)
    const value = await bridge.importPreview(previewPayload(candidates))
    if (!Array.isArray(value)) throw new Error('导入预览返回了无效结果。')
    return value
  }

  const recognizeLocal = async (docs: ConfigDocument[], issues: DocumentIssue[]) => {
    const token = ++requestId.current
    setReading(true); setMessage(''); setSelected(new Set())
    try {
      const parsed: ConfigImportParseResult = parseConfigDocuments(docs)
      const preview = await runPreview(parsed.candidates)
      if (!alive.current || token !== requestId.current) return
      setLocalState({
        candidates: parsed.candidates, preview, scanned: docs.length, truncated: false,
        issues: [...issues, ...parsed.documentIssues.map(issue => ({ sourceLabel: issue.sourceLabel, message: issue.message }))],
      })
    } catch (error) {
      if (alive.current && token === requestId.current) {
        setLocalState({ candidates: [], preview: [], scanned: docs.length, truncated: false, issues })
        setMessage(unsupportedError(error, '识别配置失败。'))
      }
    } finally {
      if (alive.current && token === requestId.current) setReading(false)
    }
  }

  const pickFiles = async (list: FileList | null) => {
    if (!list || busy) return
    const chosen = [...list]
    if (fileInput.current) fileInput.current.value = ''
    if (!chosen.length) return
    const token = ++requestId.current
    setReading(true); setMessage('')
    const docs = [...localDocs]
    const issues: DocumentIssue[] = []
    let total = docs.reduce((sum, doc) => sum + byteLength(doc.content), 0)
    for (const file of chosen) {
      if (docs.length >= CONFIG_IMPORT_MAX_FILES) { issues.push({ sourceLabel: file.name, message: `超过 ${CONFIG_IMPORT_MAX_FILES} 个文件上限，已跳过。` }); continue }
      if (!FILE_EXTENSIONS.some(extension => file.name.toLowerCase().endsWith(extension))) { issues.push({ sourceLabel: file.name, message: '仅支持 .yml / .yaml / .properties / .json 文件。' }); continue }
      if (file.size > CONFIG_IMPORT_MAX_FILE_BYTES) { issues.push({ sourceLabel: file.name, message: '超过 1 MiB，已跳过。' }); continue }
      if (total + file.size > CONFIG_IMPORT_MAX_TOTAL_BYTES) { issues.push({ sourceLabel: file.name, message: '超过 10 MiB 总量上限，已跳过。' }); continue }
      try {
        const text = (await file.text()).replace(/^\uFEFF/, '')
        if (!text.trim()) { issues.push({ sourceLabel: file.name, message: '文件内容为空。' }); continue }
        docs.push({ source: 'file', sourceLabel: file.name, content: text, fileIndex: docs.length })
        total += file.size
      } catch {
        issues.push({ sourceLabel: file.name, message: '读取失败，已跳过。' })
      }
    }
    if (!alive.current || token !== requestId.current) return
    setLocalDocs(docs); setFileIssues(issues)
    setLocalState(undefined); setSelected(new Set())
    if (!docs.length) { setReading(false); setLocalState({ candidates: [], preview: [], scanned: 0, truncated: false, issues }); return }
    await recognizeLocal(docs, issues)
  }

  const removeFile = (index: number) => {
    if (busy) return
    cancelAction()
    const docs = localDocs.filter((_, current) => current !== index).map((doc, current) => ({ ...doc, fileIndex: current }))
    const issues = fileIssues.filter(issue => docs.some(doc => doc.sourceLabel === issue.sourceLabel))
    setLocalDocs(docs); setFileIssues(issues); setLocalState(undefined); setSelected(new Set()); setMessage('')
    if (docs.length) void recognizeLocal(docs, issues)
    else setLocalState({ candidates: [], preview: [], scanned: 0, truncated: false, issues })
  }

  const selectedConnection = nacosConnections?.find(item => item.id === selectedConnectionId)

  useEffect(() => {
    if (!supported) return
    if (!bridge.listWorkspace || !bridge.sourceRequest) { setNacosError(UNSUPPORTED); setNacosConnections([]); return }
    let cancelled = false
    setNacosError('')
    void bridge.listWorkspace().then(snapshot => {
      if (cancelled) return
      const rows = (snapshot.connections || []).filter(item => item.dialect === 'nacos' && item.live)
      setNacosConnections(rows)
      setSelectedConnectionId(current => rows.some(row => row.id === current) ? current : rows[0]?.id || '')
    }).catch(error => { if (!cancelled) { setNacosError(errorText(error, '读取连接列表失败。')); setNacosConnections([]) } })
    return () => { cancelled = true }
  }, [bridge, supported])

  useEffect(() => {
    if (!selectedConnection || !bridge.sourceRequest) return
    const controller = new AbortController()
    actionController.current?.abort()
    setNamespaces(undefined); setNamespaceError(''); setConfigRows(undefined); setConfigError(''); setConfigTruncated(false)
    setNamespaceId(selectedConnection.database || ''); setPickedDataIds(new Set()); setExpandedGroups(new Set())
    setTreeSearch(''); setNacosStage('select'); setNacosState(undefined); setNacosScope(undefined); setMessage('')
    void bridge.sourceRequest(selectedConnection, 'nacos-request', { operation: 'nacos-namespaces' }, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        const options = parseNamespaces(value)
        setNamespaces(options)
        setNamespaceId(current => options.some(option => option.id === current) ? current : options[0]?.id || '')
      })
      .catch(error => {
        if (controller.signal.aborted) return
        setNamespaces([])
        setNamespaceError(unsupportedError(error, '读取 Namespace 失败。'))
      })
    return () => controller.abort()
  }, [selectedConnection, bridge])

  useEffect(() => {
    if (!selectedConnection || !bridge.sourceRequest || !namespaces?.length) return
    if (!namespaces.some(option => option.id === namespaceId)) return
    const controller = new AbortController()
    actionController.current?.abort()
    setConfigRows(undefined); setConfigError(''); setConfigTruncated(false); setPickedDataIds(new Set())
    setExpandedGroups(new Set()); setNacosStage('select'); setNacosState(undefined); setNacosScope(undefined); setMessage('')
    const load = async () => {
      const rows: NacosConfigItem[] = []
      const seen = new Set<string>()
      let truncated = false
      let total: number | undefined
      for (const pageNo of [1, 2]) {
        const value = await bridge.sourceRequest!(selectedConnection, 'nacos-request', { operation: 'nacos-configs', namespaceId, pageNo, pageSize: 100 }, controller.signal)
        if (controller.signal.aborted) return
        const page = parseConfigPage(value)
        if (page.total !== undefined) total = page.total
        for (const item of page.items) {
          const key = `${item.group}\0${item.dataId}`
          if (seen.has(key)) continue
          seen.add(key)
          rows.push(item)
        }
        if (pageNo === 1) {
          if (total !== undefined ? total <= 100 : page.items.length < 100) break
        }
      }
      if (controller.signal.aborted) return
      if ((total !== undefined && total > rows.length) || (total === undefined && rows.length >= 200)) truncated = true
      setConfigRows(rows)
      setConfigTruncated(truncated)
      setExpandedGroups(new Set(rows[0]?.group ? [rows[0].group] : []))
    }
    void load().catch(error => {
      if (controller.signal.aborted) return
      setConfigRows([])
      setConfigError(unsupportedError(error, '读取配置列表失败。'))
    })
    return () => controller.abort()
  }, [selectedConnection, namespaces, namespaceId, bridge])

  const runNacosRecognition = async (targets: { group: string; dataIds?: string[] }[], description: string, scope: Omit<NacosScope, 'targets' | 'description'>) => {
    if (!selectedConnection || !bridge.sourceRequest || reading) return
    const controller = new AbortController()
    actionController.current?.abort()
    actionController.current = controller
    const token = ++requestId.current
    setReading(true); setMessage(''); setSelected(new Set()); setNacosStage('preview')
    setNacosScope({ ...scope, targets, description })
    try {
      const value = await bridge.sourceRequest(selectedConnection, 'nacos-request', { operation: 'nacos-config-preview', namespaceId, targets }, controller.signal)
      if (controller.signal.aborted || !alive.current || token !== requestId.current) return
      const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
      if (!Array.isArray(record.candidates)) throw new Error('配置识别返回了无效结果。')
      const candidates = record.candidates as ConfigCandidate[]
      const issues: DocumentIssue[] = (Array.isArray(record.documentIssues) ? record.documentIssues : []).flatMap(entry => {
        const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
        return typeof row.message === 'string' ? [{ sourceLabel: typeof row.sourceLabel === 'string' ? row.sourceLabel : '配置', message: row.message }] : []
      })
      const preview = await runPreview(candidates)
      if (controller.signal.aborted || !alive.current || token !== requestId.current) return
      setNacosState({ candidates, preview, scanned: Number(record.scanned) || 0, truncated: record.truncated === true, issues })
    } catch (error) {
      if (controller.signal.aborted || !alive.current || token !== requestId.current) return
      setNacosStage('select')
      setNacosState(undefined)
      setMessage(unsupportedError(error, '识别所选配置失败。'))
    } finally {
      if (alive.current && token === requestId.current) setReading(false)
    }
  }

  const chooseTab = (next: 'file' | 'nacos') => {
    if (next === tab) return
    if (busy) {
      cancelAction()
      if (nacosStage === 'preview' && !nacosState) setNacosStage('select')
    }
    setMessage(''); setFilter('all'); setSearch('')
    setTab(next)
    if (next === 'file' && localDocs.length && !localState) void recognizeLocal(localDocs, fileIssues)
  }

  const selectedTargets = (): { group: string; dataIds: string[] }[] => {
    const map = new Map<string, string[]>()
    for (const key of pickedDataIds) {
      const [group, dataId] = key.split('\0')
      const list = map.get(group) || []
      list.push(dataId)
      map.set(group, list)
    }
    return [...map].map(([group, dataIds]) => ({ group, dataIds }))
  }

  const selectedDescription = (targets: { group: string; dataIds?: string[] }[]): string => {
    const explicit = targets.filter(target => target.dataIds !== undefined)
    const total = explicit.reduce((sum, target) => sum + (target.dataIds?.length || 0), 0)
    if (explicit.length === targets.length) {
      const names = targets.flatMap(target => (target.dataIds || []).map(dataId => `${target.group} / ${dataId}`))
      const shown = names.slice(0, 2).join('、')
      return `已选 ${total} 个 Data ID：${shown}${names.length > 2 ? ` 等 ${names.length} 个` : ''}`
    }
    return `整组扫描：${targets.map(target => target.group).join('、')}`
  }

  const recognizePicked = () => {
    const targets = selectedTargets()
    if (!selectedConnection || !targets.length) return
    const namespaceLabel = namespaces?.find(option => option.id === namespaceId)?.label || (namespaceId || 'public')
    void runNacosRecognition(targets, selectedDescription(targets), {
      connectionId: selectedConnection.id, connectionName: selectedConnection.name,
      namespaceId, namespaceLabel,
    })
  }

  const scanManualGroup = () => {
    const group = manualGroup.trim()
    if (!selectedConnection || !group) return
    const namespaceLabel = namespaces?.find(option => option.id === namespaceId)?.label || (namespaceId || 'public')
    const targets = [{ group }]
    void runNacosRecognition(targets, `整组扫描：${group}`, {
      connectionId: selectedConnection.id, connectionName: selectedConnection.name,
      namespaceId, namespaceLabel,
    })
  }

  const prefillFromNacos = async (candidate: ConfigCandidate) => {
    if (!selectedConnection || !bridge.sourceRequest || !onPrefill || prefillingId) return
    const controller = new AbortController()
    actionController.current?.abort()
    actionController.current = controller
    setPrefillingId(candidate.candidateId); setMessage('')
    try {
      const group = candidate.evidence.group || ''
      const dataId = candidate.evidence.dataId || candidate.evidence.sourceLabel
      const value = await bridge.sourceRequest(selectedConnection, 'nacos-request', {
        operation: 'nacos-datasource-discovery', namespaceId: candidate.evidence.namespaceId ?? namespaceId, group, ...(dataId ? { dataIds: [dataId] } : {}),
      }, controller.signal)
      if (controller.signal.aborted || !alive.current) return
      const sources = parseDiscovered(value)
      const fields = candidate.fields
      const match = sources.find(item => item.engine === candidate.dialect
        && item.host === fields.host && item.port === fields.port
        && item.database === (fields.database || '')
        && (!fields.username || item.username === fields.username)
        && (!fields.oracleMode || !item.oracleMode || item.oracleMode === fields.oracleMode))
        || sources.find(item => item.engine === candidate.dialect && item.host === fields.host && item.port === fields.port)
      if (!match) throw new Error('没有从该配置识别到可填入的连接。')
      onPrefill({
        dialect: match.engine, host: match.host, port: match.port, database: match.database,
        username: match.username, password: match.password,
        ...(match.engine === 'oracle' ? { oracleMode: match.oracleMode || fields.oracleMode || 'service' } : {}),
      })
      onClose()
    } catch (error) {
      if (!controller.signal.aborted && alive.current) setMessage(unsupportedError(error, '读取配置失败。'))
    } finally {
      if (alive.current) setPrefillingId('')
    }
  }

  const activeState = tab === 'file' ? localState : nacosState
  const candidates = activeState?.candidates || []
  const rows = useMemo(() => candidates.map((candidate, index) => {
    const preview = activeState?.preview[index]
    const status = candidateStatus(candidate, preview)
    const detail = candidateDetail(candidate, status, preview)
    const query = search.trim().toLowerCase()
    const searchable = [candidate.name, candidate.typeLabel, candidate.fields.host, candidate.fields.database, candidate.fields.username, candidate.fields.brokers?.join(' '), candidate.evidence.sourceLabel, candidate.evidence.dataId, candidate.evidence.group, candidate.evidence.keyPath, detail].filter(Boolean).join(' ').toLowerCase()
    return { key: `c:${index}`, index, candidate, status, detail, searchable, matchesSearch: !query || searchable.includes(query) }
  }), [activeState, search])
  const counts = useMemo(() => {
    const next: Record<'all' | ViewStatus, number> = { all: rows.length, ok: 0, existing: 0, incomplete: 0, conflict: 0, unsupported: 0 }
    for (const row of rows) next[row.status] += 1
    return next
  }, [rows])
  const visible = rows.filter(row => (filter === 'all' || row.status === filter) && row.matchesSearch)
  const selectableRows = visible.filter(row => row.status === 'ok')
  const selectedSelectable = selectableRows.filter(row => selected.has(row.key))
  const visibleState = checkState(selectedSelectable.length, selectableRows.length)
  const limitReached = selected.size >= CONFIG_IMPORT_BATCH_LIMIT
  const importableOverLimit = counts.ok > CONFIG_IMPORT_BATCH_LIMIT

  const toggleRow = (key: string) => {
    if (busy || limitReached) return
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const toggleRowKeys = (keys: readonly string[], checked: boolean) => {
    if (busy || !keys.length) return
    setSelected(previous => {
      if (!checked) return toggleIds(previous, keys, false)
      const room = Math.max(0, CONFIG_IMPORT_BATCH_LIMIT - previous.size)
      return toggleIds(previous, keys.slice(0, room), true)
    })
  }

  const submit = async () => {
    if (busy || !selected.size || !bridge.importConnections) return
    const chosen = rows.filter(row => selected.has(row.key) && row.status === 'ok').map(row => row.candidate)
    if (!chosen.length) return
    setSubmitting(true); setMessage('')
    try {
      const payload = previewPayload(chosen).map(item => ({ ...item, environment }))
      const reply = await bridge.importConnections(payload)
      if (!alive.current) return
      const envLabel = shortEnv(environment)
      const created = reply.created.map(row => ({ name: row.name, meta: `新建（环境 ${envLabel}）` }))
      const skipped = reply.skipped.map(row => ({
        name: row.name,
        meta: `未导入：${row.reason === 'duplicate' ? '已存在相同连接。' : row.reason === 'conflict' ? (row.message || '字段冲突。') : (row.message || '字段无效。')}`,
      }))
      const summary = `新增 ${created.length} 条连接${skipped.length ? `，跳过 ${skipped.length} 条` : ''}。`
      setOutcome({ created, skipped, summary, env: envLabel })
      if (created.length) onImported()
    } catch (error) {
      if (alive.current) setMessage(unsupportedError(error, '导入失败。'))
    } finally {
      if (alive.current) setSubmitting(false)
    }
  }

  const allGroups = useMemo(() => {
    const map = new Map<string, NacosConfigItem[]>()
    for (const item of configRows || []) {
      const list = map.get(item.group) || []
      list.push(item)
      map.set(item.group, list)
    }
    return [...map].map(([group, items]) => ({ group, items: items.sort((left, right) => left.dataId.localeCompare(right.dataId)) }))
      .sort((left, right) => left.group.localeCompare(right.group))
  }, [configRows])
  const treeGroups = useMemo(() => {
    const query = treeSearch.trim().toLowerCase()
    if (!query) return allGroups
    return allGroups.flatMap(group => {
      if (group.group.toLowerCase().includes(query)) return [group]
      const items = group.items.filter(item => item.dataId.toLowerCase().includes(query))
      return items.length ? [{ group: group.group, items }] : []
    })
  }, [allGroups, treeSearch])
  const groupKeys = (group: string) => (allGroups.find(entry => entry.group === group)?.items || []).map(item => `${group}\0${item.dataId}`)
  const toggleGroupExpand = (group: string) => setExpandedGroups(previous => {
    const next = new Set(previous)
    if (next.has(group)) next.delete(group)
    else next.add(group)
    return next
  })
  const toggleTreeKeys = (keys: readonly string[], checked: boolean) => {
    if (busy) return
    setPickedDataIds(previous => toggleIds(previous, keys, checked))
  }
  const toggleDataId = (key: string) => {
    if (busy) return
    setPickedDataIds(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const statusSummary = (state: Recognized | undefined): string | undefined => {
    if (!state || !state.candidates.length) return undefined
    const parts = (['ok', 'existing', 'incomplete', 'conflict', 'unsupported'] as ViewStatus[])
      .map(status => ({ status, count: rows.filter(row => row.status === status).length }))
      .filter(entry => entry.count > 0)
      .map(entry => `${STATUS_VIEW[entry.status].label} ${entry.count}`)
    const source = tab === 'file' ? `${localDocs.length} 个文件` : `${state.scanned} 个 Data ID`
    return `已读取 ${source}，识别 ${state.candidates.length} 条候选：${parts.join('、')}。`
  }

  const lead = outcome ? undefined : <IconButton label="返回选择导入来源" disabled={busy} onClick={() => { cancelAction(); onBack() }}><ChevronLeft size={14} /></IconButton>

  const footer = outcome
    ? <><span className="db-dialog-lead" /><Button variant="primary" onClick={onClose}>完成</Button></>
    : tab === 'nacos' && nacosStage === 'select'
      ? <>
          <span className="db-dialog-lead">已选 {pickedDataIds.size} 项</span>
          <Button disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={busy || !pickedDataIds.size} onClick={recognizePicked}>{reading ? '正在识别所选配置…' : `识别所选配置（${pickedDataIds.size}）`}</Button>
        </>
      : <>
          <label className="db-nav-env" htmlFor="db-config-import-env">新连接环境</label>
          <select id="db-config-import-env" className="db-nav-env-select" value={environment} disabled={busy} aria-label="新连接环境" onChange={event => setEnvironment(event.target.value as Environment)}>
            {ENVIRONMENTS.map(value => <option key={value} value={value}>{shortEnv(value)}</option>)}
          </select>
          <span className="db-dialog-lead" />
          <Button disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={busy || !selected.size || selected.size > CONFIG_IMPORT_BATCH_LIMIT} onClick={() => void submit()}>{submitting ? '导入中…' : `导入所选（${selected.size}）`}</Button>
        </>

  const header = outcome ? null : <div className="db-cfg-tabs" role="tablist" aria-label="配置来源">
    <button type="button" role="tab" aria-selected={tab === 'file'} className={`db-cfg-tab${tab === 'file' ? ' is-active' : ''}`} onClick={() => chooseTab('file')}>本地文件</button>
    <button type="button" role="tab" aria-selected={tab === 'nacos'} className={`db-cfg-tab${tab === 'nacos' ? ' is-active' : ''}`} onClick={() => chooseTab('nacos')}>Nacos 配置</button>
  </div>

  const issueList = activeState?.issues || []
  const renderIssues = () => issueList.length > 0 && <div className="db-cfg-issues">
    {issueList.slice(0, 6).map((issue, index) => <p key={`${issue.sourceLabel}:${index}`} className="db-cfg-issue" role={index === 0 ? 'alert' : undefined} title={`${issue.sourceLabel}：${issue.message}`}>{issue.sourceLabel}：{issue.message}</p>)}
    {issueList.length > 6 && <p className="db-cfg-issue-more">另有 {issueList.length - 6} 项问题</p>}
  </div>

  const renderCandidates = (state: Recognized | undefined) => {
    if (!state || !state.candidates.length) return state?.issues.length ? null : <p className="db-cfg-empty">没有识别到可导入的连接。</p>
    return <div className="db-cfg-root">
      <p className="db-cfg-summary">{statusSummary(state)}</p>
    <div className="db-cfg-toolbar">
      <label className="db-nav-search db-cfg-search">
        <Search size={13} aria-hidden="true" />
        <input value={search} disabled={busy} placeholder="搜索名称、主机或来源" aria-label="搜索配置候选" onChange={event => { setSearch(event.target.value); setFilter('all') }} />
      </label>
      <select className="db-cfg-filter" value={filter} disabled={busy} aria-label="筛选配置候选" onChange={event => setFilter(event.target.value as 'all' | ViewStatus)}>
        {STATUS_FILTERS.map(option => <option key={option.value} value={option.value}>{option.label}{option.value === 'all' ? '' : ` ${counts[option.value]}`}</option>)}
      </select>
      <label className="db-cfg-pick-all" title="全选当前筛选的可导入项">
        <SelectionCheckbox
          checked={visibleState === 'checked'}
          indeterminate={visibleState === 'mixed'}
          disabled={busy || !selectableRows.length || limitReached}
          aria-label="全选可导入"
          onChange={checked => toggleRowKeys(selectableRows.map(row => row.key), checked)}
        />全选可导入
      </label>
      <button type="button" className="db-nav-link is-muted" disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>清空</button>
    </div>
    {importableOverLimit && <p className="db-cfg-limit" role="status">单次最多导入 {CONFIG_IMPORT_BATCH_LIMIT} 条，请分批导入</p>}
    {visible.length ? <div className="db-cfg-cand-list" role="group" aria-label="配置候选连接">
      {visible.map(row => {
        const isSelected = selected.has(row.key)
        const tone = STATUS_VIEW[row.status].tone
        const canPrefill = row.candidate.source === 'nacos' && (row.candidate.dialect === 'mysql' || row.candidate.dialect === 'oracle') && !!onPrefill && row.status !== 'unsupported'
        const disabled = busy || row.status !== 'ok' || (limitReached && !isSelected)
        return <div key={row.key} className={`db-cfg-cand${isSelected ? ' is-sel' : ''}${row.status !== 'ok' ? ' is-off' : ''}`}>
          <label className="db-cfg-cand-hit">
            <SelectionCheckbox checked={isSelected} disabled={disabled} aria-label={row.candidate.name || row.candidate.typeLabel} onChange={() => toggleRow(row.key)} />
          </label>
          <div className="db-cfg-cand-main">
            <div className="db-cfg-cand-l1">
              <span className="db-cfg-cand-name" title={row.candidate.name}>{row.candidate.name || row.candidate.typeLabel}</span>
              <span className="db-cfg-badge is-type">{row.candidate.typeLabel}</span>
              <span className={`db-cfg-badge is-${tone}`}>{STATUS_VIEW[row.status].label}</span>
              {canPrefill && <button type="button" className="db-cfg-link" disabled={busy || !!prefillingId} onClick={() => void prefillFromNacos(row.candidate)}>{prefillingId === row.candidate.candidateId ? '读取中…' : '填入新建连接'}</button>}
            </div>
            <span className={`db-cfg-cand-meta${row.status === 'incomplete' ? ' is-warn' : row.status === 'conflict' || row.status === 'unsupported' ? ' is-err' : ''}`} title={row.detail}>{row.detail}</span>
            <span className="db-cfg-cand-src" title={candidateSource(row.candidate)}>{candidateSource(row.candidate)}</span>
          </div>
        </div>
      })}
    </div> : <div className="db-cfg-empty">{rows.length ? '没有匹配的候选连接' : '没有识别到可导入的连接。'}</div>}
  </div>
  }

  const renderLocal = () => <div className="db-cfg-root">
    <div className="db-cfg-file-pick">
      <label className={`db-iop-pick${busy ? ' is-disabled' : ''}`}>
        <input ref={fileInput} type="file" multiple accept={FILE_ACCEPT} aria-label="选择配置文件" disabled={busy} onChange={event => void pickFiles(event.target.files)} />
        <FileText size={13} aria-hidden="true" />选择配置文件
      </label>
      <span className="db-cfg-file-hint">支持 .yml / .yaml / .properties / .json，可多选</span>
    </div>
    {localDocs.length > 0 && <div className="db-cfg-file-chips">
      {localDocs.map((doc, index) => <span key={`${doc.sourceLabel}:${index}`} className="db-cfg-file-chip">
        <b title={doc.sourceLabel}>{doc.sourceLabel}</b>
        <button type="button" aria-label={`移除 ${doc.sourceLabel}`} disabled={busy} onClick={() => removeFile(index)}><X size={11} /></button>
      </span>)}
    </div>}
    {renderIssues()}
    {reading && tab === 'file'
      ? <p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在识别所选配置…</p>
      : localState && renderCandidates(localState)}
  </div>

  const renderNacos = () => {
    if (!supported || !bridge.sourceRequest) return <div className="db-cfg-root"><p className="db-cfg-unsupported" role="alert">{UNSUPPORTED}</p></div>
    if (!nacosConnections && !nacosError) return <div className="db-cfg-root"><p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在读取 Nacos 连接…</p></div>
    if (nacosError && !nacosConnections) return <div className="db-cfg-root"><ResourceError message={nacosError} /></div>
    if (nacosConnections?.length === 0) return <div className="db-cfg-root"><p className="db-cfg-empty">没有已连接的 Nacos 连接，请先在左侧连接树中连接。</p></div>
    const selecting = nacosStage === 'select'
    return <div className="db-cfg-root">
      {!selecting && nacosScope && <div className="db-cfg-changed">
        <span title={`${nacosScope.connectionName} · ${nacosScope.namespaceLabel} · ${nacosScope.description}`}>{nacosScope.connectionName} · {nacosScope.namespaceLabel} · {nacosScope.description}</span>
        <button type="button" className="db-cfg-link" disabled={busy} onClick={() => { cancelAction(); setNacosStage('select'); setMessage('') }}>更改选择</button>
      </div>}
      {selecting && <>
        <div className="db-cfg-select-row">
          <label>Nacos 连接
            <select value={selectedConnectionId} disabled={busy || !nacosConnections?.length} aria-label="Nacos 连接" onChange={event => setSelectedConnectionId(event.target.value)}>
              {nacosConnections?.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
            </select>
          </label>
          <label>Namespace
            <select value={namespaceId} disabled={busy || !namespaces?.length} aria-label="Namespace" onChange={event => setNamespaceId(event.target.value)}>
              {namespaces?.map(option => <option key={option.id || 'public'} value={option.id}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {namespaceError && <ResourceError message={namespaceError} />}
        {!namespaces && !namespaceError && <p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在读取 Namespace…</p>}
        {namespaces && <div className="db-cfg-tree">
          <div className="db-cfg-tree-head">
            <b>配置列表</b>
            <span className="db-cfg-tree-count">已载入 {configRows?.length ?? 0} 条，最多 200 条</span>
          </div>
          <label className="db-cfg-tree-search">
            <Search size={12} aria-hidden="true" />
            <input value={treeSearch} disabled={busy} placeholder="搜索 Group 或 Data ID" aria-label="搜索 Group 或 Data ID" onChange={event => setTreeSearch(event.target.value)} />
          </label>
          <div className="db-cfg-tree-list" role="tree" aria-label="Nacos 配置">
            {configError && <ResourceError message={configError} />}
            {!configError && configRows === undefined && <p className="db-cfg-tree-empty" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在读取配置列表…</p>}
            {!configError && configRows !== undefined && treeGroups.length === 0 && <p className="db-cfg-tree-empty">{configRows.length ? '没有匹配的配置' : '当前 Namespace 没有配置'}</p>}
            {treeGroups.map(group => {
              const keys = groupKeys(group.group)
              const groupSelected = keys.filter(key => pickedDataIds.has(key)).length
              const groupState = checkState(groupSelected, keys.length)
              const open = expandedGroups.has(group.group) || !!treeSearch.trim()
              return <div key={group.group} className="db-cfg-tree-group">
                <div className="db-cfg-tree-group-head" role="treeitem" aria-expanded={open}>
                  <button type="button" className="db-cfg-tree-toggle" aria-label={`${open ? '收起' : '展开'}分组 ${group.group}`} onClick={() => toggleGroupExpand(group.group)}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
                  <SelectionCheckbox
                    checked={groupState === 'checked'} indeterminate={groupState === 'mixed'}
                    disabled={busy || !keys.length} aria-label={`选择 ${group.group}`}
                    onChange={checked => toggleTreeKeys(keys, checked)}
                  />
                  <span className="db-cfg-tree-group-name">{group.group}</span>
                  <span className="db-cfg-tree-group-count">{group.items.length} 项</span>
                </div>
                {open && group.items.map(item => {
                  const key = `${group.group}\0${item.dataId}`
                  const checked = pickedDataIds.has(key)
                  return <div key={key} className="db-cfg-tree-data" role="treeitem" aria-selected={checked}>
                    <SelectionCheckbox checked={checked} disabled={busy} aria-label={`选择 ${item.dataId}`} onChange={() => toggleDataId(key)} />
                    <span className="db-cfg-tree-data-name" title={item.dataId}>{item.dataId}</span>
                    <span className="db-cfg-tree-data-type">{fileTypeLabel(item.type, item.dataId)}</span>
                  </div>
                })}
              </div>
            })}
          </div>
          <div className="db-cfg-tree-foot">
            <span>找不到分组？手动输入 Group</span>
            <input value={manualGroup} disabled={busy || !namespaces?.length} aria-label="手动输入 Group" placeholder="DEFAULT_GROUP" maxLength={256} onChange={event => setManualGroup(event.target.value)} />
            <Button disabled={busy || !selectedConnection || !namespaces?.length || !manualGroup.trim()} onClick={scanManualGroup}>扫描整组</Button>
          </div>
        </div>}
        {configTruncated && <p className="db-warning-note">仅载入前 200 条，请用手动 Group 扫描其余分组。</p>}
        {namespaces && <p className="db-cfg-summary">已选 <b>{pickedDataIds.size}</b> 个 Data ID；未加载的 Group 可展开后勾选或整组扫描。</p>}
      </>}
      {!selecting && (reading || !nacosState)
        ? <p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />正在识别所选配置…</p>
        : !selecting && nacosState && <>
            {renderIssues()}
            {nacosState.truncated && <p className="db-warning-note">结果已截断：只读取前 200 个 Data ID 或已达到 60 秒上限，请缩小范围后重试。</p>}
            {renderCandidates(nacosState)}
          </>}
    </div>
  }

  const renderOutcome = () => outcome && <div className="db-cfg-root">
    <div className="db-iop-run">
      <div className="db-iop-run-top">
        <CheckCircle2 size={14} className="is-ok" aria-hidden="true" />
        <span className="is-ok">{outcome.summary}</span>
        <span className="db-iop-run-time">{outcome.env}</span>
      </div>
    </div>
    {outcome.created.length + outcome.skipped.length > 0 && <div className="db-iop-list is-scroll db-nav-list">
      {[...outcome.created, ...outcome.skipped].map((row, index) => <div className="db-iop-item" key={`${row.name}:${index}`}>
        <div className="db-iop-item-main">
          <div className="db-nav-l1"><span className="db-nav-name" title={row.name}>{row.name}</span></div>
          <span className="db-nav-meta" title={row.meta}>{row.meta}</span>
        </div>
      </div>)}
    </div>}
  </div>

  return <DialogFrame
    title="从配置文件导入"
    ariaLabel="从配置文件导入"
    close={onClose}
    busy={busy}
    size="form"
    className="db-cfg-dialog"
    lead={lead}
    footer={footer}
  >
    {outcome ? renderOutcome() : !supported
      ? <div className="db-cfg-root"><p className="db-cfg-unsupported" role="alert">{UNSUPPORTED}</p></div>
      : <div className="db-cfg-root">
          {header}
          {message && <ResourceError message={message} />}
          {tab === 'file' ? renderLocal() : renderNacos()}
        </div>}
  </DialogFrame>
}