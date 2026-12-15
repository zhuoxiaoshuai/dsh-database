/**
 * 写冲突提示：服务端拒绝写入时给两个可执行动作，而不是只显示一句错误。
 *
 * - 重新载入：丢掉本地草稿，拿服务端最新 revision；
 * - 保留本地草稿：正文留在页签里，不写会话文档，AI 那一版原样保留。
 */
export function DocumentConflictNotice({ message, kept, onReload, onKeep }: {
  message: string
  kept?: boolean
  onReload(): void
  onKeep(): void
}): React.ReactElement {
  if (kept) return <div className="db-info-note" role="status">
    {message ? <>{message}<br /></> : null}
    本地草稿已保留，未写入会话文档；AI 的版本原样保留。
    <button type="button" className="db-text-button" onClick={onReload}>重新载入</button>
  </div>
  return <div className="db-warning-note" role="alert">
    {message}
    <button type="button" className="db-text-button" onClick={onReload}>重新载入</button>
    <button type="button" className="db-text-button" onClick={onKeep}>保留本地草稿</button>
  </div>
}
