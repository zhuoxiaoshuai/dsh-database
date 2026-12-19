import React, { useEffect, useRef, useState } from 'react'
import { SolidFolder } from '../tree/solid-icons.tsx'
import { CONNECTION_FOLDER_NAME_LIMIT } from '../../../shared/connection-folders.ts'

export type FolderDraft = {
  parentId?: string
  value: string
  error?: string
}

/** 新建文件夹的行内草稿：Enter/失焦提交，Esc 取消，IME 组合期回车不提交。 */
export function ConnectionTreeDraft({ draft, depth, onCommit, onCancel }: {
  draft: FolderDraft
  depth: number
  onCommit(value: string): void
  onCancel(): void
}): React.ReactElement {
  const [name, setName] = useState(draft.value)
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const finished = useRef(false)
  const latest = useRef(name)
  latest.current = name
  useEffect(() => {
    const node = input.current
    if (!node) return
    node.focus()
    if (!draft.error) node.select()
  }, [draft.error])
  useEffect(() => {
    if (draft.error) finished.current = false
  }, [draft])
  const finish = (commit: boolean) => {
    if (finished.current) return
    finished.current = true
    if (commit) onCommit(latest.current)
    else onCancel()
  }
  return <div className="db-tree-branch is-open db-tree-draft-branch" data-inline-edit data-tree-depth={depth}>
    <div className="db-tree-row db-tree-draft-row">
      <span className="db-tree-pick db-tree-pick-empty" aria-hidden="true" />
      <span className="db-tree-twist db-tree-twist-empty" aria-hidden="true" />
      <span className="db-tree-mark"><SolidFolder size={14} className="db-tree-icon" /></span>
      <input
        ref={input}
        className="db-tree-draft-input"
        aria-label="文件夹名称"
        value={name}
        maxLength={CONNECTION_FOLDER_NAME_LIMIT}
        onChange={event => setName(event.target.value)}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            if (composing.current) return
            event.preventDefault()
            event.stopPropagation()
            finish(true)
            return
          }
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          finish(false)
        }}
        onBlur={() => finish(true)}
      />
    </div>
    {draft.error && <p className="db-tree-draft-error" role="alert">{draft.error}</p>}
  </div>
}
