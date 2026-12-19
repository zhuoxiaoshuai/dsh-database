import { useEffect, useRef, useState } from 'react'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button } from '../parts/controls/button.tsx'
import { clientModules } from '../../data-sources/registry.ts'
import { environmentLabel, type Environment, type WorkspaceBridge } from '../../../shared/workbench.ts'
import type { NavicatChangeStatus, NavicatScanResult } from '../../../shared/navicat.ts'
import { normalizeNavicatScan } from '../../../shared/navicat.ts'

const ENVIRONMENTS: Environment[] = ['unset', 'sit', 'uat', 'pvt']
const PREVIEW_LENGTH = 80
const STATUS_LABEL: Record<NavicatChangeStatus, string> = {
  new: '新增', updated: '更新', unchanged: '未变化', conflict: '冲突', invalid: '有问题',
}

type ImportOutcome = {
  created: string[]
  updated: string[]
  unchanged: number
  foldersCreated: number
  connectionSkipped: { name: string; message?: string }[]
  queries?: {
    imported: { name: string; connectionName: string; merged: boolean; version?: number }[]
    unchanged: number
    skipped: { name: string; connectionName: string; message: string }[]
  }
}

function preview(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH)
}

/** 只有新增/更新可选；未变化与冲突默认不勾，避免误覆盖。旧宿主没有 status 时按可选处理。 */
function selectable(status?: NavicatChangeStatus): boolean {
  return !status || status === 'new' || status === 'updated'
}

