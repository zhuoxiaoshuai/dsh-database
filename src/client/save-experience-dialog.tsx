import React, { useEffect, useRef, useState } from 'react'
import {DialogFrame} from './workspace/parts/overlay/dialog-frame.tsx'
import {Button} from './workspace/parts/controls/button.tsx'
import {ResourceError} from './workspace/parts/feedback/resource-error.tsx'

export function SaveExperienceDialog({
  open, defaultName, nameHint, parseHint, busy, error, success, similar, onCancel, onConfirm, onCompareMerge, onOpenSimilar,
}: {
  open: boolean
  defaultName?: string
  /** 解析名已被占用时的提示，例如「保存时会改成 xxx 2」。 */
  nameHint?: string
  /** 正文有语句解析不出来时的提示：第几条语句、第几行起、哪里不对。 */
  parseHint?: string
  busy?: boolean
  error?: string
  success?: string
  /** 解析时命中的相似条目；留一行可点入口，避免“看到相似却无路可走”。 */
  similar?: { id: string; title: string; exact?: boolean }[]
  onCancel(): void
  onConfirm(name: string): void
  onCompareMerge?(similarId: string): void
  onOpenSimilar?(similarId: string): void
}): React.ReactElement | null {
  const [name, setName] = useState(defaultName || '')
  const edited = useRef(false)
  // 打开时用解析名预填；解析结果晚到时也补上，但绝不覆盖用户已经手改的内容。
  useEffect(() => {
    if (!open) { edited.current = false; return }
    if (!edited.current) setName(defaultName || '')
  }, [open, defaultName])
  if (!open) return null
  const canSubmit = !busy && !success && !!name.trim()
  const submit = () => { if (canSubmit) onConfirm(name.trim()) }
  return <DialogFrame title="保存到查询" close={onCancel} busy={busy} onSubmit={event => { event.preventDefault(); submit() }} footer={<><Button disabled={busy} onClick={onCancel}>{success ? '关闭' : '取消'}</Button><Button type="submit" variant="primary" disabled={!canSubmit}>保存</Button></>}>
    {error && <ResourceError message={error}/>}
    {success && !error && <p className="db-info-note" role="status">{success}</p>}
    <label className="db-form-label">名称<input name="query-name" value={name} onChange={e => { edited.current = true; setName(e.target.value) }} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} placeholder="例如：查询 hosts" autoFocus /></label>
    {nameHint && !success && <p className="db-muted" role="note">{nameHint}</p>}
    {parseHint && !success && <p className="db-info-note" role="note">这条 SQL 仍可保存，但{parseHint}，暂不参与按表匹配；修好后重新保存即可恢复。</p>}
    {!success && similar?.length ? <p className="db-info-note db-save-similar" role="note">
      {similar[0].exact
        ? <>有 1 条完全相同的查询《{similar[0].title}》，保存会合并到该条。</>
        : <>有 {similar.length} 条相似，例如《{similar[0].title}》。</>}
      {' '}
      <button type="button" className="db-text-button" disabled={busy} onClick={() => similar[0].exact ? onOpenSimilar?.(similar[0].id) : onCompareMerge?.(similar[0].id)}>
        {similar[0].exact ? '查看该条' : '去对比合并'}
      </button>
    </p> : null}
  </DialogFrame>
}
