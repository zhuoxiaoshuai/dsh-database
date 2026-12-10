import React, { useEffect, useId, useMemo, useState } from 'react'
import { LoaderCircle, Minus, Plus, RefreshCw } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import { isAbortError } from '../shared/connection-errors.ts'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import {
  buildErModel, collectErData, ER_UNSUPPORTED_MESSAGE, supportsErDiagram,
  type ErEdge, type ErModel, type ErTableNode,
} from './er/er-model.ts'

const NODE_WIDTH = 180
const HEADER_HEIGHT = 30
const KEY_ROW_HEIGHT = 18
const NODE_PADDING_BOTTOM = 8
const KEY_DISPLAY_LIMIT = 6
const LAYER_GAP = 70
const NODE_GAP_Y = 20
const CANVAS_PADDING = 24

const TOOLBAR_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: 'var(--db-text)' }
const CHECKBOX_STYLE: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }
const VIEWPORT_STYLE: React.CSSProperties = { overflow: 'auto', minHeight: 240, height: 'min(62vh, 560px)', border: '1px solid var(--db-line)', borderRadius: 6, background: 'var(--db-panel)' }

interface PlacedNode {
  node: ErTableNode
  x: number
  y: number
  height: number
  layer: number
}

interface EdgePath {
  edge: ErEdge
  path: string
  labelX: number
  labelY: number
}

interface ErLayout {
  nodes: PlacedNode[]
  paths: EdgePath[]
  width: number
  height: number
}

interface LoadReady {
  status: 'ready'
  model: ErModel
  failed: string[]
}

type LoadState =
  | { status: 'loading'; done: number; total: number }
  | LoadReady
  | { status: 'error'; message: string }
  | { status: 'unsupported'; message: string }

/** 父表 = 子表 + 1 层；迭代仍变化说明有环，按约定整体回退到 0 层。 */
function computeLayers(tables: ErTableNode[], edges: ErEdge[]): Map<string, number> {
  const layers = new Map(tables.map(table => [table.name, 0]))
  for (let pass = 0; pass < tables.length; pass++) {
    let changed = false
    for (const edge of edges) {
      if (edge.fromTable === edge.toTable) continue
      const next = (layers.get(edge.fromTable) ?? 0) + 1
      if (next > (layers.get(edge.toTable) ?? 0)) {
        layers.set(edge.toTable, next)
        changed = true
      }
    }
    if (!changed) return layers
  }
  return new Map(tables.map(table => [table.name, 0]))
}

function nodeHeight(node: ErTableNode): number {
  const rows = Math.min(node.keyColumns.length, KEY_DISPLAY_LIMIT)
  const extra = node.keyColumns.length > KEY_DISPLAY_LIMIT ? 1 : 0
  const empty = node.keyColumns.length ? 0 : 1
  return HEADER_HEIGHT + (rows + extra + empty) * KEY_ROW_HEIGHT + NODE_PADDING_BOTTOM
}

/** 按显示宽度截断：CJK 字符按 2 个单位计，避免表名/列名溢出节点。 */
function clipText(value: string, budget: number): string {
  let units = 0
  let result = ''
  for (const char of value) {
    units += /[\u2e80-\u9fff\uf900-\ufaff]/.test(char) ? 2 : 1
    if (units > budget) return `${result}…`
    result += char
  }
  return result
}

function edgePath(source: PlacedNode, target: PlacedNode): { path: string; labelX: number; labelY: number } {
  const sourceY = source.y + source.height / 2
  const targetY = target.y + target.height / 2
  if (target.x === source.x) {
    // 同层（环回退 0）从右侧绕行，避免线穿过节点。
    const startX = source.x + NODE_WIDTH
    const endX = target.x + NODE_WIDTH
    return {
      path: `M ${startX} ${sourceY} C ${startX + 50} ${sourceY}, ${endX + 50} ${targetY}, ${endX} ${targetY}`,
      labelX: (startX + endX) / 2 + 50,
      labelY: (sourceY + targetY) / 2,
    }
  }
  const forward = target.x > source.x
  const startX = forward ? source.x + NODE_WIDTH : source.x
  const endX = forward ? target.x : target.x + NODE_WIDTH
  const bend = forward ? 60 : -60
  return {
    path: `M ${startX} ${sourceY} C ${startX + bend} ${sourceY}, ${endX - bend} ${targetY}, ${endX} ${targetY}`,
    labelX: (startX + endX) / 2,
    labelY: (sourceY + targetY) / 2,
  }
}

