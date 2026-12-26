import React, {useCallback, useEffect, useRef, useState} from 'react'
import {AlertTriangle} from 'lucide-react'
import {subscribeChatSession} from './database-chat.tsx'
import {CompareDialog} from './workspace/parts/layout/compare-dialog.tsx'
import {DialogFrame} from './workspace/parts/overlay/dialog-frame.tsx'
import {ResourceError} from './workspace/parts/feedback/resource-error.tsx'
import {configLanguage} from './nacos/config-editor.tsx'
import {environmentLabel, normalizeEnvironment} from '../shared/workbench.ts'
import type {GrantPendingView} from '../shared/ai-grant.ts'

const POLL_MS = 1000

function envText(value: string): string {
  const key = normalizeEnvironment(value)
  return environmentLabel[key]?.split(' · ')[0] ?? value.toUpperCase()
}

function configTarget(view: NonNullable<GrantPendingView['write']>): string {
  const namespace = view.namespaceId && view.namespaceId !== 'public' ? view.namespaceId : 'public'
  if (view.operation === 'instance') {
    return `${view.group}/${view.serviceName} · ${view.ip}:${view.port}${view.clusterName ? ` · ${view.clusterName}` : ''}（${namespace}）`
  }
  return `${namespace} / ${view.group} / ${view.dataId}`
}

/**
 * 人工即时授权等待器：挂在数据库工作台根节点，按当前数据库助手会话拉取待审条目。
 * 写入弹现有 CompareDialog 展示完整 before/after；脱敏读取弹确认框说明将公开的字段。
 */
export function AiGrantWatcher({visible}: {visible: boolean}): React.ReactElement | null {
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [pending, setPending] = useState<GrantPendingView[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const activeRef = useRef<GrantPendingView | undefined>(undefined)
  const busyRef = useRef(false)

  useEffect(() => subscribeChatSession(setSessionId), [])

  useEffect(() => {
    if (!visible || !sessionId) {
      setPending([])
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const response = await fetch(`/plugins/database/ai-grant/pending?conversationId=${encodeURIComponent(sessionId)}`, {
          credentials: 'same-origin', cache: 'no-store',
        })
        if (!response.ok) throw new Error('pending')
        const payload = await response.json() as {pending?: unknown}
        if (stopped) return
        setPending(Array.isArray(payload.pending) ? payload.pending as GrantPendingView[] : [])
      } catch {
        // 网络或宿主短暂不可用：保留当前弹窗，下一轮重试。
      } finally {
        if (!stopped) timer = setTimeout(() => { void poll() }, POLL_MS)
      }
    }
    void poll()
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer) }
  }, [visible, sessionId])

  const active = pending[0]
  useEffect(() => {
    if (activeRef.current?.id !== active?.id) {
      activeRef.current = active
      setError(undefined)
    }
  }, [active])

  const decide = useCallback(async (entry: GrantPendingView, decision: 'allow' | 'deny'): Promise<void> => {
    if (!sessionId || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch('/plugins/database/ai-grant/decision', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({conversationId: sessionId, id: entry.id, decision}),
      })
      if (!response.ok && response.status !== 404) {
        const payload = await response.json().catch(() => undefined) as {error?: unknown} | undefined
        throw new Error(typeof payload?.error === 'string' ? payload.error : '提交授权结果失败，请重试。')
      }
      setPending(list => list.filter(item => item.id !== entry.id))
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : '提交授权结果失败，请重试。')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [sessionId])

  if (!visible || !active) return null
  const deny = () => { void decide(active, 'deny') }
  const allow = () => { void decide(active, 'allow') }

  if (active.kind === 'nacos-write' && active.write) {
    const write = active.write
    if (write.operation === 'instance') {
      const closing = write.writeKind === 'online' ? '上线' : '下线'
      return <DialogFrame
        title={`允许 AI ${closing}实例？`}
        ariaLabel="Nacos 实例写入授权"
        size="confirm"
        icon={<AlertTriangle/>}
        iconTone="warn"
        context={`${envText(write.environment)} · ${write.connectionName}`}
        close={deny}
        busy={busy}
        footer={<>
          <button type="button" className="db-text-button" disabled={busy} onClick={deny}>拒绝</button>
          <button type="button" className="db-primary" disabled={busy} onClick={allow}>{busy ? '正在授权…' : `允许一次并${closing}`}</button>
        </>}
      >
        {error && <ResourceError message={error}/>}
        <p>目标：{configTarget(write)}</p>
        <p className="db-warning-note">仅对本次操作有效；拒绝或关闭不会下发。</p>
      </DialogFrame>
    }
    const language = write.type || 'text'
    const action = write.writeKind === 'create' ? '新增' : write.writeKind === 'delete' ? '删除' : '修改'
    return <CompareDialog
      title={`AI 请求${action} Nacos 配置`}
      target={`${envText(write.environment)} · ${write.connectionName} · ${configTarget(write)}`}
      before={write.before ?? ''}
      after={write.after ?? ''}
      beforeLabel="变更前"
      afterLabel={write.writeKind === 'delete' ? '删除后' : '变更后'}
      label="配置差异"
      extensions={[configLanguage(write.type || 'text')]}
      extensionKey={language}
      busy={busy}
      autoFocus
      onClose={deny}
      footer={<>
        <button type="button" className="db-text-button" disabled={busy} onClick={deny}>拒绝</button>
        <button type="button" className="db-primary" disabled={busy} onClick={allow}>{busy ? '正在授权…' : `允许一次并${write.writeKind === 'delete' ? '删除' : '发布'}`}</button>
      </>}
    >
      {error && <ResourceError message={error}/>}
      <p className="db-info-note">仅对本次变更有效；允许后按原预览版本核对并立即{write.writeKind === 'delete' ? '删除' : '发布'}，远端或内容有变化会拒绝。</p>
    </CompareDialog>
  }

  if (active.kind === 'nacos-unmask' && active.unmask) {
    const unmask = active.unmask
    const fields = unmask.fields.length ? unmask.fields.join('、') : '整段配置正文'
    return <DialogFrame
      title="允许向 AI 公开配置明文？"
      ariaLabel="Nacos 脱敏授权"
      size="confirm"
      icon={<AlertTriangle/>}
      iconTone="warn"
      context={`${envText(unmask.environment)} · ${unmask.connectionName}`}
      close={deny}
      busy={busy}
      footer={<>
        <button type="button" className="db-text-button" disabled={busy} onClick={deny}>拒绝</button>
        <button type="button" className="db-primary" disabled={busy} onClick={allow}>{busy ? '正在授权…' : '允许本次查看'}</button>
      </>}
    >
      {error && <ResourceError message={error}/>}
      <p>目标：{unmask.resource}{unmask.scope === 'preview' ? '（差异前后明文）' : ''}</p>
      <p>将公开：{fields}</p>
      <p className="db-warning-note">仅本次调用有效；批准后明文会进入模型上下文与会话记录，未批准前 AI 只看到脱敏内容。</p>
    </DialogFrame>
  }

  return null
}