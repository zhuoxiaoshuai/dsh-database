import {ResourceError} from './workspace/parts/feedback/resource-error.tsx'
import React from 'react'
import {DialogFrame} from './workspace/parts/overlay/dialog-frame.tsx'
import {Button} from './workspace/parts/controls/button.tsx'

export function ConfirmWriteDialog({
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  busy?: boolean
  error?: string
  onCancel(): void
  onConfirm(): void
}): React.ReactElement {
  return <DialogFrame title="确认提交" size="confirm" close={onCancel} busy={busy} footer={<><Button disabled={busy} onClick={onCancel}>取消</Button><Button variant="primary" disabled={busy} onClick={onConfirm}>{busy ? '正在提交…' : '提交修改'}</Button></>}>{error && <ResourceError message={error}/>}</DialogFrame>
}