function buildLayout(model: ErModel, showInferred: boolean): ErLayout {
  const layers = computeLayers(model.tables, model.edges)
  const ordered = model.tables
    .map(node => ({ node, layer: layers.get(node.name) ?? 0 }))
    .sort((left, right) => left.layer - right.layer || left.node.name.localeCompare(right.node.name))
  const nodes: PlacedNode[] = []
  const layerOffsets = new Map<number, number>()
  for (const item of ordered) {
    const height = nodeHeight(item.node)
    const y = CANVAS_PADDING + (layerOffsets.get(item.layer) ?? 0)
    nodes.push({ node: item.node, x: CANVAS_PADDING + item.layer * (NODE_WIDTH + LAYER_GAP), y, height, layer: item.layer })
    layerOffsets.set(item.layer, (layerOffsets.get(item.layer) ?? 0) + height + NODE_GAP_Y)
  }
  const placed = new Map(nodes.map(item => [item.node.name, item]))
  const edges = showInferred ? model.edges : model.edges.filter(edge => !edge.inferred)
  const paths: EdgePath[] = []
  for (const edge of edges) {
    const source = placed.get(edge.fromTable)
    const target = placed.get(edge.toTable)
    if (!source || !target) continue
    paths.push({ edge, ...edgePath(source, target) })
  }
  const right = nodes.reduce((max, item) => Math.max(max, item.x + NODE_WIDTH), 0)
  const bottom = nodes.reduce((max, item) => Math.max(max, item.y + item.height), 0)
  return {
    nodes,
    paths,
    width: Math.max(right + CANVAS_PADDING, NODE_WIDTH + CANVAS_PADDING * 2),
    height: Math.max(bottom + CANVAS_PADDING, 120),
  }
}

function NodeView({ placed }: { placed: PlacedNode }): React.ReactElement {
  const { node, x, y, height } = placed
  const keys = node.keyColumns.slice(0, KEY_DISPLAY_LIMIT)
  const extra = node.keyColumns.length - keys.length
  return <g transform={`translate(${x},${y})`}>
    <title>{node.name}</title>
    <rect width={NODE_WIDTH} height={height} rx={6} fill="var(--db-panel)" stroke="var(--db-line)" strokeWidth={1}/>
    <text x={10} y={19} fontSize={12} fontWeight={600} fill="var(--db-text)">{clipText(node.name, 26)}</text>
    {keys.map((key, index) => <g key={key} transform={`translate(0,${HEADER_HEIGHT + index * KEY_ROW_HEIGHT})`}>
      <text x={10} y={12} fontSize={9} fill="var(--db-muted)">PK</text>
      <text x={32} y={12} fontSize={11} fill="var(--db-text)">{clipText(key, 22)}</text>
    </g>)}
    {extra > 0 && <text x={10} y={HEADER_HEIGHT + keys.length * KEY_ROW_HEIGHT + 12} fontSize={10} fill="var(--db-muted)">{`+${extra}`}</text>}
    {!node.keyColumns.length && <text x={10} y={HEADER_HEIGHT + 12} fontSize={10} fill="var(--db-muted)">无主键</text>}
  </g>
}

function notesOf(state: LoadReady, model: ErModel): string[] {
  const notes: string[] = []
  if (model.tooMany) notes.push(`表数量 ${model.tooMany} 张，超过上限 120，仅显示前 120 张。`)
  if (model.edgesTruncated) notes.push(`关系数量 ${model.edgesTruncated} 条，超过上限 300，仅显示前 300 条。`)
  if (state.failed.length) notes.push(`${state.failed.length} 张表读取失败，已跳过。`)
  return notes
}

function DiagramToolbar({ showInferred, edgeCount, scale, onToggleInferred, onZoom, onReset, onRefresh }: {
  showInferred: boolean
  edgeCount: number
  scale: number
  onToggleInferred(show: boolean): void
  onZoom(delta: number): void
  onReset(): void
  onRefresh(): void
}): React.ReactElement {
  return <div style={TOOLBAR_STYLE}>
    <label style={CHECKBOX_STYLE}>
      <input type="checkbox" checked={showInferred} onChange={event => onToggleInferred(event.target.checked)}/>
      显示推断关系
    </label>
    <span style={{ color: 'var(--db-muted)' }}>实线 外键 · 虚线 推断 · {edgeCount} 条关系</span>
    <span style={{ flex: 1 }}/>
    <button type="button" className="db-text-button" aria-label="缩小" title="缩小" onClick={() => onZoom(-0.1)}><Minus size={14}/></button>
    <button type="button" className="db-text-button" aria-label="重置缩放" title="重置为 100%" onClick={onReset}>{`${Math.round(scale * 100)}%`}</button>
    <button type="button" className="db-text-button" aria-label="放大" title="放大" onClick={() => onZoom(0.1)}><Plus size={14}/></button>
    <button type="button" className="db-text-button" aria-label="刷新关系图" title="刷新" onClick={onRefresh}><RefreshCw size={14}/></button>
  </div>
}

