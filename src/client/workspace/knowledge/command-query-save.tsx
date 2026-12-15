import React, { useEffect, useRef, useState } from 'react'
import type { KnowledgeItem } from '../../../shared/knowledge.ts'
import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button } from '../parts/controls/button.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'

type SaveState = { open: boolean; text: string; busy: boolean; error: string; success: string }
const CLOSED: SaveState = { open: false, text: '', busy: false, error: '', success: '' }

/**
 * 命令台「保存到查询」：命令源与 MySQL 的保存入口对齐——保存发生在查询页签里，而不是旧经验库页面。
 * 只写知识库，不执行命令；标题留空由宿主按命令类型自动命名。
 */
export function useCommandQuerySave(bridge: WorkspaceBridge, connection: Connection, onSaved?: (item: KnowledgeItem) => void) {
  const [state, setState] = useState<SaveState>(CLOSED)
  const identity = `${connection.id}\0${connection.generation || ''}`
  const identityRef = useRef(identity)
  identityRef.current = identity
  const busyRef = useRef(false)
  const templatesRef = useRef(bridge.templates)
  templatesRef.current = bridge.templates

  const open = (text: string) => setState({ ...CLOSED, open: true, text })
  const close = () => setState(current => current.success ? { ...current, open: false } : CLOSED)
  const confirm = async (title: string) => {
    if (busyRef.current) return
    const text = state.text.trim()
    if (!text) { setState(current => ({ ...current, error: '命令为空，无法保存。' })); return }
    const templates = templatesRef.current
    if (!templates) { setState(current => ({ ...current, error: '当前工作台不支持保存查询。' })); return }
    const owner = identityRef.current
    busyRef.current = true
    setState(current => ({ ...current, busy: true, error: '', success: '' }))
    try {
      const item = await templates('knowledge-publish', {
        connectionId: connection.id, generation: connection.generation, text,
        ...(title.trim() ? { title: title.trim() } : {}),
      }) as KnowledgeItem
      if (identityRef.current !== owner) return
      setState(current => ({ ...current, busy: false, success: `已保存为《${item.title || '未命名查询'}》` }))
      onSaved?.(item)
    } catch (caught) {
      if (identityRef.current !== owner) return
      setState(current => ({ ...current, busy: false, error: caught instanceof Error ? caught.message : '保存失败。' }))
    } finally {
      // 连接切换后旧请求的回执不再写界面，但锁必须释放，避免新连接永远无法保存。
      busyRef.current = false
    }
  }

  return {
    open, close, confirm,
    busy: state.busy, error: state.error, success: state.success,
    dialog: <CommandSaveDialog open={state.open} busy={state.busy} error={state.error} success={state.success} onCancel={close} onConfirm={title => void confirm(title)} />,
  }
}

function CommandSaveDialog({ open, busy, error, success, onCancel, onConfirm }: {
  open: boolean
  busy: boolean
  error: string
  success: string
  onCancel(): void
  onConfirm(title: string): void
}): React.ReactElement | null {
  const [name, setName] = useState('')
  useEffect(() => { if (open) setName('') }, [open])
  if (!open) return null
  return <DialogFrame title="保存到查询" close={onCancel} busy={busy} footer={<>
    <Button disabled={busy} onClick={onCancel}>{success ? '关闭' : '取消'}</Button>
    <Button variant="primary" disabled={busy || !!success} onClick={() => onConfirm(name)}>保存</Button>
  </>}>
    {error && <ResourceError message={error}/>}
    {success && <p className="db-info-note" role="status">{success}</p>}
    <label className="db-form-label">名称<input value={name} disabled={!!success} onChange={event => setName(event.target.value)} placeholder="留空自动命名（如 GET 操作）" autoFocus /></label>
    <p className="db-muted">只记录当前命令文本与名称，不执行命令；完全相同的命令会合并到已有查询。</p>
  </DialogFrame>
}
