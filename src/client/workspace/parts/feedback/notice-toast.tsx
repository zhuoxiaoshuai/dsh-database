import { CircleAlert, Info, TriangleAlert, X } from 'lucide-react'

export type NoticeTone = 'info' | 'warn' | 'error'

interface NoticeToastProps {
  /** 提示文案 */
  text: string
  /** 语义色调：error 常驻、warn/info 由调用方决定是否自动消失 */
  tone?: NoticeTone
  /** 点 × 关闭 */
  onClose: () => void
}

/**
 * 工作区浮动提示（用户 2026-11-15 裁决）：不在页签下方占一行，
 * 外层是零高度锚点、内层绝对定位，从上方滑下并可手动关闭。
 */
export function NoticeToast({ text, tone = 'error', onClose }: NoticeToastProps) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'warn' ? TriangleAlert : Info
  return <div className="db-notice-slot">
    <div className={`db-workspace-hint is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={13} aria-hidden />
      <span>{text}</span>
      <button type="button" className="db-workspace-hint-close" aria-label="关闭提示" title="关闭提示" onClick={onClose}>
        <X size={12} aria-hidden />
      </button>
    </div>
  </div>
}
