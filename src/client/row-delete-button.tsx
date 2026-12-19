import { useContext } from 'react'
import { Trash2 } from 'lucide-react'
import { IconButton } from './workspace/parts/controls/button.tsx'
import { ResultRowDeleteContext } from './result-head-context.ts'

/**
 * 结果区唯一的行删除入口：按钮只触发网格注册的「删除选区」处理器。
 *
 * 单行与多行共用一条路径——选中一格、框选多行、行号区拖选都交给 GridCopyShell，
 * 这里只负责文案（单行「删除行」、多行「删除选中 N 行」）与禁用态。
 * 必须在 QueryResultFrame 子树内渲染，才能拿到网格上报的选区状态。
 */
export function ResultRowDeleteButton({ variant = 'icon', extraDisabled, hint }: {
  /** icon：旧版页脚图标按钮；text：对象数据页；status：v1.3 最小底栏的低调文本操作。 */
  variant?: 'icon' | 'text' | 'status'
  /** 能力/权限/保存中等外部禁用条件；与选区可用性取或。 */
  extraDisabled?: boolean
  hint?: string
}) {
  const api = useContext(ResultRowDeleteContext)
  const count = api?.state.count ?? 0
  const disabled = !!extraDisabled || !api?.state.enabled
  const label = count > 1 ? `删除选中 ${count} 行` : '删除行'
  if (variant === 'text') {
    return <button type="button" className="db-maintenance-small" title={hint || label} disabled={disabled} onClick={() => api?.run()}>
      {count > 1 ? `删除 ${count} 行` : '删除'}
    </button>
  }
  if (variant === 'status') {
    return <button type="button" className="sact" data-db-action="row-delete" aria-label={label} title={disabled && hint ? hint : label} disabled={disabled} onClick={() => api?.run()}>
      <Trash2 size={12} strokeWidth={1.7} aria-hidden="true" /><span>{count > 1 ? `删除 ${count} 行` : '删除'}</span>
    </button>
  }
  return <IconButton data-db-action="row-delete" label={label} title={disabled && hint ? hint : label} disabled={disabled} onClick={() => api?.run()}>
    <Trash2 size={14} strokeWidth={1.7} aria-hidden="true" />
  </IconButton>
}
