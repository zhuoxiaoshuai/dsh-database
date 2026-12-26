import { useEffect, type MouseEvent, type ReactNode, type RefObject, type SelectHTMLAttributes } from 'react'
import { ChevronDown, Database } from 'lucide-react'
import { Button } from '../parts/controls/button.tsx'
import { ResourceHelp } from '../parts/overlay/action-menu.tsx'

/** 连接表单字段标签行的唯一外壳：18px 标签行 + 可选后缀 / 计数 / `?` + 控件。 */
export function ConnectionField({ label, optional = false, help, count, className = '', footer, children }: {
  label: ReactNode
  optional?: boolean
  help?: { label: string; text: ReactNode }
  count?: ReactNode
  className?: string
  footer?: ReactNode
  children: ReactNode
}) {
  return <label className={`db-form-label db-form-field ${className}`.trim()}>
    <span className="db-form-label-line">
      <span className="db-form-label-name">{label}{optional && <span className="db-form-label-optional"> · 可选</span>}</span>
      {count !== undefined && <span className="db-form-count">{count}</span>}
      {help && <ResourceHelp label={help.label}>{help.text}</ResourceHelp>}
    </span>
    {children}
    {footer}
  </label>
}

/** 下拉字段的统一外壳：原生 select + 自绘 14px 箭头（对齐原型 v5；表单内不再各处手写 chevron）。 */
export function ConnectionSelect({ className = '', children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="db-form-select-wrap">
    <select className={className || undefined} {...props}>{children}</select>
    <ChevronDown className="db-form-select-chevron" size={14} strokeWidth={1.8} aria-hidden="true" />
  </span>
}

/** 12 列网格里的一段（连接目标 / 身份凭据），两段之间由 `.db-form-credentials` 发丝线分隔。 */
export function ConnectionGroup({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`db-form-group ${className}`.trim()}>{children}</div>
}

/** 开关项：label 包住 checkbox，命中区保持 ≥24px。 */
export function ConnectionCheck({ label, checked, disabled, onChange }: {
  label: ReactNode
  checked: boolean
  disabled?: boolean
  onChange(checked: boolean): void
}) {
  return <label className="db-form-check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    {label}
  </label>
}

/** 开关组；方言额外 flags 存在时占整行自然换行，仅「记住密码」时落在密码列下方。 */
export function ConnectionChecks({ hasFlags = false, children }: { hasFlags?: boolean; children: ReactNode }) {
  return <div className={`db-form-checks${hasFlags ? ' has-flags' : ''}`}>{children}</div>
}

/** 底栏测试结果：6px 状态点 + 单行省略 + title 全文。 */
export function ConnectionTestResult({ message, success }: { message: string; success: boolean }) {
  if (!message) return null
  return <p className={`db-connection-result ${success ? 'db-connection-success' : 'db-connection-error'}`} role={success ? 'status' : 'alert'} title={message}>
    <span className="db-connection-dot" aria-hidden="true" />
    <span className="db-connection-result-text">{message}</span>
  </p>
}

/** 表单底栏：安静文字测试键 + 结果 + 取消 / 唯一实心主按钮。 */
export function ConnectionDialogFooter({ busy, message, success, editing, onTest, onCancel }: {
  busy?: 'test' | 'connect'
  message: string
  success: boolean
  editing?: boolean
  onTest(event: MouseEvent<HTMLButtonElement>): void
  onCancel(): void
}) {
  return <div className="db-dialog-foot">
    <div className="db-dialog-foot-main">
      <Button className="db-dialog-test" disabled={!!busy} onClick={onTest}>{busy === 'test' ? '测试中…' : '测试连接'}</Button>
      <ConnectionTestResult message={message} success={success} />
    </div>
    <div className="db-dialog-foot-actions">
      <Button className="db-dialog-cancel" onClick={onCancel}>取消</Button>
      <Button className="db-dialog-submit" variant="primary" type="submit" disabled={!!busy}>
        <Database size={14} />
        {busy === 'connect' ? (editing ? '保存中…' : '连接中…') : (editing ? '保存并重连' : '连接')}
      </Button>
    </div>
  </div>
}

/**
 * 长值 `title` 全值提示：文本 / 数字输入与下拉框同步当前值，密码、复选框与 textarea 排除。
 * 每次表单值变化（含导入、回填、方言切换）都刷新，不把说明文案写进正文。
 */
export function useConnectionValueTitles(rootRef: RefObject<HTMLElement | null>, value: unknown) {
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    for (const control of Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select'))) {
      if (control instanceof HTMLInputElement && ['password', 'checkbox', 'radio', 'file', 'hidden'].includes(control.type)) {
        control.removeAttribute('title')
        continue
      }
      const text = control instanceof HTMLSelectElement
        ? control.selectedOptions[0]?.textContent?.trim() ?? ''
        : control.value
      if (text) control.title = text
      else control.removeAttribute('title')
    }
  }, [rootRef, value])
}