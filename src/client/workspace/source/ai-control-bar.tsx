import React from 'react'
import {Button} from '../parts/controls/button.tsx'

export function AiControlBar({
  controller, pending, saveState, connectionName, target, onTakeover, onReturnAi,
}: {
  saveState?: string
  controller: 'ai' | 'user'
  pending?: 'ai' | 'user'
  connectionName: string
  target: string
  onTakeover(): void
  onReturnAi(): void
}): React.ReactElement {
  const label = pending ? (pending === 'ai' ? '归还中…' : '接管中…') : controller === 'ai' ? 'AI 控制中' : '用户控制'
  return <span className="db-ai-control">
    <span className="db-muted">{label} · {connectionName} · {target}{saveState ? ` · ${{ scheduled: "待保存", saving: "保存中", saved: "已保存", failed: "保存失败", conflict: "保存冲突" }[saveState] || saveState}` : ""}</span>
    {controller === 'ai'
      ? <Button disabled={!!pending} onClick={onTakeover}>{pending ? label : '接管'}</Button>
      : <Button disabled={!!pending} onClick={onReturnAi}>{pending ? label : '归还 AI'}</Button>}
  </span>
}
