import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from '../workspace/parts/hooks/live-render.ts'
import {EmptyState} from '../workspace/parts/feedback/empty-state.tsx'
import {copyText as writeClipboard} from '../workspace/parts/feedback/clipboard.ts'
import {FormField} from '../workspace/parts/controls/form-field.tsx'
import {DialogFrame} from '../workspace/parts/overlay/dialog-frame.tsx'
import {useWorkbenchConfirm} from '../workspace/parts/overlay/confirm.tsx'
import {ResourceError} from '../workspace/parts/feedback/resource-error.tsx'
import {createRequestScope} from '../workspace/parts/request-scope.ts'
import {useNavigationGuard} from '../workspace/parts/navigation-guard.ts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { SolidFolder } from '../workspace/tree/solid-icons.tsx'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { RedisValue } from '../../shared/redis-result.ts'
import { RedisValueView as Value } from './value.tsx'
import { redisResourceIdentity } from './resource-identity.ts'
import { formatValue } from '../workspace/parts/formatted-cell-value.ts'
import { useDragResize } from '../workspace/parts/hooks/use-drag-resize.ts'
import { usePagedList } from '../workspace/parts/use-paged-list.ts'
import { useTabUsage } from '../workspace/tab-host.tsx'
import { SearchTree, SearchTreeNode, SearchTreeSplit } from '../workspace/tree/search-tree.tsx'
import { redisKeyMatches, redisScanMatch } from '../../shared/redis-scan-match.ts'
import { displayBytes, parseBytes, encodeTextBytes } from '../../shared/redis-bytes.ts'
import { buildKeyTree, defaultExpandedFolders, folderKeys, keyFolderPaths, type KeyFolder } from './key-tree.ts'
import { assistNativeInputKeyDown } from '../workspace/parts/controls/native-input-assist.ts'
import { REDIS_KEY_TYPE_FILTER_OTHER, redisKeyTypeMatches } from './type-model.ts'
import { TreePick } from '../workspace/tree/tree-pick.tsx'
import { checkState } from '../selection-model.ts'
import { detailCard, detailRows, hashFieldTtlChange, nextPage, redisKeyMetaItems, redisLoadedStats, rejectStringSave, rowSubmittable, stringFromDetail, tableColumns, viewKind, type KeyRow, type StringEncoding } from './key-model.ts'
import { RedisKeyToolbar } from './key-toolbar.tsx'
import { RedisKeyString } from './key-string.tsx'
import { RedisKeyTable } from './key-table.tsx'
import { RedisKeyStream } from './key-stream.tsx'
import { RedisKeyBitmap } from './key-bitmap.tsx'
import { RedisKeyCard } from './key-card.tsx'
import { RedisTypeIcon } from './type-icons.tsx'

const SCAN_ALL_PAGES = 200
const SCAN_PAGE_LIMIT = 10
const BATCH_KEY_LIMIT = 200
const TYPE_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'string', label: 'String' },
  { value: 'hash', label: 'Hash' },
  { value: 'list', label: 'List' },
  { value: 'set', label: 'Set' },
  { value: 'zset', label: 'ZSet' },
  { value: 'stream', label: 'Stream' },
  { value: 'json', label: 'JSON' },
  { value: 'timeseries', label: 'TimeSeries' },
  { value: 'bloom', label: 'Bloom' },
  { value: REDIS_KEY_TYPE_FILTER_OTHER, label: '其他' },
]
type KeyKind = 'string' | 'hash' | 'list' | 'set' | 'zset'

/** Overview must never be a silent blank pane: a render error shows a visible message. */
class RedisOverviewBoundary extends React.Component<{ children: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) { return { error } }
  render(): React.ReactNode {
    if (this.state.error) return <ResourceError message={`Key 总览渲染失败：${this.state.error.message}`} />
    return this.props.children
  }
}
type KeyView = StringEncoding | 'bit'
type KeyDraft = {
  name: string
  detail?: Record<string, unknown>
  /** 最近一次详情到达时间，用于 TTL 本地倒计时。 */
  detailAt?: number
  value: string
  view: KeyView
  pageCursor: string
  offset: number
  dirty: boolean
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length
}
function blankDraft(name: string): KeyDraft {
  return { name, value: '', view: 'text', pageCursor: '0', offset: 0, dirty: false }
}
function flagText(payload: Record<string, unknown> | undefined): string {
  const encoded = payload?.result as { result?: { value?: string } } | undefined
  return String(encoded?.result?.value ?? '')
}

/** 类型未知时保持中性 Key 图标：类型只由已拿到的 TYPE 结果决定，不猜。 */
function redisKeyIcon(keyTypes: Record<string, string>, name: string): React.ReactElement {
  return <RedisTypeIcon type={keyTypes[name]} className="db-search-tree-icon" />
}
function RedisKeyBranch({ folder, depth, active, onOpen, keyTypes, isExpanded, onToggle, checkedKeys, onToggleKeys }: {
  folder: KeyFolder; depth: number; active?: string; onOpen(name: string): void; keyTypes: Record<string, string>
  isExpanded(path: string): boolean; onToggle(path: string, open: boolean): void
  checkedKeys: ReadonlySet<string>; onToggleKeys(keys: readonly string[], next: boolean): void
}): React.ReactElement {
  const icon = <SolidFolder className="db-search-tree-icon" />
  const keyPick = (key: string) => {
    const checked = checkedKeys.has(key)
    return <TreePick checked={checked} label={`选择 Key ${displayBytes(key)}`} onToggle={() => onToggleKeys([key], !checked)} />
  }
  if (!folder.children.length && folder.key) {
    return <SearchTreeNode text={folder.label} title={displayBytes(folder.key)} depth={depth} selected={active === folder.key} icon={redisKeyIcon(keyTypes, folder.key)} pick={keyPick(folder.key)} onSelect={() => onOpen(folder.key!)} />
  }
  const keys = folderKeys(folder)
  let picked = 0
  for (const key of keys) if (checkedKeys.has(key)) picked += 1
  const state = checkState(picked, keys.length)
  const all = state === 'checked'
  // 默认自动展开到 Key 层（超预算时只展开顶层）；用户折叠过的目录保持折叠。
  // 类型只由图标表达，不再在行尾重复类型名（会和 Key 名粘连）。
  return <SearchTreeNode folder open={isExpanded(folder.path)} onToggle={next => onToggle(folder.path, next)} text={folder.label} depth={depth} icon={icon} trailing={<span className="db-muted">{folder.count}</span>}
    pick={<TreePick checked={all} indeterminate={state === 'mixed'} label={`选择 ${folder.label} 下的 ${keys.length} 个 Key`} onToggle={() => onToggleKeys(keys, !all)} />}>
    {folder.key && <SearchTreeNode text={folder.label} title={displayBytes(folder.key)} depth={depth + 1} selected={active === folder.key} icon={redisKeyIcon(keyTypes, folder.key)} pick={keyPick(folder.key)} onSelect={() => onOpen(folder.key!)} />}
    {folder.children.map(child => <RedisKeyBranch key={child.path} folder={child} depth={depth + 1} active={active} onOpen={onOpen} keyTypes={keyTypes} isExpanded={isExpanded} onToggle={onToggle} checkedKeys={checkedKeys} onToggleKeys={onToggleKeys} />)}
  </SearchTreeNode>
}