function DiagramCanvas({ layout, scale, arrowId, label }: {
  layout: ErLayout
  scale: number
  arrowId: string
  label: string
}): React.ReactElement {
  return <div style={VIEWPORT_STYLE}>
    <div style={{ width: layout.width * scale, height: layout.height * scale }}>
      <svg width={layout.width} height={layout.height} role="img" aria-label={label}
        style={{ display: 'block', transform: `scale(${scale})`, transformOrigin: '0 0' }}>
        <defs>
          <marker id={arrowId} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--db-muted)"/>
          </marker>
        </defs>
        {layout.paths.map((item, index) => {
          const inferred = !!item.edge.inferred
          return <g key={`${item.edge.fromTable}-${item.edge.fromCol}-${item.edge.toTable}-${index}`}>
            <path d={item.path} fill="none" stroke={inferred ? 'var(--db-muted)' : 'var(--db-line)'} strokeWidth={1.2}
              strokeDasharray={inferred ? '5 4' : undefined} opacity={inferred ? 0.75 : 1} markerEnd={`url(#${arrowId})`}/>
            <rect x={item.labelX - 13} y={item.labelY - 8} width={26} height={14} rx={3}
              fill="var(--db-panel)" stroke="var(--db-line)" strokeWidth={0.5}/>
            <text x={item.labelX} y={item.labelY + 3} textAnchor="middle" fontSize={10} fill="var(--db-muted)">{item.edge.card}</text>
          </g>
        })}
        {layout.nodes.map(item => <NodeView key={item.node.name} placed={item}/>)}
      </svg>
    </div>
  </div>
}

export function ErDiagram({ bridge, connection, schema }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
}): React.ReactElement {
  const supported = supportsErDiagram(connection.dialect)
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<LoadState>(() => supported
    ? { status: 'loading', done: 0, total: 0 }
    : { status: 'unsupported', message: ER_UNSUPPORTED_MESSAGE })
  const [showInferred, setShowInferred] = useState(true)
  const [scale, setScale] = useState(1)
  const arrowId = `db-er-arrow-${useId().replaceAll(':', '')}`

  useEffect(() => {
    if (!supported) {
      setState({ status: 'unsupported', message: ER_UNSUPPORTED_MESSAGE })
      return
    }
    const controller = new AbortController()
    let disposed = false
    setState({ status: 'loading', done: 0, total: 0 })
    setScale(1)
    void collectErData({
      bridge, connection, schema, signal: controller.signal,
      onProgress: progress => { if (!disposed) setState({ status: 'loading', done: progress.done, total: progress.total }) },
    }).then(result => {
      if (disposed) return
      if (result.unsupported) { setState({ status: 'unsupported', message: result.unsupported }); return }
      setState({ status: 'ready', model: buildErModel(result.tables), failed: result.failedTables })
    }).catch(error => {
      if (disposed || isAbortError(error, controller.signal)) return
      setState({ status: 'error', message: error instanceof Error ? error.message : '关系图读取失败。' })
    })
    return () => { disposed = true; controller.abort() }
  }, [bridge, connection.id, connection.generation, connection.live, schema, reloadKey, supported])

  const model = state.status === 'ready' ? state.model : undefined
  const layout = useMemo(() => model ? buildLayout(model, showInferred) : undefined, [model, showInferred])
  const zoom = (delta: number): void => setScale(value => Math.min(2, Math.max(0.4, Math.round((value + delta) * 10) / 10)))

  if (state.status === 'unsupported') {
    return <p className="db-muted db-info-note">{state.message}</p>
  }
  if (state.status === 'error') {
    return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <ResourceError message={state.message}/>
      <div><button type="button" className="db-text-button" onClick={() => setReloadKey(key => key + 1)}><RefreshCw size={14}/>重试</button></div>
    </div>
  }
  if (state.status === 'loading') {
    return <p className="db-muted" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '24px 0' }}>
      <LoaderCircle size={16} className="db-spin"/>
      {state.total ? `正在读取表关系 ${state.done}/${state.total}…` : '正在读取表清单…'}
    </p>
  }
  const notes = notesOf(state, state.model)
  if (!model || !layout) return <p className="db-muted db-info-note">当前库没有可显示的表。</p>
  if (!model.tables.length) return <p className="db-muted db-info-note">当前库没有可显示的表。</p>

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
    <DiagramToolbar showInferred={showInferred} edgeCount={model.edges.length} scale={scale}
      onToggleInferred={setShowInferred} onZoom={zoom} onReset={() => setScale(1)} onRefresh={() => setReloadKey(key => key + 1)}/>
    {notes.map(note => <p key={note} className="db-muted db-info-note">{note}</p>)}
    {!model.edges.length && <p className="db-muted db-info-note">未发现外键或可推断关系。</p>}
    <DiagramCanvas layout={layout} scale={scale} arrowId={arrowId} label={`${schema} 关系图`}/>
  </div>
}
