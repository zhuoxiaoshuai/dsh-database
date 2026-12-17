import React, { cloneElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Connection } from '../../../../shared/workbench.ts'
import { connectionEnvironmentTag, connectionTypeTag } from '../../shell/connection-meta.ts'
import { shortVersion } from '../../../../shared/connection-test-text.ts'
import { useWorkbenchTheme } from '../theme/use-workbench-theme.ts'

/**
 * 连接预览卡片（2026-12-13 裁决）。
 *
 * 命令条撤掉「连接」下拉后，连接身份只在左侧树行和底部状态栏出现——两处 hover 都浮出这张卡片：
 * 第一行完整连接名，下面是已填写的连接参数。只读、不抢焦点、永不显示密码。
 * 触发点用 cloneElement 注入事件，不改变原 DOM 结构（树行与状态栏自己那套布局不受影响）。
 */

const OPEN_DELAY = 240
const CARD_WIDTH = 252
const VIEWPORT_GAP = 8
const ANCHOR_GAP = 6

type PreviewRow = { label: string; value: string }

/** 已填写的连接参数：空值整行省略，不出现「—」占位。 */
export function connectionPreviewRows(connection: Connection): PreviewRow[] {
  const settings = connection.settings as unknown as Record<string, unknown> | undefined
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
  const digits = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value)
  const brokers = Array.isArray(settings?.brokers)
    ? (settings.brokers as unknown[]).filter((value): value is string => typeof value === 'string' && !!value.trim())
    : []
  const rows: PreviewRow[] = []
  if (brokers.length) rows.push({ label: '地址', value: brokers.join(', ') })
  else {
    const host = text(settings?.host)
    if (host) rows.push({ label: '地址', value: host })
    const port = digits(settings?.port)
    if (port) rows.push({ label: '端口', value: port })
  }
  const username = text(settings?.username)
  if (username) rows.push({ label: '用户名', value: username })
  const database = text(settings?.database)
  const oracle = connection.dialect === 'oracle' || connection.dialect === 'oceanbase-oracle'
  if (database) rows.push({ label: oracle ? '服务名' : '数据库', value: database })
  const tenant = text(settings?.tenant)
  if (tenant) rows.push({ label: '租户', value: tenant })
  const cluster = text(settings?.cluster)
  if (cluster) rows.push({ label: '集群', value: cluster })
  const instance = text(settings?.instanceName)
  if (instance) rows.push({ label: '实例', value: instance })
  const namespace = text(settings?.namespace)
  if (namespace) rows.push({ label: '命名空间', value: namespace })
  const version = shortVersion(connection.version)
  if (version) rows.push({ label: '版本', value: version })
  return rows
}

export function ConnectionPreviewCard({ connection }: { connection: Connection }): React.ReactElement {
  const type = connectionTypeTag(connection)
  const env = connectionEnvironmentTag(connection)
  const rows = connectionPreviewRows(connection)
  return <>
    <p className="db-conn-preview-name">{connection.name}</p>
    <p className="db-conn-preview-meta">
      <span className={`db-conn-preview-state${connection.live ? ' is-live' : ''}`}>{connection.live ? '已连接' : '未连接'}</span>
      <span>{type.label}</span>
      <span aria-hidden="true">·</span>
      <span>{env.kind === 'unset' ? '环境未设置' : env.code}</span>
    </p>
    {rows.length > 0 && <dl className="db-conn-preview-fields">
      {rows.map(row => <React.Fragment key={row.label}>
        <dt>{row.label}</dt>
        <dd>{row.value}</dd>
      </React.Fragment>)}
    </dl>}
  </>
}

/** 包一层 hover 触发：children 必须是单个可接收指针事件的元素。 */
export function ConnectionPreview({ connection, children }: { connection: Connection; children: React.ReactElement }): React.ReactElement {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const theme = useWorkbenchTheme()
  const timer = useRef<number | undefined>(undefined)
  const cancel = () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current)
    timer.current = undefined
  }
  useEffect(() => cancel, [])
  const schedule = (element: HTMLElement) => {
    cancel()
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      const rect = element.getBoundingClientRect()
      // 右侧弹出：卡片贴在触发元素右边、与行顶对齐，不再向上盖住列表；右侧放不下时翻到左侧。
      const right = rect.right + ANCHOR_GAP
      const left = right + CARD_WIDTH + VIEWPORT_GAP <= window.innerWidth
        ? right
        : Math.max(VIEWPORT_GAP, rect.left - CARD_WIDTH - ANCHOR_GAP)
      setAnchor({ left, top: rect.top })
    }, OPEN_DELAY)
  }
  const hide = () => {
    cancel()
    setAnchor(null)
  }
  // 卡片高度渲染后才能量：先按行顶定位，绘制前夹回视口内，避免底边溢出。
  useLayoutEffect(() => {
    if (!anchor || !cardRef.current) return
    const height = cardRef.current.offsetHeight
    const top = Math.min(Math.max(anchor.top, VIEWPORT_GAP), Math.max(VIEWPORT_GAP, window.innerHeight - height - VIEWPORT_GAP))
    if (top !== anchor.top) setAnchor({ left: anchor.left, top })
  }, [anchor])
  const trigger = cloneElement(children as React.ReactElement<React.HTMLAttributes<HTMLElement>>, {
    onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
      (children.props as React.HTMLAttributes<HTMLElement>).onPointerEnter?.(event)
      if (event.pointerType === 'touch') return
      schedule(event.currentTarget)
    },
    onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
      (children.props as React.HTMLAttributes<HTMLElement>).onPointerLeave?.(event)
      hide()
    },
  })
  return <>
    {trigger}
    {anchor && createPortal(
      <div ref={cardRef} className="db-conn-preview" role="tooltip" {...theme.attributes} style={{ left: anchor.left, top: anchor.top, ...theme.style }}>
        <ConnectionPreviewCard connection={connection} />
      </div>,
      document.body,
    )}
  </>
}