function RedisOverviewContents(props: { bridge: WorkspaceBridge; connection: Connection; refreshToken?: number; database?: string; onKeys?(names: readonly string[]): void; onKeyChange?(change: { operation: 'add' | 'remove' | 'rename'; name: string; next?: string }): void }): React.ReactElement {
  return <RedisOverviewBoundary><RedisOverviewInner {...props} /></RedisOverviewBoundary>
}

function RedisOverviewInner({ bridge, connection, refreshToken = 0, database = '', onKeys, onKeyChange }: {
  bridge: WorkspaceBridge; connection: Connection; refreshToken?: number; database?: string
  onKeys?(names: readonly string[]): void
  onKeyChange?(change: { operation: 'add' | 'remove' | 'rename'; name: string; next?: string }): void
}): React.ReactElement {
  const [pattern, setPattern] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [checkedKeys, setCheckedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; failed: number }>()
  const [batchStopping, setBatchStopping] = useState(false)
  const [batchError, setBatchError] = useState('')
  const [statsOpen, setStatsOpen] = useState(false)
  const statsButtonRef = useRef<HTMLButtonElement>(null)
  const statsPanelRef = useRef<HTMLDivElement>(null)
  const [batchTtlOpen, setBatchTtlOpen] = useState(false)
  const [batchTtlSeconds, setBatchTtlSeconds] = useState('')
  const [created, setCreated] = useState<string[]>([])
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const [started, setStarted] = useState(false)
  const [keyTypes, setKeyTypes] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<string>()
  // 用户手动展开/折叠的目录路径；未记录时按默认策略（自动展开到 Key 层）。
  const [folderToggles, setFolderToggles] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [draft, setDraft] = useState<KeyDraft>()
  const [reading, setReading] = useState(false)
  const [writing, setWriting] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState<KeyKind>('string')
  const [newField, setNewField] = useState('')
  const [newScore, setNewScore] = useState('0')
  const [newValue, setNewValue] = useState('')
  const [treeWidth, setTreeWidth] = useState(200)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const patternRef = useRef(pattern)
  const patternTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const patternReady = useRef(false)
  const scanMode = useRef<'page' | 'all'>('page')
  const scanToken = useRef(0)
  const readScope = useRef(createRequestScope(''))
  const shownKey = useRef('')
  const databaseRef = useRef(database)
  databaseRef.current = database
  const pageRef = useRef({ cursor: '0', offset: 0, bits: false })
  const writingRef = useRef(false)
  const batchRef = useRef(false)
  const batchStopRef = useRef(false)
  patternRef.current = pattern
  useEffect(() => {
    if (!statsOpen) return
    const closeOnPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (statsPanelRef.current?.contains(event.target) || statsButtonRef.current?.contains(event.target)) return
      setStatsOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setStatsOpen(false)
      statsButtonRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOnPointer, true)
    document.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', closeOnPointer, true)
      document.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [statsOpen])
  const {confirm,confirmation}=useWorkbenchConfirm()
  const startTreeResize = useDragResize((start, next) => {
    setTreeWidth(Math.round(Math.min(320, Math.max(180, treeWidth + (next.clientX - start.clientX)))))
  })
  const loadKeys = async (cursor: string | undefined, signal: AbortSignal) => {
    if (!databaseRef.current) return { items: [], nextCursor: undefined }
    if (!bridge.explorer) throw new Error('Redis 对象读取通道不可用。')
    const all = scanMode.current === 'all'
    scanMode.current = 'page'
    const match = redisScanMatch(patternRef.current)
    let next = cursor ?? '0'
    const items: string[] = []
    const types: Record<string, string> = {}
    for (let page = 0; page < (all ? SCAN_ALL_PAGES : SCAN_PAGE_LIMIT); page++) {
      if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
      const result = await bridge.explorer(connection, 'list', { cursor: next, search: match, database: databaseRef.current, withTypes: true }, signal)
      items.push(...result.nodes.map(node => node.title).filter(name => redisKeyMatches(displayBytes(name), patternRef.current)))
      for (const node of result.nodes) {
        const type = typeof node.metadata?.type === 'string' ? node.metadata.type : ''
        if (type) types[node.title] = type
      }
      next = result.nextCursor || '0'
      if (next === '0' || (!all && items.length > 0)) break
    }
    if (!signal.aborted) {
      if (Object.keys(types).length) setKeyTypes(previous => ({ ...previous, ...types }))
      onKeys?.(items)
    }
    return { items, nextCursor: next === '0' ? undefined : next }
  }
  const paged = usePagedList(loadKeys, redisResourceIdentity(connection, database))
  const redisKey = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    if (!bridge.redis || !connection.live) throw new Error('请先连接 Redis。')
    return bridge.redis(connection, 'redis-key', { ...input, database: databaseRef.current }, signal) as unknown as Record<string, unknown>
  }
  const refreshGate = useRef<{ id: number; promise?: Promise<boolean>; queued: boolean }>({ id: 0, queued: false })
  const refreshKeys = useCallback((abort = false) => {
    const gate = refreshGate.current
    if (!abort && gate.promise) { gate.queued = true; return gate.promise }
    const runId = ++gate.id
    gate.queued = false
    const token = ++scanToken.current
    setCreated([])
    setRemoved(new Set())
    scanMode.current = 'page'
    const promise = paged.replace().then(ok => {
      if (ok && token === scanToken.current) setStarted(true)
      return ok
    })
    gate.promise = promise
    void promise.finally(() => {
      if (gate.id !== runId) return
      gate.promise = undefined
      if (gate.queued) { gate.queued = false; void refreshKeys() }
    })
    return promise
  }, [paged.replace])
  const fresh = async () => {
    if (patternTimer.current) clearTimeout(patternTimer.current)
    await refreshKeys(true)
  }
  const more = async (all: boolean) => {
    const token = ++scanToken.current
    scanMode.current = all ? 'all' : 'page'
    const ok = started && paged.nextCursor ? await paged.append() : await paged.replace()
    if (ok && token === scanToken.current) setStarted(true)
  }

  const loadedIdentity = useRef('')
  useEffect(() => {
    ++scanToken.current
    setStarted(false)
    setCreated([])
    setRemoved(new Set())
    setSelected(undefined)
    setDraft(undefined)
    shownKey.current = ''
    setDetailError('')
    setKeyTypes({})
    setFolderToggles(new Map())
    setTypeFilter('')
    setStatsOpen(false)
    setCheckedKeys(new Set())
    setBatchError('')
    setBatchProgress(undefined)
    setBatchStopping(false)
    batchStopRef.current = false
    setBatchTtlOpen(false)
    setBatchTtlSeconds('')
    setCreating(false)
    loadedIdentity.current = ''
    refreshGate.current = { id: refreshGate.current.id, queued: false }
    paged.reset()
    return () => { scanToken.current += 1; paged.reset(); readScope.current.invalidate(redisResourceIdentity(connection, database)) }
  }, [connection.id, connection.generation, database])
  useEffect(() => {
    if (!connection.live || !database) return
    const identity = redisResourceIdentity(connection, database)
    if (loadedIdentity.current === identity) return
    loadedIdentity.current = identity
    void refreshKeys()
  }, [connection.id, connection.generation, connection.live, database, refreshKeys])
  useEffect(() => {
    if (!refreshToken || !connection.live || !database) return
    void refreshKeys()
  }, [refreshToken, connection.live, database, refreshKeys])
  const lastHealth = useRef(connection.health)
  useEffect(() => {
    const previous = lastHealth.current
    lastHealth.current = connection.health
    if (previous !== 'ready' && connection.health === 'ready' && connection.live && database) void refreshKeys()
  }, [connection.health, connection.live, database, refreshKeys])

  useEffect(() => {
    if (!patternReady.current) { patternReady.current = true; return }
    // 新搜索从干净的展开状态开始，命中路径下的目录直接展开。
    setFolderToggles(new Map())
    setCheckedKeys(new Set())
    setBatchError('')
    if (!connection.live || !database) return
    if (patternTimer.current) clearTimeout(patternTimer.current)
    patternTimer.current = setTimeout(() => { void fresh() }, 300)
    return () => { if (patternTimer.current) clearTimeout(patternTimer.current) }
  }, [pattern])
  useEffect(() => { setCheckedKeys(new Set()); setBatchError('') }, [typeFilter])
  // 旧版筛选值（如已移除的 bitmap/hyperloglog/geo）不再保留，避免筛出空列表。
  useEffect(() => {
    if (typeFilter && !TYPE_FILTER_OPTIONS.some(option => option.value === typeFilter)) setTypeFilter('')
  }, [typeFilter])

  const read = async (name: string, nextCursor = '0', nextOffset = 0, mode: { bits?: boolean } = {}) => {
    // 键名为空（树里没有名字的行）不发起读取，避免空 Key 请求与详情区停在加载态。
    if (!name) return
    if (!bridge.redis || !connection.live) { setDetailError('请先连接 Redis。'); return }
    readScope.current.invalidate(redisResourceIdentity(connection, database))
    const ticket = readScope.current.latest('key')
    pageRef.current = { cursor: nextCursor, offset: nextOffset, bits: !!mode.bits }
    setReading(true)
    setDetailError('')
    try {
      const result = await redisKey({ key: name, operation: 'read', cursor: nextCursor, offset: nextOffset, ...(mode.bits ? { bits: true } : {}) }, ticket.signal)
      if (!readScope.current.isCurrent(ticket) || shownKey.current !== name) return
      const loaded = stringFromDetail(result)
      setDraft(current => {
        if (shownKey.current !== name) return current
        // 切换 Key 时保留旧内容直到新详情返回，避免整块闪成“正在读取”。
        const base = current?.name === name ? current : blankDraft(name)
        const keyName = String(result.keyType || '')
        const view = keyName === 'bitmap' ? 'bit' : base.view === 'bit' && keyName === 'string' ? 'text' : base.view
        return {
          ...base, detail: result, detailAt: Date.now(), dirty: false, view,
          value: view === 'json' ? formatValue(loaded.text, 'json') : loaded.text,
          pageCursor: typeof result.cursor === 'string' ? result.cursor : '0',
          offset: Number(result.offset) || nextOffset,
        }
      })
    } catch (caught) {
      if (readScope.current.isCurrent(ticket)) {
        setDetailError(caught instanceof Error ? caught.message : '读取 Key 失败。')
        // 切换失败时清掉上一个 Key 的残留内容，避免张冠李戴。
        setDraft(current => current && current.name !== name ? blankDraft(name) : current)
      }
    } finally {readScope.current.finish(ticket);if(readScope.current.isCurrent(ticket))setReading(false)}
  }
  useTabUsage([paged.items, draft, newName, newValue, newField, newScore], paged.loading || reading || writing, !!draft?.dirty || creating)
  useNavigationGuard(connection.id, !!draft?.dirty, () => confirm({title:'放弃 Key 修改',body:'Key 有未保存更改，确定离开？',confirmLabel:'放弃修改'}),connection.id)
  const keyOwner=redisResourceIdentity(connection, database)
  const currentKeyOwner=useRef(keyOwner);currentKeyOwner.current=keyOwner
  const openKey = async (name: string) => {
    if(!name||writingRef.current)return
    const previous=shownKey.current
    if(draft?.dirty&&!await confirm({title:'切换 Key',body:'Key 有未保存更改，确定切换？',confirmLabel:'放弃并切换'}))return
    if(writingRef.current||shownKey.current!==previous||currentKeyOwner.current!==keyOwner)return
    setDrawerOpen(false)
    shownKey.current = name
    setSelected(name)
    void read(name)
  }
  const edit = async (name: string, operation: string, extra: Record<string, unknown> = {}, options: { quiet?: boolean } = {}) => {
    if (writingRef.current || !name) return { ok: false as const, error: '当前有操作正在执行，请稍后再试。' }
    const owner = keyOwner
    writingRef.current = true
    setWriting(true)
    if (!options.quiet) setDetailError('')
    try {
      if (operation === 'rename') {
        // 输入框里是展示串：\xNN 还原成字节，其余按 UTF-8 编码；\x00 等字节不应被 trim 掉。
        const next = parseBytes(String(extra.value ?? ''))
        if (!next || next === name) return { ok: true as const }
        await redisKey({ key: name, operation: 'rename', value: next })
        if (currentKeyOwner.current !== owner || shownKey.current !== name) return { ok: true as const }
        shownKey.current = next
        setRemoved(previous => new Set(previous).add(name))
        setCreated(previous => [...previous.filter(key => key !== name && key !== next), next])
        setKeyTypes(previous => {
          const type = previous[name]
          if (type === undefined) return previous
          const nextTypes = { ...previous }
          delete nextTypes[name]
          nextTypes[next] = type
          return nextTypes
        })
        onKeyChange?.({ operation: 'rename', name, next })
        setSelected(next)
        await read(next)
        return { ok: true as const }
      }
      const written = await redisKey({ key: name, operation, ...extra })
      if (currentKeyOwner.current !== owner || shownKey.current !== name) return { ok: true as const }
      if (operation === 'delete') {
        setRemoved(previous => new Set(previous).add(name))
        setCreated(previous => previous.filter(key => key !== name))
        setKeyTypes(previous => {
          if (!(name in previous)) return previous
          const nextTypes = { ...previous }
          delete nextTypes[name]
          return nextTypes
        })
        onKeyChange?.({ operation: 'remove', name })
        if (shownKey.current === name) { shownKey.current = ''; setSelected(undefined); setDraft(undefined) }
        return { ok: true as const, result: written }
      }
      if (operation !== 'bfexists') {
        const page = pageRef.current
        await read(name, page.cursor, page.offset, { bits: page.bits })
      }
      return { ok: true as const, result: written }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : '编辑失败，执行结果可能未知，请核验。'
      if (!options.quiet && currentKeyOwner.current === owner && shownKey.current === name) setDetailError(message)
      return { ok: false as const, error: message }
    } finally { writingRef.current = false; setWriting(false) }
  }
  const createKey = async () => {
    if (writingRef.current) return
    const owner = keyOwner
    // 先按文本 trim，再解析 \xNN：这样首尾空白约束保留，同时不破坏字节转义。
    const name = parseBytes(newName.trim())
    if (!name) { setCreateError('请填写 Key。'); return }
    const fieldName = parseBytes(newField.trim())
    if (newType === 'hash' && !fieldName) { setCreateError('请填写字段。'); return }
    if (newType !== 'string' && !newValue) { setCreateError('请填写初始值。'); return }
    writingRef.current = true
    setWriting(true)
    setCreateError('')
    setDetailError('')
    try {
      const operation = { string: 'set', hash: 'hset', list: 'lpush', set: 'sadd', zset: 'zadd' }[newType]
      await redisKey({ key: name, operation, createOnly: true, value: parseBytes(newValue), field: fieldName, score: Number(newScore) })
      if (currentKeyOwner.current !== owner) return
      setRemoved(previous => { const next = new Set(previous); next.delete(name); return next })
      setCreated(previous => previous.includes(name) ? previous : [...previous, name])
      setKeyTypes(previous => ({ ...previous, [name]: newType }))
      onKeyChange?.({ operation: 'add', name })
      shownKey.current = name
      setSelected(name)
      setCreating(false)
      await read(name)
    } catch (caught) {
      if (currentKeyOwner.current === owner) setCreateError(caught instanceof Error ? caught.message : '新建 Key 失败，执行结果可能未知，请核验。')
    }
    finally { writingRef.current = false; setWriting(false) }
  }
  const copyText = async (text: string) => {
    try { if(!await writeClipboard(text))throw new Error('复制失败') }
    catch { setDetailError('复制失败，请选中文字复制') }
  }
  const toggleKeys = useCallback((keys: readonly string[], next: boolean) => {
    setCheckedKeys(previous => {
      const updated = new Set(previous)
      for (const key of keys) { if (next) updated.add(key); else updated.delete(key) }
      return updated
    })
  }, [])
  // 批量操作按顺序调用单 Key 通道：失败不阻断后续；停止只阻止调度下一项，不中断在途写请求。
  const runBatch = async (operation: 'delete' | 'expire' | 'persist', seconds?: number, explicitTargets?: readonly string[]) => {
    const targets = [...(explicitTargets ?? checkedKeys)]
    if (!targets.length || batchRef.current || writingRef.current) return
    if (targets.length > BATCH_KEY_LIMIT) { setBatchError(`一次最多批量操作 ${BATCH_KEY_LIMIT} 个 Key，请减少选择。`); return }
    const owner = keyOwner
    batchRef.current = true
    batchStopRef.current = false
    setBatchRunning(true)
    setBatchStopping(false)
    setBatchProgress({ done: 0, total: targets.length, failed: 0 })
    setBatchError('')
    const succeeded: string[] = []
    const failed: string[] = []
    const failedMessages: string[] = []
    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (currentKeyOwner.current !== owner) break
        if (batchStopRef.current) break
        const key = targets[index]
        try {
          await redisKey({ key, operation, ...(seconds !== undefined ? { seconds } : {}) })
          succeeded.push(key)
        } catch (caught) {
          failed.push(key)
          failedMessages.push(`${displayBytes(key)}：${caught instanceof Error ? caught.message : '执行失败'}`)
        }
        if (currentKeyOwner.current === owner) setBatchProgress({ done: index + 1, total: targets.length, failed: failed.length })
      }
    } finally {
      if (currentKeyOwner.current === owner) {
        const succeededSet = new Set(succeeded)
        const remaining = targets.filter(key => !succeededSet.has(key) && !failed.includes(key))
        if (succeeded.length && operation === 'delete') {
          setRemoved(previous => { const updated = new Set(previous); for (const key of succeeded) updated.add(key); return updated })
          setCreated(previous => previous.filter(key => !succeeded.includes(key)))
          setKeyTypes(previous => {
            const updated = { ...previous }
            let changed = false
            for (const key of succeeded) if (key in updated) { delete updated[key]; changed = true }
            return changed ? updated : previous
          })
          for (const key of succeeded) onKeyChange?.({ operation: 'remove', name: key })
          if (shownKey.current && succeeded.includes(shownKey.current)) { shownKey.current = ''; setSelected(undefined); setDraft(undefined) }
        }
        if (succeeded.length && operation !== 'delete' && shownKey.current && succeeded.includes(shownKey.current) && !draft?.dirty) void read(shownKey.current, '0', 0)
        // 失败项和未执行项都保留勾选，方便重试；成功项移除。
        setCheckedKeys(new Set([...failed, ...remaining]))
        setBatchError(
          failed.length
            ? `${succeeded.length} 个成功，${failed.length} 个失败${remaining.length ? `，${remaining.length} 个未执行` : ''}：${failedMessages.slice(0, 3).join('；')}${failedMessages.length > 3 ? '…' : ''}`
            : remaining.length ? `已停止，${succeeded.length} 个成功，${remaining.length} 个未执行。` : '',
        )
      }
      batchRef.current = false
      setBatchRunning(false)
      setBatchStopping(false)
      setBatchProgress(undefined)
    }
  }
  const batchDelete = async () => {
    const targets = [...checkedKeys]
    if (!targets.length || batchRef.current || writingRef.current) return
    if (targets.length > BATCH_KEY_LIMIT) { setBatchError(`一次最多批量操作 ${BATCH_KEY_LIMIT} 个 Key，请减少选择。`); return }
    if (!await confirm({ title: '批量删除 Key', body: `删除选中的 ${targets.length} 个 Key？此操作不可撤销。`, confirmLabel: '删除所选', danger: true })) return
    if (batchRef.current || writingRef.current || currentKeyOwner.current !== keyOwner) return
    await runBatch('delete', undefined, targets)
  }
  const applyBatchTtl = () => {
    const value = Number(batchTtlSeconds)
    if (!Number.isInteger(value) || value < 1) { setBatchError('TTL 秒数无效。'); return }
    setBatchTtlOpen(false)
    void runBatch('expire', value)
  }
  const names = useMemo(() => [...new Set([...paged.items, ...created].filter(name => !removed.has(name) && redisKeyMatches(displayBytes(name), pattern)))], [paged.items, created, removed, pattern])
  const visibleNames = useMemo(() => !typeFilter ? names : names.filter(name => redisKeyTypeMatches(keyTypes[name], typeFilter)), [names, typeFilter, keyTypes])
  const loadedStats = useMemo(() => redisLoadedStats(names, keyTypes), [names, keyTypes])
  const tree = useMemo(() => buildKeyTree(visibleNames), [visibleNames])
  // 刷新扫描或删除后，清掉已不存在的 Key，避免批量操作选中幽灵项。
  useEffect(() => {
    setCheckedKeys(previous => {
      if (!previous.size) return previous
      const alive = new Set(names)
      const next = new Set([...previous].filter(name => alive.has(name)))
      return next.size === previous.size ? previous : next
    })
  }, [names])
  const autoExpanded = useMemo(() => defaultExpandedFolders(tree.folders), [tree])
  const isExpanded = useCallback((path: string) => folderToggles.get(path) ?? autoExpanded.has(path), [folderToggles, autoExpanded])
  const toggleFolder = useCallback((path: string, next: boolean) => {
    setFolderToggles(previous => { const updated = new Map(previous); updated.set(path, next); return updated })
  }, [])
  // 选中 Key（新建/重命名/定位）时展开它的目录链，即使之前被手动折叠过。
  useEffect(() => {
    if (!selected) return
    const paths = keyFolderPaths(tree.folders, selected)
    if (!paths.length) return
    setFolderToggles(previous => {
      if (!paths.some(path => previous.get(path) === false)) return previous
      const updated = new Map(previous)
      for (const path of paths) if (updated.get(path) === false) updated.delete(path)
      return updated
    })
  }, [selected, tree])
  // 库级总量来自连接时的 INFO keyspace；已加载数来自当前 SCAN 结果。
  const dbTotal = database ? connection.databaseKeyCounts?.[database] : undefined
  // 连接时统计可能落后于本地新增的 Key，展示值不小于已加载数，避免出现 101/100。
  const dbTotalShown = dbTotal === undefined ? undefined : Math.max(dbTotal, names.length)
  const shownCount = typeFilter ? `${visibleNames.length}/${names.length}` : String(names.length)
  const dbTitle = database
    ? `db${database}${started ? ` · ${shownCount}${dbTotalShown === undefined ? '' : `/${dbTotalShown}`}${paged.nextCursor ? ' · 未扫完' : ''}` : dbTotalShown === undefined ? '' : ` · 共 ${dbTotalShown} 个 Key`}`
    : '数据库'
  const keyType = String(draft?.detail?.keyType || '')
  const kind = draft?.detail ? viewKind(keyType, draft.view) : undefined
  // 列定义同时用于表头与新增行表单，只按类型算一次。
  const keyColumns = kind === 'table' ? tableColumns(keyType) : []
  const rows = useMemo(() => draft?.detail ? detailRows(draft.detail) : [], [draft?.detail])
  const card = useMemo(() => draft?.detail ? detailCard(draft.detail) : undefined, [draft?.detail])
  const loaded = draft?.detail ? stringFromDetail(draft.detail) : { text: '', truncated: false }
  const reported = draft?.detail?.value && typeof draft.detail.value === 'object' && draft.detail.value !== null && 'result' in draft.detail.value && typeof (draft.detail.value as { result?: { length?: number } }).result?.length === 'number'
    ? (draft.detail.value as { result: { length: number } }).result.length : undefined
  const size = draft?.dirty ? bytes(draft.value) : (loaded.binary?.length ?? reported ?? bytes(draft?.value || ''))
  const encoding: StringEncoding = draft?.view === 'json' || draft?.view === 'hex' || draft?.view === 'binary' ? draft.view : 'text'
  const live = connection.live === true
  const operable = !!draft?.detail && keyType !== 'none' && live && !writing
  const scanDone = started && !paged.nextCursor
  const ttl = typeof draft?.detail?.ttl === 'number' ? draft.detail.ttl : undefined
  const encoded = draft?.detail?.value as { result?: { type?: string }; truncated?: boolean } | undefined
  // 切换 Key 时 header 立即显示新 Key（类型优先取扫描结果），正文保留旧内容置灰直到新详情返回。
  const headerKey = selected ?? draft?.name ?? ''
  const currentDetail = !!draft && draft.name === selected
  const switching = !!selected && draft?.name !== selected
  const headerType = currentDetail ? keyType : (keyTypes[headerKey] ?? '')
  const saveString = () => {
    if (!draft) return
    const reason = rejectStringSave(encoding, draft.value)
    if (reason) { setDetailError(reason); return }
    void edit(draft.name, keyType === 'json' ? 'jsonset' : 'set', { value: encodeTextBytes(draft.value) })
  }
  const saveCreate = (items: Record<string, string>[]) => {
    if (!draft || items.some(item => !rowSubmittable(keyType, item))) return
    const values = items[0]
    if (keyType === 'hash') {
      const ttl = hashFieldTtlChange(values.ttl, '-1')
      if (ttl.kind === 'invalid') { setDetailError(ttl.message); return }
      void edit(draft.name, 'hset', { field: values.field, value: values.value ?? '', ...(ttl.kind === 'seconds' ? { seconds: ttl.seconds } : {}) })
    } else if (keyType === 'list') void edit(draft.name, 'lpush', { value: values.value })
    else if (keyType === 'set') void edit(draft.name, 'sadd', { value: values.member })
    else if (keyType === 'zset') void edit(draft.name, 'zadd', { value: values.member, score: Number(values.score) })
    else if (keyType === 'geo') void edit(draft.name, 'geoadd', { value: values.member, lon: values.lon, lat: values.lat })
    else if (keyType === 'timeseries') void edit(draft.name, 'tsadd', { value: values.value, timestamp: values.time })
  }
  const saveEdit = (row: KeyRow, values: Record<string, string>) => {
    if (!draft || !rowSubmittable(keyType, values)) return
    if (keyType === 'hash') {
      const ttl = hashFieldTtlChange(values.ttl, row.cells.ttl)
      if (ttl.kind === 'invalid') { setDetailError(ttl.message); return }
      void edit(draft.name, 'hset', {
        field: values.field, value: values.value ?? '',
        ...(row.cells.field !== values.field ? { previous: row.cells.field } : {}),
        ...(ttl.kind === 'seconds' ? { seconds: ttl.seconds } : {}),
        ...(ttl.kind === 'persist' ? { persistTtl: true } : {}),
      })
    } else if (keyType === 'list') void edit(draft.name, 'lset', { index: Number(row.cells.index), value: values.value })
    else if (keyType === 'set') void edit(draft.name, 'sadd', { value: values.member, ...(row.cells.member !== values.member ? { previous: row.cells.member } : {}) })
    else if (keyType === 'zset') void edit(draft.name, 'zadd', { value: values.member, score: Number(values.score), ...(row.cells.member !== values.member ? { previous: row.cells.member } : {}) })
    else if (keyType === 'geo') void edit(draft.name, 'geoadd', { value: values.member, lon: values.lon, lat: values.lat, ...(row.cells.member !== values.member ? { previous: row.cells.member } : {}) })
  }
  const deleteRow = (row: KeyRow) => {
    if (!draft) return
    if (keyType === 'hash') void edit(draft.name, 'hdel', { field: row.cells.field })
    else if (keyType === 'list') void edit(draft.name, 'lrem', { value: row.cells.value })
    else if (keyType === 'set') void edit(draft.name, 'srem', { value: row.cells.member })
    else if (keyType === 'zset' || keyType === 'geo') void edit(draft.name, 'zrem', { value: row.cells.member })
    else if (keyType === 'stream') void edit(draft.name, 'xdel', { id: row.cells.id || row.id })
  }
  const loadPage = () => {
    if (!draft?.detail) return
    const page = nextPage(keyType, String(draft.detail.cursor || draft.pageCursor || '0'), Number(draft.detail.offset ?? draft.offset) || 0)
    void read(draft.name, page.cursor, page.offset, { bits: keyType === 'bitmap' || draft.view === 'bit' })
  }
  return <>
    {!connection.live && <p className="db-context-line" aria-label="Key 总览状态">总览状态：连接未就绪</p>}
    <SearchTreeSplit available={!!connection.live} open={drawerOpen} onOpenChange={setDrawerOpen} openLabel="打开 Key 列表" toggle={<><KeyRound size={13} />Key</>}
      tree={<SearchTree label="搜索 Key" searchPlaceholder="搜索 Key" resetSearchValue="" refreshLabel="重新扫描" title={dbTitle}
        width={treeWidth} onResize={startTreeResize} search={pattern} onSearch={setPattern} onSubmitSearch={() => void fresh()} onRefresh={() => void refreshKeys()}
        busy={paged.loading} disabled={!connection.live || !database} error={paged.error}
        onClose={()=>setDrawerOpen(false)} closeLabel="关闭 Key 列表" createAction={{id:'create',label:'新建 Key',disabled:!connection.live||!database||writing,onClick:()=>{setCreateError('');setNewName('');setNewType('string');setNewField('');setNewScore('0');setNewValue('');setCreating(true)}}}
        filter={<div className="db-redis-filter-row">
          <label className="db-redis-type-filter"><span className="db-muted">类型</span>
            <select aria-label="按类型筛选 Key" value={typeFilter} onChange={event => setTypeFilter(event.target.value)} disabled={!connection.live || !database}>
              <option value="">全部</option>
              {TYPE_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <button ref={statsButtonRef} type="button" className="db-text-button db-redis-stats-toggle" aria-expanded={statsOpen} aria-controls="redis-loaded-stats" disabled={!started} onClick={() => setStatsOpen(open => !open)}>统计</button>
          {statsOpen && <div ref={statsPanelRef} id="redis-loaded-stats" className="db-redis-stats-panel" role="region" aria-label="已加载 Key 统计">
            <div className="db-redis-stats-head">
              <strong title={`已加载 ${loadedStats.total} 个 Key`}>已加载 {loadedStats.total} 个 Key</strong>
            </div>
            {(pattern.trim() || paged.nextCursor) && <p className="db-redis-stats-note">{pattern.trim() ? (paged.nextCursor ? '含搜索过滤 · 尚未扫完' : '含搜索过滤') : '尚未扫完'}</p>}
            {loadedStats.total > 0 ? <>
              <div className="db-redis-stats-section"><span className="db-redis-stats-label">类型</span>
                <div className="db-redis-stat-grid">
                  {loadedStats.byType.map(item => <div className="db-redis-stat-row" key={item.label} title={`${item.label} · ${item.count}`}><span>{item.label}</span><span className="db-redis-stat-count">{item.count}</span></div>)}
                </div>
              </div>
              <div className="db-redis-stats-section"><span className="db-redis-stats-label">前缀 Top {loadedStats.prefixes.length}</span>
                <div className="db-redis-stat-prefixes">
                  {loadedStats.prefixes.map(item => <div className="db-redis-stat-prefix" key={item.prefix} title={`${item.prefix} · ${item.count}`}><span>{item.prefix}</span><span className="db-redis-stat-count">{item.count}</span></div>)}
                </div>
              </div>
            </> : <p className="db-redis-stats-empty">尚无已加载的 Key。</p>}
          </div>}
        </div>}
        empty={<p className="db-muted">{!database ? '在左侧选择数据库。' : (paged.loading || !started ? '正在扫描 Key…' : typeFilter && names.length > 0 ? '当前类型筛选下没有 Key。' : paged.nextCursor ? '本轮尚未找到匹配的 Key，扫描未完成，请继续加载。' : '没有匹配的 Key。')}</p>}
        footer={<>
          {checkedKeys.size > 0 && <div className="db-redis-batch-bar" role="group" aria-label="批量操作">
            <div className="db-redis-batch-head">
              <span className="db-redis-batch-count">已选 <strong>{checkedKeys.size}</strong> 个</span>
              {batchRunning
                ? <button className="db-redis-btn" type="button" disabled={batchStopping} onClick={() => { batchStopRef.current = true; setBatchStopping(true) }}>{batchStopping ? '停止中…' : '停止后续'}</button>
                : <button className="db-text-button db-redis-batch-clear" type="button" onClick={() => { setCheckedKeys(new Set()); setBatchError('') }}>清空</button>}
            </div>
            {batchRunning ? <div className="db-redis-batch-run">
              <span className="db-redis-batch-progress" role="status">处理中 {batchProgress ? `${Math.min(batchProgress.done + 1, batchProgress.total)}/${batchProgress.total}` : '…'}{batchProgress?.failed ? ` · 失败 ${batchProgress.failed}` : ''}</span>
              {batchProgress && <div className="db-redis-batch-track" aria-hidden="true"><span style={{ width: `${Math.round((batchProgress.done / Math.max(batchProgress.total, 1)) * 100)}%` }} /></div>}
            </div> : <div className="db-redis-batch-actions">
              <button className="db-redis-btn" type="button" disabled={!connection.live || writing} onClick={() => { setBatchError(''); setBatchTtlSeconds(''); setBatchTtlOpen(true) }}>设 TTL</button>
              <button className="db-redis-btn" type="button" disabled={writing} title="复制所选 Key 名称" onClick={() => { void copyText([...checkedKeys].map(name => displayBytes(name)).join('\n')) }}>复制</button>
              <button className="db-redis-btn db-danger" type="button" disabled={!connection.live || writing} onClick={() => { void batchDelete() }}>删除</button>
            </div>}
            {batchError && <p className="db-redis-batch-error" role="alert" title={batchError}>{batchError}</p>}
          </div>}
          <span className="db-muted db-tree-foot-note"
          title={database ? dbTitle : undefined}>
          {started && database ? `${typeFilter ? `${visibleNames.length}/${names.length} 个匹配 Key` : `${names.length}${dbTotalShown === undefined ? '' : `/${dbTotalShown}`} 个 Key`}${paged.nextCursor ? ' · 未扫完' : ''}` : ''}
        </span>
          <span className="db-tree-foot-actions">
            <button className="db-redis-btn" type="button" disabled={paged.loading || !connection.live || !database || scanDone} title="SCAN 可能返回空页或重复 Key。" onClick={() => void more(false)}>加载更多</button>
            <button className="db-redis-btn" type="button" disabled={paged.loading || !connection.live || !database || scanDone} title="连续 SCAN 直到本轮结束或达到上限。" onClick={() => void more(true)}>加载全部</button>
          </span></>}>
        {visibleNames.length ? <>
          {tree.folders.map(folder => <RedisKeyBranch key={folder.path} folder={folder} depth={0} active={selected} onOpen={openKey} keyTypes={keyTypes} isExpanded={isExpanded} onToggle={toggleFolder} checkedKeys={checkedKeys} onToggleKeys={toggleKeys} />)}
          {tree.leaves.map(name => {
            const checked = checkedKeys.has(name)
            return <SearchTreeNode key={name} text={displayBytes(name)} title={displayBytes(name)} selected={selected === name} icon={redisKeyIcon(keyTypes, name)}
              pick={<TreePick checked={checked} label={`选择 Key ${displayBytes(name)}`} onToggle={() => toggleKeys([name], !checked)} />} onSelect={() => openKey(name)} />
          })}
        </> : null}
      </SearchTree>}
      detail={<div className="db-redis-key-detail">
        {detailError && <ResourceError message={detailError}/>}
        {paged.error && <ResourceError message={paged.error}/>}
        {(draft || selected) && <RedisKeyToolbar key={headerKey} scopeIdentity={keyOwner} name={headerKey} keyType={headerType} ttl={currentDetail ? ttl : undefined} ttlAt={currentDetail ? draft?.detailAt : undefined} meta={currentDetail ? redisKeyMetaItems(draft?.detail) : []} pending={switching} operable={currentDetail && operable} canRefresh={live && !writing}
          onRename={async next => (await edit(headerKey, 'rename', { value: next })).ok}
          onExpire={async seconds => { const result = await edit(headerKey, 'expire', { seconds }, { quiet: true }); return { ok: result.ok, error: 'error' in result ? result.error : undefined } }}
          onPersist={async () => { const result = await edit(headerKey, 'persist', {}, { quiet: true }); return { ok: result.ok, error: 'error' in result ? result.error : undefined } }}
          onDelete={() => { void edit(headerKey, 'delete') }}
          onRefresh={() => { void read(headerKey, '0', 0, { bits: draft?.view === 'bit' }) }}
          onCopy={() => { void copyText(displayBytes(headerKey)) }} />}
        {(draft || selected) && <div className={`db-redis-key-body${switching && draft ? ' is-stale' : ''}`} aria-busy={switching || undefined}>
          {(!draft || !draft.detail) && !detailError && <EmptyState loading>正在读取 Key…</EmptyState>}
          {draft && <>
          {keyType === 'none' && <EmptyState>该 Key 不存在。</EmptyState>}
          {kind === 'string' && <RedisKeyString encoding={encoding} value={draft.value} dirty={draft.dirty} binary={loaded.binary} truncated={loaded.truncated} size={size} busy={writing} readOnly={!!loaded.binary || loaded.truncated}
            onEncoding={next => setDraft(current => current ? { ...current, view: next, value: next === 'json' ? formatValue(current.value, 'json') : current.value } : current)}
            onBit={() => { setDraft(current => current ? { ...current, view: 'bit' } : current); void read(draft.name, '0', 0, { bits: true }) }}
            onChange={value => setDraft(current => current ? { ...current, value, dirty: true } : current)}
            onSave={saveString} onCopy={text => { void copyText(text) }} />}
          {kind === 'table' && <RedisKeyTable name={draft.name} kind={keyType} columns={keyColumns} rows={rows} more={draft.detail?.more === true} revision={draft.detail} writing={writing}
            scoreSort={keyType === 'zset'} timeFilter={keyType === 'timeseries'} allowEdit={keyType !== 'timeseries'} allowDelete={keyType !== 'timeseries'}
            createFields={keyColumns} onCreate={saveCreate} onEdit={saveEdit} onDelete={deleteRow} onCopy={text => { void copyText(text) }} />}
          {kind === 'stream' && <RedisKeyStream name={draft.name} rows={rows} more={draft.detail?.more === true} revision={draft.detail} writing={writing}
            onCreate={items => { if (items.some(item => !rowSubmittable('stream', item))) return; void edit(draft.name, 'xadd', { entries: items.flatMap(item => [item.field ?? '', item.value ?? '']) }) }}
            onDelete={deleteRow} onCopy={text => { void copyText(text) }} />}
          {kind === 'bitmap' && <RedisKeyBitmap name={draft.name} rows={rows} more={draft.detail?.more === true} revision={draft.detail} writing={writing}
            onCreate={values => { if (!rowSubmittable('bitmap', values)) return; void edit(draft.name, 'setbit', { offset: Number(values.offset), value: values.bit }) }}
            onToggle={row => { void edit(draft.name, 'setbit', { offset: Number(row.cells.offset), value: row.cells.bit === '1' ? '0' : '1' }) }}
            onText={() => { setDraft(current => current ? { ...current, view: 'text' } : current); void read(draft.name, '0', 0) }}
            onCopy={text => { void copyText(text) }} />}
          {kind === 'card' && (keyType === 'hyperloglog' || keyType === 'bloom') && <RedisKeyCard kind={keyType} owner={`${keyOwner}\0${draft.name}`} card={card} writing={writing}
            onAdd={value => { if (!value) return; void edit(draft.name, keyType === 'hyperloglog' ? 'pfadd' : 'bfadd', { value: parseBytes(value) }) }}
            onExists={async value => {
              const done = await edit(draft.name, 'bfexists', { value: parseBytes(value) })
              if (!done.ok) return undefined
              return flagText('result' in done ? done.result : undefined) === '1' ? '存在' : '不存在'
            }}
            onText={keyType === 'hyperloglog' ? () => { setDraft(current => current ? { ...current, view: 'text' } : current); void read(draft.name, '0', 0) } : undefined} />}
          {kind === 'raw' && <div className="db-redis-value"><div className="db-redis-reply-body"><Value data={encoded?.result as RedisValue | undefined} />{encoded?.truncated && <p className="db-muted">值已截断。</p>}</div><p className="db-muted">此类型没有专用编辑区，可在命令台操作。</p></div>}
          {draft.detail?.more === true && (kind === 'table' || kind === 'stream' || kind === 'bitmap') && <div className="db-redis-value-more"><button className="db-redis-btn" type="button" disabled={writing} onClick={loadPage}>加载更多</button></div>}
          </>}
        </div>}
        {!selected && !draft && <EmptyState loading={!!connection.live&&!!database&&!started}>{!connection.live?'连接后可浏览 Key。':!database?'在左侧选择数据库后显示 Key。':started?'选择 Key 查看类型、TTL 和内容。':'正在扫描 Key…'}</EmptyState>}
      </div>} />
    {batchTtlOpen && <DialogFrame title="批量设置 TTL" close={() => { if (!batchRunning) setBatchTtlOpen(false) }} busy={batchRunning} footer={<>
        <button type="button" className="db-btn" disabled={batchRunning} onClick={() => setBatchTtlOpen(false)}>取消</button>
        <button type="button" className="db-btn" disabled={batchRunning} onClick={() => { setBatchTtlOpen(false); void runBatch('persist') }}>设为永久</button>
        <button type="button" className="db-primary" disabled={batchRunning} onClick={applyBatchTtl}>{batchRunning ? '正在应用…' : '应用'}</button>
      </>}>
      {batchError && <ResourceError message={batchError}/>}
      <p className="db-muted">将对已选的 {checkedKeys.size} 个 Key 设置过期时间；输入秒数后点击应用，或设为永久。</p>
      <FormField label="TTL 秒数"><input autoFocus type="number" min={1} value={batchTtlSeconds} placeholder="秒" onChange={event => setBatchTtlSeconds(event.target.value)} /></FormField>
    </DialogFrame>}
    {creating && <DialogFrame title="新建 Key" close={()=>setCreating(false)} busy={writing} footer={      <>
        <button type="button" className="db-btn" disabled={writing} onClick={() => setCreating(false)}>取消</button>
        <button type="button" className="db-primary" disabled={writing || !connection.live} onClick={() => void createKey()}>{writing ? '正在创建…' : '创建'}</button>
      </>}>
      {createError && <ResourceError message={createError}/>}
      <FormField label="Key"><input value={newName} onChange={event => setNewName(event.target.value)} /></FormField>
      <FormField label="类型"><select value={newType} onChange={event => setNewType(event.target.value as KeyKind)}><option value="string">String</option><option value="hash">Hash</option><option value="list">List</option><option value="set">Set</option><option value="zset">ZSet</option></select></FormField>
      {newType === 'hash' && <FormField label="字段"><input value={newField} onChange={event => setNewField(event.target.value)} /></FormField>}
      {newType === 'zset' && <FormField label="分数"><input value={newScore} onChange={event => setNewScore(event.target.value)} /></FormField>}
      <FormField label="初始值"><textarea className="db-redis-create-value" value={newValue} onChange={event => setNewValue(event.target.value)} onKeyDown={event => { assistNativeInputKeyDown(event, newValue, setNewValue) }} /></FormField>

    </DialogFrame>}
    {confirmation}
  </>
}

const MemoRedisOverview = memo(RedisOverviewContents, sameDisplayProps)
export function RedisOverview(props: Parameters<typeof RedisOverviewContents>[0]) {
  return <MemoRedisOverview {...useLiveCallbacks(props)} />
}
