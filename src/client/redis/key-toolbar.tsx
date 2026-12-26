import {ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import {useWorkbenchConfirm} from '../workspace/parts/overlay/confirm.tsx'
import React, { useEffect, useState } from 'react'
import { Check, Copy, RefreshCw} from 'lucide-react'
import { typeLabel } from './key-model.ts'
import { RedisTypeIcon } from './type-icons.tsx'
import { displayBytes } from '../../shared/redis-bytes.ts'

type TtlResult = { ok: boolean; error?: string }

export function RedisKeyToolbar({
  name, keyType, ttl, ttlAt, meta = [], operable, scopeIdentity, canRefresh, pending, onRename, onExpire, onPersist, onDelete, onRefresh, onCopy,
}: {
  name: string
  scopeIdentity?:string
  keyType: string
  ttl?: number
  /** 详情到达时间戳：用于 TTL 本地倒计时，不轮询 Redis。 */
  ttlAt?: number
  /** 详情头元信息卡片（内存/编码/空闲），按顺序展示。 */
  meta?: { label: string; value: string }[]
  operable: boolean
  canRefresh: boolean
  /** 新 Key 详情尚未返回：TTL 不沿用旧值，显示读取中。 */
  pending?: boolean
  onRename(next: string): Promise<boolean>
  onExpire(seconds: number): Promise<TtlResult>
  onPersist(): Promise<TtlResult>
  onDelete(): void
  onRefresh(): void
  onCopy(): void
}): React.ReactElement {
  const {confirm,confirmation}=useWorkbenchConfirm()
  const target=React.useRef({name,operable,scopeIdentity});target.current={name,operable,scopeIdentity}
  const label = displayBytes(name)
  const [nextName, setNextName] = useState(label)
  const [seconds, setSeconds] = useState('')
  const [editing, setEditing] = useState<'name' | 'ttl'>()
  const [ttlError, setTtlError] = useState('')
  const [ttlBusy, setTtlBusy] = useState(false)
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => { setNextName(label); setSeconds(''); setEditing(undefined); setTtlError(''); setTtlBusy(false) }, [label])
  useEffect(() => {
    setClock(Date.now())
    if (ttl === undefined || ttl <= 0 || !ttlAt) return
    const timer = setInterval(() => {
      const now = Date.now()
      setClock(now)
      if (now - ttlAt >= ttl * 1000) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [ttl, ttlAt])
  // 本地倒计时：只按详情到达时间推算，不自动重发请求；到期显示已过期，刷新后取真实值。
  const elapsed = ttlAt ? Math.max(0, Math.floor((clock - ttlAt) / 1000)) : 0
  const remaining = ttl !== undefined && ttl > 0 ? Math.max(0, ttl - elapsed) : undefined
  const openTtl = () => {
    if (!operable) return
    setSeconds(remaining !== undefined && remaining > 0 ? String(remaining) : '')
    setTtlError('')
    setEditing('ttl')
  }
  const closeTtl = () => { setEditing(undefined); setTtlError(''); setSeconds('') }
  const commitName = () => {
    // 输入框展示的是转义串；比较用展示串，解析交给上层 edit 统一做一次。
    const trimmed = nextName.trim()
    if (!operable || !trimmed || trimmed === label) { setNextName(label); return }
    void onRename(trimmed).then(ok => { if (!ok) setNextName(label); else setEditing(undefined) })
  }
  const applyTtl = () => {
    const value = Number(seconds)
    if (!Number.isInteger(value) || value < 1 || value > 2147483647) { setTtlError('TTL 秒数无效。'); return }
    setTtlBusy(true)
    setTtlError('')
    void onExpire(value).then(result => {
      setTtlBusy(false)
      if (result.ok) { closeTtl(); return }
      setTtlError(result.error || '设置 TTL 失败。')
    })
  }
  const persist = () => {
    setTtlBusy(true)
    setTtlError('')
    void onPersist().then(result => {
      setTtlBusy(false)
      if (result.ok) { closeTtl(); return }
      setTtlError(result.error || '设为永久失败。')
    })
  }
  const ttlLabel = ttl === -1 ? '永久' : ttl === -2 ? '不存在' : ttl === undefined ? 'TTL 未知'
    : ttl === 0 ? '即将过期' : remaining !== undefined && remaining > 0 ? `剩余 ${remaining}s` : '已过期'
  const expired = ttl !== undefined && ttl > 0 && remaining === 0
  return <>
    {confirmation}
    <ResourceHeading icon={<RedisTypeIcon type={keyType} size={18}/>} actionLabel="更多 Key 操作" title={label}
      summary={<>
        <span>{keyType ? typeLabel(keyType) : '…'}</span>
        {pending
          ? <span>读取中…</span>
          : editing === 'ttl'
            ? <span className="db-redis-ttl-editor" role="group" aria-label="修改 TTL">
                <input autoFocus aria-label="TTL 秒数" type="number" min={1} value={seconds} disabled={!operable || ttlBusy} placeholder="秒"
                  onChange={event => { setSeconds(event.target.value); setTtlError('') }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); applyTtl() }
                    if (event.key === 'Escape') { event.preventDefault(); closeTtl() }
                  }} />
                <button className="db-redis-btn db-primary db-redis-ttl-apply" type="button" disabled={!operable || ttlBusy} onClick={applyTtl}><Check size={12} />应用</button>
                {ttl !== -1 && <button className="db-redis-btn" type="button" disabled={!operable || ttlBusy} onClick={persist}>设为永久</button>}
                <button className="db-text-button" type="button" disabled={ttlBusy} onClick={closeTtl}>取消</button>
                {ttlError && <span className="db-redis-ttl-error" role="alert">{ttlError}</span>}
              </span>
            : <span className="db-redis-ttl-view">
                <button type="button" className="db-redis-ttl-edit" disabled={!operable} title={operable ? '修改过期时间（TTL）' : undefined} onClick={openTtl}>{ttlLabel}</button>
                {expired && <button type="button" className="db-text-button db-redis-ttl-refresh" disabled={!canRefresh} title="重新读取 Key 的 TTL 和元信息" onClick={onRefresh}><RefreshCw size={11} />刷新</button>}
              </span>}
      </>}
      actionItems={[
      {id:'refresh',label:'刷新 Key',icon:<RefreshCw size={14}/>,disabled:!canRefresh,onClick:onRefresh},
      {id:'copy',label:'复制 Key',icon:<Copy size={14}/>,onClick:onCopy},
      {id:'ttl',label:'修改 TTL',priority:'overflow',disabled:!operable,onClick:openTtl},
      {id:'rename',label:'重命名',priority:'overflow',disabled:!operable,onClick:()=>setEditing('name')},
      {id:'delete',label:'删除',danger:true,disabled:!operable,onClick:async()=>{if(!await confirm({title:'删除 Key',body:`删除 Key ${label}？`,confirmLabel:'删除 Key',danger:true}))return;if(target.current.name===name&&target.current.operable&&target.current.scopeIdentity===scopeIdentity)onDelete()}},
    ]}/>
    {!pending && meta.length > 0 && <div className="db-redis-key-meta" aria-label="Key 元信息">
      {meta.map(item => <span className="db-redis-meta-card" key={item.label} title={`${item.label} ${item.value}`}>
        <span className="db-muted">{item.label}</span><span className="db-redis-meta-value">{item.value}</span>
      </span>)}
    </div>}
    {editing === 'name' && <form className="db-redis-key-edit-panel" onSubmit={event => { event.preventDefault(); commitName() }}>
      <label className="db-resource-inline-field">Key 名<input autoFocus aria-label="Key 名" value={nextName} disabled={!operable} onChange={event => setNextName(event.target.value)}/></label>
      <button className="db-btn" type="submit" disabled={!operable} aria-label="确认重命名"><Check size={14}/>应用</button>
      <button className="db-text-button" type="button" onClick={() => setEditing(undefined)}>取消</button>
    </form>}
  </>
}