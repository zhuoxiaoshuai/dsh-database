import React, { useMemo, useRef, useState } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button } from '../parts/controls/button.tsx'
import { ConfigEditor, type ConfigEditorHandle } from '../../nacos/config-editor.tsx'
import { diagnoseNacosConfigFormat } from '../../../shared/nacos-config-format.mjs'
import { NACOS_CONFIG_TYPES, nacosConfigValidationNote } from '../../../shared/nacos-config-types.mjs'
import type { TextDiffIssue } from '../parts/controls/editor-diagnostics.ts'

type FormatIssue = TextDiffIssue & { code?: string }

const FORMAT_ORDER = ['json', 'yaml', 'properties', 'xml', 'html', 'text'] as const
const FORMAT_OPTIONS = FORMAT_ORDER.map(type => ({
  type,
  label: NACOS_CONFIG_TYPES.find(item => item.type === type)?.label ?? type.toUpperCase(),
}))

/** 格式校验弹窗：纯前端即时调用 Nacos 对比的共享校验，不发请求、不落盘。 */
export function FormatCheckDialog({ close }: { close(): void }): React.ReactElement {
  const [type, setType] = useState('json')
  const [text, setText] = useState('')
  const editorRef = useRef<ConfigEditorHandle>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const trimmed = text.trim()
  const isText = type === 'text'
  const issues = useMemo<FormatIssue[]>(() => {
    if (isText || !trimmed) return []
    return diagnoseNacosConfigFormat(text, type) as FormatIssue[]
  }, [isText, text, trimmed, type])

  const tone = isText || !trimmed ? 'neutral' : issues.length ? 'error' : 'ok'
  const statusText = isText
    ? nacosConfigValidationNote(type)
    : !trimmed
      ? '输入配置正文后即时校验'
      : issues.length
        ? `发现 ${issues.length} 处格式问题`
        : '格式正确 · 未发现语法或结构问题'

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const last = FORMAT_OPTIONS.length - 1
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? last
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + FORMAT_OPTIONS.length) % FORMAT_OPTIONS.length
    setType(FORMAT_OPTIONS[next].type)
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }

  return <DialogFrame
    title="格式校验"
    className="db-format-check-dialog"
    close={close}
    footer={<>
      <span className={`db-format-check-status is-${tone}`} role="status">
        {tone === 'error' && <CircleAlert size={13} strokeWidth={2} aria-hidden="true" />}
        {tone === 'ok' && <CircleCheck size={13} strokeWidth={2} aria-hidden="true" />}
        {statusText}
      </span>
      <span className="db-format-check-actions">
        <Button variant="text" className="db-format-check-clear" disabled={!text} onClick={() => setText('')}>清空</Button>
        <Button onClick={close}>关闭</Button>
      </span>
    </>}
  >
    <div className="db-format-check">
      <div ref={tabsRef} className="db-format-tabs" role="tablist" aria-label="配置格式">
        {FORMAT_OPTIONS.map((option, index) => {
          const active = option.type === type
          return <button
            key={option.type}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={`db-format-tab${active ? ' is-active' : ''}`}
            onClick={() => setType(option.type)}
            onKeyDown={event => onTabKeyDown(event, index)}
          >{option.label}</button>
        })}
      </div>
      {issues.length > 0 && <div className="db-config-issues" role="alert">
        <strong>格式问题（{issues.length}）</strong>
        {issues.map((issue, index) => <button
          key={`${issue.line}:${issue.column}:${index}`}
          type="button"
          className="db-text-button"
          onClick={() => editorRef.current?.revealIssue(issue)}
        >第 {issue.line} 行，第 {issue.column} 列 · {issue.message}</button>)}
      </div>}
      <div className="db-format-check-editor">
        <ConfigEditor ref={editorRef} value={text} type={type} label="配置正文" issues={issues} onChange={setText} />
      </div>
    </div>
  </DialogFrame>
}