import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TemplateMergePanel } from '../../../src/client/workspace/knowledge/merge-panel.tsx'
import { DialogFrame } from '../../../src/client/workspace/parts/overlay/dialog-frame.tsx'

type DialogSize = 'confirm' | 'form' | 'wide' | 'xwide'
type Call = { action: string; body: Record<string, unknown> }

const FEATURES = {
  operation: 'SELECT', tables: ['orders'], columns: ['id', 'amount'], conditionColumns: ['id'],
  joins: [], aggregates: [], groupBy: [], orderBy: [], risk: 'low', parseOk: true,
}

/** 两侧正文在第 3 行制造一处冲突，同时保留可直接另存的相同行。 */
function side(id: string, title: string, condition: string, version: number) {
  return {
    id, title, version, connectionId: 'c1', dialect: 'mysql',
    sql: `select id, amount\nfrom orders\nwhere id = ${condition};\nlimit 10`,
    features: FEATURES, statements: 1, archiveGuard: { sha256: `sha-${id}` },
  }
}

const LEFT = side('t1', '订单汇总', '1', 3)
const RIGHT = side('s1', '订单汇总 副本', '2', 2)

const fixture = {
  calls: [] as Call[],
  events: [] as string[],
  published: null as Record<string, unknown> | null,
  mergedBody: null as Record<string, unknown> | null,
  mergedId: '',
}

const bridge = {
  templates: async (action: string, body: Record<string, unknown>) => {
    fixture.calls.push({ action, body })
    if (action === 'template-merge-preview') return { target: LEFT, sides: [RIGHT], blocked: [] }
    if (action === 'template-merge') {
      fixture.mergedBody = body
      fixture.mergedId = 'merged-9'
      return { id: 'merged-9' }
    }
    if (action === 'template-publish') {
      fixture.published = body
      return { id: 'new-9' }
    }
    return {}
  },
}

const record = (name: string) => { fixture.events.push(name) }

function MergeScene() {
  const [open, setOpen] = useState(true)
  if (!open) return <div className="db-workbench" style={{ height: '100%' }} />
  return <div className="db-workbench" style={{ height: '100%' }}>
    <TemplateMergePanel
      bridge={bridge as never}
      connectionId="c1"
      dialect="mysql"
      schema="app"
      target={{ id: 't1', title: '订单汇总', version: 3 }}
      sources={[{ id: 's1', title: '订单汇总 副本' }]}
      onClose={() => { record('merge-close'); setOpen(false) }}
      onMerged={id => { fixture.mergedId = id; record('merge-merged'); setOpen(false) }}
      onUnmerged={() => { record('merge-unmerged') }}
    />
  </div>
}

function DialogScene({ size }: { size: DialogSize }) {
  const [open, setOpen] = useState(true)
  if (!open) return <div className="db-workbench" style={{ height: '100%' }} />
  return <div className="db-workbench" style={{ height: '100%' }}>
    <DialogFrame
      title="设置"
      context="连接与工作区偏好"
      size={size}
      close={() => { record('dialog-close'); setOpen(false) }}
      footer={<>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={() => record('dialog-confirm')}>确认</button>
        <button type="button" className="db-sql-toolbar-btn" onClick={() => { record('dialog-close'); setOpen(false) }}>取消</button>
      </>}
    >
      <label>名称 <input aria-label="设置名称" defaultValue="local" /></label>
      <p className="db-info-note">设置项仅对当前连接生效。</p>
    </DialogFrame>
  </div>
}

const root = createRoot(document.getElementById('app') as HTMLElement)
let mountSeq = 0
;(window as unknown as { fixture: typeof fixture & Record<string, unknown> }).fixture = Object.assign(fixture, {
  // 每次挂载换 key，避免复用上一次已关闭的场景状态。
  mountMerge: () => root.render(<MergeScene key={`merge-${++mountSeq}`} />),
  mountDialog: (size: DialogSize) => root.render(<DialogScene key={`${size}-${Date.now()}`} size={size} />),
  setDark: (on: boolean) => {
    document.querySelector('.db-workbench')?.classList.toggle('db-dark', on)
  },
})

root.render(<MergeScene />)