/** 从本机 Navicat 迁移连接与查询：重复导入时更新变化项，冲突与源已移除只提示。 */
export function NavicatImportDialog({ bridge, onClose, onImported }: {
  bridge: WorkspaceBridge
  onClose(): void
  onImported(): void
}) {
  const [scan, setScan] = useState<NavicatScanResult>()
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [querySelected, setQuerySelected] = useState<Set<number>>(() => new Set())
  // 从 Navicat 导入的连接默认落到 SIT，避免默认只读导致连上后无法写入。
  const [environment, setEnvironment] = useState<Environment>('sit')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [outcome, setOutcome] = useState<ImportOutcome>()
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  useEffect(() => {
    const run = async () => {
      if (!bridge.navicatScan) { setMessage('当前版本不支持从 Navicat 导入。'); return }
      try {
        const value = await bridge.navicatScan()
        if (!alive.current) return
        // 旧宿主可能没有 queries / querySkipped / removed 字段；缺省为空，避免混版本时整页崩掉。
        const normalized = normalizeNavicatScan(value)
        setScan(normalized)
        setSelected(new Set(normalized.items.flatMap((item, index) => selectable(item.status) ? [index] : [])))
        setQuerySelected(new Set(normalized.queries.flatMap((query, index) => selectable(query.status) ? [index] : [])))
      } catch (error) {
        if (alive.current) setMessage(error instanceof Error ? error.message : '读取 Navicat 配置失败。')
      }
    }
    void run()
  }, [bridge])
  const items = scan?.items ?? []
  const queries = scan?.queries ?? []
  const removed = scan?.removed ?? []
  const chosen = items.filter((_, index) => selected.has(index))
  const chosenQueries = queries.filter((_, index) => querySelected.has(index))
  const invalidCount = items.filter(item => item.status === 'invalid').length + queries.filter(query => query.status === 'invalid').length
  const toggle = (index: number) => {
    if (!selectable(items[index]?.status)) return
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  const toggleQuery = (index: number) => {
    if (!selectable(queries[index]?.status)) return
    setQuerySelected(previous => {
      const next = new Set(previous)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  const submit = async () => {
    if (busy || (!chosen.length && !chosenQueries.length)) return
    setBusy(true); setMessage('')
    try {
      const created: string[] = []
      const updated: string[] = []
      let unchanged = 0
      let foldersCreated = 0
      const connectionSkipped: { name: string; message?: string }[] = []
      if (chosen.length) {
        // 未变化项随批次一起回传，只用于登记对账身份，不会改动配置。
        const payload = (bridge.syncNavicat ? [...chosen, ...items.filter(item => item.status === 'unchanged')] : chosen)
          .map(item => ({ ...item, environment }))
        if (bridge.syncNavicat) {
          const reply = await bridge.syncNavicat(payload)
          created.push(...reply.created.map(row => row.name))
          updated.push(...reply.updated.map(row => row.name))
          unchanged += reply.unchanged
          foldersCreated += reply.foldersCreated ?? 0
          connectionSkipped.push(...reply.skipped.map(row => ({ name: row.name, message: row.message })))
        } else if (bridge.importConnections) {
          const reply = await bridge.importConnections(payload)
          created.push(...reply.created.map(row => row.name))
          unchanged += reply.skipped.filter(row => row.reason === 'duplicate').length
          connectionSkipped.push(...reply.skipped.filter(row => row.reason !== 'duplicate').map(row => ({ name: row.name, message: row.message })))
        }
      }
      const queryPayload = bridge.importQueries ? [...chosenQueries, ...queries.filter(query => query.status === 'unchanged')] : chosenQueries
      const queryResult = queryPayload.length && bridge.importQueries ? await bridge.importQueries(queryPayload) : undefined
      if (!alive.current) return
      setOutcome({
        created,
        updated,
        unchanged,
        foldersCreated,
        connectionSkipped,
        queries: queryResult ? {
          imported: queryResult.imported.map(row => ({ name: row.name, connectionName: row.connectionName, merged: row.merged, version: row.version })),
          unchanged: queryResult.unchanged?.length ?? 0,
          skipped: queryResult.skipped,
        } : undefined,
      })
      onImported()
    } catch (error) {
      if (alive.current) setMessage(error instanceof Error ? error.message : '导入失败。')
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const footer = outcome
    ? <Button variant="primary" onClick={onClose}>完成</Button>
    : <>
      <Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={busy || (!chosen.length && !chosenQueries.length)} onClick={() => void submit()}>
        {busy ? '导入中…' : `应用所选${chosen.length + chosenQueries.length ? `（${chosen.length + chosenQueries.length}）` : ''}`}
      </Button>
    </>
  return <DialogFrame title="从 Navicat 导入" ariaLabel="从 Navicat 导入数据库连接与查询" close={onClose} busy={busy} size="form" footer={footer}>
    {!scan && !message && <p role="status">正在读取 Navicat 配置…</p>}
    {message && <p role="alert">{message}</p>}
    {scan && !outcome && <>
      <p>{scan.message}</p>
      {(scan.groups?.length ?? 0) > 0 && <p>文件夹：{(scan.groups ?? []).map(group => group.path).join('、')}（按 Navicat 层级创建或复用）</p>}
      {invalidCount > 0 && <p>有 {invalidCount} 项配置有问题，已标注但不会参与导入，其余条目可正常应用。</p>}
      {items.length > 0 && <>
        <p><strong>连接</strong> · 密码不会导入；登录要素变化后需要重新输入密码。</p>
        <div className="db-schema-filter-list" role="group" aria-label="可导入的 Navicat 连接">
          {items.map((item, index) => {
            const label = `${item.name} · ${clientModules.get(item.dialect).connection.displayName} · ${item.host}:${item.port}${item.username ? ` · ${item.username}` : ''}`
            const status = item.status ? `【${STATUS_LABEL[item.status]}】` : ''
            const title = `${label}${item.detail ? `\n${item.detail}` : ''}`
            return <label key={`${item.dialect}:${item.host}:${item.port}:${item.username}:${item.name}`} className="db-schema-filter-item" title={title}>
              <input type="checkbox" checked={selected.has(index)} onChange={() => toggle(index)} disabled={busy || !selectable(item.status)} />
              <span>{status}{label}{item.detail ? ` · ${item.detail}` : ''}</span>
            </label>
          })}
        </div>
        <label className="db-form-label">新增连接的环境
          <select value={environment} disabled={busy} onChange={event => setEnvironment(event.target.value as Environment)}>
            {ENVIRONMENTS.map(value => <option key={value} value={value}>{environmentLabel[value]}</option>)}
          </select>
        </label>
      </>}
      {queries.length > 0 && <>
        <p><strong>查询</strong> · 内容变化时新增版本；插件内已修改过的条目不覆盖。</p>
        <div className="db-schema-filter-list" role="group" aria-label="可导入的 Navicat 查询">
          {queries.map((query, index) => {
            const label = `${query.name} · ${query.connectionName}${query.schema ? ` · ${query.schema}` : ''}`
            const status = query.status ? `【${STATUS_LABEL[query.status]}】` : ''
            const title = `${label}${query.detail ? `\n${query.detail}` : ''}\n${query.sql.slice(0, 2000)}`
            return <label key={`${query.connectionName}:${query.dialect}:${query.schema}:${query.name}`} className="db-schema-filter-item" title={title}>
              <input type="checkbox" checked={querySelected.has(index)} onChange={() => toggleQuery(index)} disabled={busy || !selectable(query.status)} />
              <span>{status}{label}{query.detail ? ` · ${query.detail}` : ''} · {preview(query.sql)}</span>
            </label>
          })}
        </div>
      </>}
      {removed.length > 0 && <p>Navicat 中已不存在（插件内保留）：{removed.map(item => `${item.name}${item.kind === 'query' ? '（查询）' : ''}`).join('、')}</p>}
      {scan.skipped.length > 0 && <p>已跳过 {scan.skipped.length} 项连接：{scan.skipped.map(item => `${item.name}（${item.message}）`).join('；')}</p>}
      {scan.querySkipped.length > 0 && <p>已跳过 {scan.querySkipped.length} 项查询：{scan.querySkipped.map(item => `${item.name}（${item.message}）`).join('；')}</p>}
    </>}
    {outcome && <>
      <p role="status">新增 {outcome.created.length} 条连接、更新 {outcome.updated.length} 条，未变化 {outcome.unchanged} 条；文件夹新建 {outcome.foldersCreated} 个。</p>
      {outcome.created.length > 0 && <p>新增：{outcome.created.join('、')}</p>}
      {outcome.updated.length > 0 && <p>更新：{outcome.updated.join('、')}（登录要素变化的连接需重新输入密码）</p>}
      {outcome.connectionSkipped.length > 0 && <p>跳过 {outcome.connectionSkipped.length} 条连接：{outcome.connectionSkipped.map(item => item.message ? `${item.name}（${item.message}）` : item.name).join('；')}</p>}
      {outcome.queries && <p>查询：新增/更新 {outcome.queries.imported.length} 条，未变化 {outcome.queries.unchanged} 条。</p>}
      {(outcome.queries?.imported.length ?? 0) > 0 && <p>{outcome.queries!.imported.map(item => `${item.name}（${item.connectionName}${item.merged ? ' · 已合并' : item.version ? ` · v${item.version}` : ''}）`).join('；')}</p>}
      {(outcome.queries?.skipped.length ?? 0) > 0 && <p>跳过 {outcome.queries!.skipped.length} 条查询：{outcome.queries!.skipped.map(item => `${item.name}（${item.message}）`).join('；')}</p>}
    </>}
  </DialogFrame>
}
