import React, { useEffect, useRef, useState } from 'react'
import { SolidDatabase, SolidQueryGroup, SolidTable } from '../workspace/tree/solid-icons.tsx'
import { TreeBranch } from '../workspace/tree/tree-branch.tsx'
import type { ExplorerNode, ExplorerPage } from '../../shared/explorer.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { visibleCatalogChildren } from '../../shared/workbench.ts'
import type { CatalogObjectSelection } from '../workspace/workspace-action.ts'
import { useKafkaCatalogStats } from './catalog-stats.ts'

type KafkaRoot = { id: 'topics' | 'groups'; label: string; kind: 'topic' | 'group' }
const ROOTS: readonly KafkaRoot[] = [
  { id: 'topics', label: 'Topic', kind: 'topic' },
  { id: 'groups', label: '消费组', kind: 'group' },
]
const PAGE_HINT = { topics: '没有可见的 Topic。', groups: '没有可见的消费组。' }

type LoadedPage = { nodes: ExplorerNode[]; cursor?: string }

/**
 * 连接树里的 Kafka 目录：Topic / 消费组两个分类可展开，按需拉取对象列表。
 * 单击对象只上报选中（右侧对象列表定位），双击才上报打开；不在这里复制详情逻辑。
 */
export function KafkaCatalogTree({ bridge, connection, onSelect, onSelectObject, onOpenObject, selectedId, selection, refreshToken = 0 }: {
  bridge: WorkspaceBridge
  connection: Connection
  onSelect?(id: string): void
  onSelectObject?(root: string, selection: CatalogObjectSelection): void
  onOpenObject?(root: string, selection: CatalogObjectSelection): void
  selectedId?: string
  /** 外层传入的选中对象：带 sequence（每次选择递增），用于触发展开与滚动定位 */
  selection?: CatalogObjectSelection & { root?: string; sequence?: number }
  refreshToken?: number
}): React.ReactElement {
  const [open, setOpen] = useState<string[]>([])
  const [pages, setPages] = useState<Record<string, LoadedPage>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  // 统计与右侧列表页共用一份（catalog-stats 里做会话缓存），展开后才开始扫
  const stats = useKafkaCatalogStats(bridge, connection, refreshToken, open.length > 0)
  const controllers = useRef(new Map<string, AbortController>())
  const openRef = useRef(open)
  openRef.current = open
  const rootElement = useRef<HTMLDivElement>(null)
  const explorer = bridge.explorer
  const catalogIdentity = `${connection.id}\0${connection.generation}`
  const previousIdentity = useRef(catalogIdentity)
  const pagesIdentity = useRef(catalogIdentity)

  const load = async (root: KafkaRoot, cursor?: string) => {
    if (!explorer) return
    controllers.current.get(root.id)?.abort()
    const controller = new AbortController()
    controllers.current.set(root.id, controller)
    setBusy(previous => ({ ...previous, [root.id]: true }))
    setErrors(previous => ({ ...previous, [root.id]: '' }))
    try {
      const page = await explorer(connection, 'list', {
        ...(root.id === 'groups' ? { parent: 'folder:groups' } : {}),
        ...(cursor ? { cursor } : {}),
      }, controller.signal) as ExplorerPage
      if (controller.signal.aborted) return
      setPages(previous => ({
        ...previous,
        [root.id]: { nodes: [...(cursor ? previous[root.id]?.nodes || [] : []), ...(page.nodes || [])], cursor: page.nextCursor },
      }))
    } catch (error) {
      if (!controller.signal.aborted) setErrors(previous => ({ ...previous, [root.id]: error instanceof Error ? error.message : '读取失败。' }))
    } finally {
      if (controllers.current.get(root.id) === controller) controllers.current.delete(root.id)
      if (!controller.signal.aborted) setBusy(previous => ({ ...previous, [root.id]: false }))
    }
  }

  const expand = (root: KafkaRoot) => {
    if (openRef.current.includes(root.id)) return
    setOpen(previous => [...previous, root.id])
    if (!pages[root.id] || pagesIdentity.current !== catalogIdentity) void load(root)
  }
  const toggle = (root: KafkaRoot) => {
    if (openRef.current.includes(root.id)) setOpen(previous => previous.filter(id => id !== root.id))
    else expand(root)
  }
  // 单击分类只切换数据集（右区出该分类的列表页），展开/收起交给双击与行首箭头：
  // 列表已经在右侧占满，树里再自动铺开会让人误以为要点树里的项。
  const choose = (root: KafkaRoot) => {
    onSelect?.(root.id)
  }

  useEffect(() => {
    const controllerMap = controllers.current
    return () => { for (const controller of controllerMap.values()) controller.abort() }
  }, [])

  // 连接重建后旧对象可能已失效；先失效缓存，再让同轮的选择 effect 按需重新展开。
  useEffect(() => {
    if (previousIdentity.current === catalogIdentity) return
    previousIdentity.current = catalogIdentity
    pagesIdentity.current = catalogIdentity
    openRef.current = []
    setOpen([])
    controllers.current.forEach(controller => controller.abort())
    controllers.current.clear()
    setPages({}); setErrors({}); setBusy({})
  }, [catalogIdentity])

  /**
   * 右侧列表选中对象后，左树要跟上：先展开对应分类，再把该行滚进可视区。
   * 否则树是折叠的，selection 有值也没有行可以高亮——用户会觉得「点了右边左边没反应」。
   */
  useEffect(() => {
    if (!selection?.ref) return
    const root = ROOTS.find(item => item.kind === selection.kind)
    if (root) expand(root)
  }, [selection?.ref])
  useEffect(() => {
    if (!selection?.ref) return
    // pages 在依赖里：分类刚展开时节点还没渲染，加载完成后再定位一次
    const frame = requestAnimationFrame(() => {
      const label = rootElement.current?.querySelector<HTMLElement>(`.db-tree-label[data-title="${CSS.escape(selection.title)}"][data-object-ref="${CSS.escape(selection.ref)}"]`)
      label?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [selection?.ref, pages])

  useEffect(() => {
    if (!refreshToken) return
    for (const id of openRef.current) {
      const root = ROOTS.find(item => item.id === id)
      if (root) void load(root)
    }
  }, [refreshToken])

  /** 第二行文案：只放数字，缺失时用「…」（读取中）或「-」（读不到），不写解释性长句。 */
  const objectMeta = (rootId: KafkaRoot['id'], node: ExplorerNode): string => {
    const pending = stats.busy ? '…' : '-'
    const empty = stats.ready ? '0' : pending
    // 数据不完整时积压加 +：这是已知下限，不是全部
    const lagText = (lag: string | null | undefined, partial: boolean | undefined, fallback: string) =>
      lag == null ? fallback : `${lag}${partial ? '+' : ''}`
    if (rootId === 'topics') {
      const partitions = Number(node.metadata?.partitionCount)
      const stat = stats.topics[node.title]
      return [
        `${Number.isFinite(partitions) ? partitions : '-'} 分区`,
        `${stat ? `${stat.groups}${stats.partial ? '+' : ''}` : empty} 组`,
        `积压 ${lagText(stat?.lag, stat?.partial, empty)}`,
      ].join(' · ')
    }
    const stat = stats.groups[node.title]
    const listed = Number(node.metadata?.members)
    const members = stat?.members ?? (Number.isFinite(listed) ? listed : null)
    return [
      `${members ?? pending} 消费方`,
      `${stat ? stat.topics : pending} topic`,
      `积压 ${lagText(stat?.lag, stat?.partial, pending)}`,
    ].join(' · ')
  }

  return <div ref={rootElement} style={{ display: 'contents' }}>
    {visibleCatalogChildren(ROOTS, connection.workbench?.visibleSchemas, { currentId: selectedId }).map(root => {
      const expanded = open.includes(root.id)
      const page = pages[root.id]
      const loading = !!busy[root.id]
      return <TreeBranch key={root.id} className="db-schema-node" expanded={expanded} selected={selectedId === root.id}
        twistLabel={expanded ? `折叠 ${root.label}` : `展开 ${root.label}`}
        onToggle={() => toggle(root)} onSelect={() => choose(root)}
        row={<>
          <span className="db-tree-mark"><SolidDatabase size={14} className={`db-tree-icon db-tree-icon-schema${selectedId === root.id ? ' is-current' : ''}`} /></span>
          <span className="db-tree-label" data-title={root.label}>{root.label}</span>
        </>}>
        {errors[root.id] && <p className="db-error" role="alert">{errors[root.id]}</p>}
        {loading && !page && <p className="db-muted db-tree-hint">正在读取…</p>}
        {(page?.nodes || []).map(node => <TreeBranch key={node.ref} expanded={false} selected={selection?.ref === node.ref} showTwist={false}
          twistLabel={node.title} onToggle={() => {}} onSelect={() => onSelectObject?.(root.id, { ref: node.ref, title: node.title, kind: root.kind })}
          onDoubleClick={event => {
            event.preventDefault()
            window.getSelection()?.removeAllRanges()
            onOpenObject?.(root.id, { ref: node.ref, title: node.title, kind: root.kind })
          }}
          row={<>
            <span className="db-tree-mark">{root.kind === 'group' ? <SolidQueryGroup size={13} className="db-tree-icon" /> : <SolidTable size={13} className="db-tree-icon" />}</span>
            {/* 名称与统计同列上下排：共用同一左边界，缩进随树层级走，不靠 padding 硬凑 */}
            <span className="db-kafka-row-text">
              <span className="db-tree-label" data-title={node.title} data-object-ref={node.ref}>{node.title}</span>
              <span className="db-kafka-row-meta" title={root.id === 'topics'
                ? '分区数 · 关联消费组数 · 这些组在本 Topic 上的积压合计（统计前 40 个消费组，数据不完整时带 +）'
                : '消费方数 · Topic 数 · 全部 Topic 的积压合计（数据不完整时带 +）'}>{objectMeta(root.id, node)}</span>
            </span>
          </>} />)}
        {page && !page.nodes.length && !loading && <p className="db-muted db-tree-hint">{PAGE_HINT[root.id]}</p>}
        {page?.cursor && <button type="button" className="db-text-button" disabled={loading} onClick={() => void load(root, page.cursor)}>{loading ? '正在读取…' : '加载更多'}</button>}
      </TreeBranch>
    })}
  </div>
}
