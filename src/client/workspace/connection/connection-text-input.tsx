import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { connectionImportError, connectionImportMessage, type ConnectionTextImporter, type ImportResult, type ImportStatus } from '../../../shared/connection-text.ts'

const MIN_ROWS = 2
const MAX_ROWS = 6
const LINE_HEIGHT = 18
const MIN_HEIGHT = MIN_ROWS * LINE_HEIGHT
const MAX_HEIGHT = MAX_ROWS * LINE_HEIGHT

/**
 * 导入命令带：平铺输入，无外置标签与外框，占位提示「导入命令，例如 …」。
 * 默认两行，随输入向下自增（最多 6 行），超出内部滚动；仅命令带底部分割线在聚焦时高亮。
 * 状态槽常驻固定 18px，解析成功/失败只换文案与颜色，不改变命令带和弹窗高度。
 */
export function ConnectionTextInput({ importer, apply, resetSignal }: { importer: ConnectionTextImporter; apply: (r: ImportResult) => void; resetSignal?: number }) {
  const area = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  const [status, setStatus] = useState<ImportStatus>()
  // 用户手动改字段后清掉上次解析提示；解析回填本身不改 resetSignal，状态保留。
  useEffect(() => { setStatus(undefined) }, [resetSignal])
  const measure = () => {
    const node = area.current
    if (!node) return
    node.style.height = 'auto'
    const content = node.scrollHeight
    const next = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, content))
    node.style.height = `${next}px`
    node.style.overflowY = content > MAX_HEIGHT + 1 ? 'auto' : 'hidden'
  }
  // 绘制前量高，避免输入后先撑高再由 effect 拉回造成一帧跳动。
  useLayoutEffect(measure, [text])
  useLayoutEffect(() => {
    const node = area.current
    if (!node) return
    let width = node.clientWidth
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      measure()
    })
    observer?.observe(node)
    return () => observer?.disconnect()
  }, [])
  const submit = () => {
    const input = text.trim()
    if (!input) { setStatus({ text: '请补充：导入命令', tone: 'err' }); return }
    try {
      const result = importer.parse(input)
      apply(result)
      setText('')
      setStatus(connectionImportMessage(result))
    } catch (error) {
      setStatus({ text: connectionImportError(error), tone: 'err' })
    }
  }
  return <div className="db-form-import">
    <textarea ref={area} className="db-form-import-input" aria-label="导入命令" rows={MIN_ROWS} value={text} maxLength={16384} autoComplete="off" spellCheck={false} wrap="soft" placeholder={`导入命令，例如 ${importer.example}`} onChange={event => { setText(event.target.value); setStatus(undefined) }} />
    <button type="button" className="db-form-import-submit" onClick={submit}>解析填入</button>
    <p className={`db-form-import-status${status ? ` is-${status.tone}` : ''}`} role="status" aria-live="polite" title={status?.text}>{status?.text ?? ''}</p>
  </div>
}