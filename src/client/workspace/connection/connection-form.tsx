import {authenticationRequired} from '../../../shared/connection-rules.mjs'
import {submitConnection} from './submit-connection.ts'
import {reusableLogin} from '../../../shared/connection-login.ts'
import {applyConnectionText} from '../../../shared/connection-text.ts'
import {ConnectionTextInput} from './connection-text-input.tsx'
import {FormField} from '../parts/controls/form-field.tsx'
import {IconButton, Button} from '../parts/controls/button.tsx'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Database, FileInput } from 'lucide-react'
import { normalizeEnvironment, environmentLabel } from '../../../shared/connection-permission.ts'
import type { Connection, SourceConnectionInput, Dialect, WorkspaceBridge } from '../../../shared/workbench.ts'
import { clientModules } from '../../data-sources/registry.ts'
import type {} from './connection-form-types.ts'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import {useWorkbenchConfirm} from '../parts/overlay/confirm.tsx'
import { DialectLogo } from '../shell/dialect-logo.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { ResourceHelp } from '../parts/overlay/action-menu.tsx'
import { SearchField } from '../parts/controls/search-field.tsx'
import { groupConnectionTypes, matchesConnectionType } from './connection-groups.ts'

export function ConnectionForm({ bridge, editing, passwordStorage, recentDialects, onClose, onConnected, onStarted, onImport }: { bridge: WorkspaceBridge; editing?: Connection; passwordStorage?: boolean; recentDialects?: Dialect[]; onClose(): void; onConnected(connection: Connection): void; onStarted?(started: import('../../../shared/connection-lifecycle.ts').ConnectionStart & { connection?: Connection; failure?: string; revision?: number; structureRevision?: number }): void; onImport?(): void }) {
  const [step, setStep] = useState<'pick' | 'form'>(editing ? 'form' : 'pick')
  const [pickSearch, setPickSearch] = useState('')
  const [input, setInput] = useState<SourceConnectionInput>(() => clientModules.get(editing?.dialect ?? 'mysql').connection.createInput({ passwordStorage, editing }))
  const [busy, setBusy] = useState<'test' | 'connect'>(), [message, setMessage] = useState(''), [success, setSuccess] = useState(false)
  const [dirty, setDirty] = useState(false)
  const alive = useRef(true), pending = useRef(false)
  const testing = useRef<AbortController>()
  const operationId = useRef<string>()
  const [acceptancePending, setAcceptancePending] = useState(false)
  const {confirm,confirmation}=useWorkbenchConfirm()
  useEffect(() => () => { alive.current = false; testing.current?.abort() }, [])
  const patch = (value: Partial<SourceConnectionInput>) => { setDirty(true); setInput(previous => ({ ...previous, ...value } as SourceConnectionInput)); setMessage(''); setSuccess(false) }
  const requestClose = async () => {
    if (busy === 'connect') return
    testing.current?.abort()
    if(dirty&&!await confirm({title:'放弃连接修改',body:'连接信息尚未保存，确定关闭？',confirmLabel:'放弃修改'}))return
    if(!alive.current||pending.current)return
    onClose()
  }
  const pickDialect = (dialect: Dialect) => {
    setInput(clientModules.get(dialect).connection.createInput({ passwordStorage }))
    setStep('form')
  }
  const payload = (): SourceConnectionInput => ({
    ...input,
    environment: normalizeEnvironment(input.environment),
    useSavedPassword: !input.password && !!editing?.hasPassword && reusableLogin(editing.settings,input) && !(editing.hasCa && input.resetSavedCa),
  } as SourceConnectionInput)
  const run = async (testOnly: boolean) => {
    if (pending.current) return
    pending.current = true; setBusy(testOnly ? 'test' : 'connect'); setMessage(''); setSuccess(false)
    try {
      if (testOnly && !bridge.testConnection) throw new Error('连接服务不可用，请重新打开工作台。')
      const body = payload()
      if (testOnly) {
        const result = await bridge.testConnection!(body, editing?.id, (testing.current = new AbortController()).signal)
        if (alive.current) { setSuccess(true); setMessage(`连接测试成功 · ${clientModules.get(input.dialect).connection.displayName} ${result.version} · ${result.elapsedMs} ms。${editing ? '原连接尚未修改。' : '尚未添加到连接列表。'}`) }
      } else if (bridge.startConnection) {
        operationId.current ||= crypto.randomUUID()
        const started = await bridge.startConnection(body, operationId.current, editing?.id)
        operationId.current = undefined; setAcceptancePending(false)
        body.password = ''; body.caPem = ''
        if (alive.current) { setInput(previous => ({ ...previous, password: '', caPem: '' })); onStarted?.(started); onClose() }
      } else {
        const connection = await submitConnection(bridge,body,editing?.id)
        if (!alive.current) return
        setInput(previous => ({ ...previous, password: '' })); onConnected(connection); onClose()
      }
    } catch (error) {
      const unknown = !!(error as {acceptanceUnknown?: boolean})?.acceptanceUnknown
      if (!unknown) operationId.current = undefined
      if (alive.current) {setAcceptancePending(unknown); setMessage(unknown ? '未能确认连接请求是否已接受；再次提交将核对同一个操作，请勿另建重复连接。' : error instanceof Error ? error.message : '连接失败，请检查连接信息。')}
    }
    finally { pending.current = false; testing.current = undefined; if (alive.current) setBusy(undefined) }
  }
  const source = clientModules.get(input.dialect).connection
  const auth=authenticationRequired(input)
  const title = editing ? '编辑连接' : '新建连接'
  // 选择页：左侧按分组列出全部类型，右侧同源展示分块卡片；搜索只过滤当前列表。
  const pickQuery = pickSearch.trim().toLowerCase()
  const matchesPick = (dialect: Dialect) => matchesConnectionType(pickSearch, clientModules.get(dialect).connection.displayName, String(dialect))
  const recent = [...new Set(recentDialects ?? [])].filter(dialect => clientModules.ids().includes(dialect))
  const pickGroups = groupConnectionTypes(clientModules.ids(), dialect => clientModules.get(dialect).descriptor.family, matchesPick)
  const pickItem = (dialect: Dialect) => <button key={dialect} type="button" className="db-connection-pick-item" title={clientModules.get(dialect).connection.displayName} onClick={() => pickDialect(dialect)}>
    <span className="db-connection-pick-item-icon"><DialectLogo dialect={dialect} /></span>
    <span>{clientModules.get(dialect).connection.displayName}</span>
  </button>
  const pickCard = (dialect: Dialect) => <button key={dialect} type="button" className="db-connection-pick-card" onClick={() => pickDialect(dialect)}>
    <span className="db-connection-pick-card-icon"><DialectLogo dialect={dialect} /></span>
    <strong>{clientModules.get(dialect).connection.displayName}</strong>
  </button>
  return <><DialogFrame title={title} ariaLabel={editing?'编辑数据库连接':'新建数据库连接'} close={()=>void requestClose()} closeLabel="关闭连接窗口" lead={step==='form'&&!editing?<IconButton label="返回选择连接类型" onClick={()=>setStep('pick')}><ChevronLeft size={16}/></IconButton>:undefined} badge={step==='form'?source.displayName:undefined} busy={!!busy} className={`db-connection-dialog${step==='pick'&&!editing?' is-picking':''}`} onInvalidCapture={event=>{const details=(event.target as HTMLElement).closest('details');if(details)details.open=true}} onSubmit={event=>{event.preventDefault();if(step==='form')void run(false)}} footer={step==='pick'?<Button onClick={requestClose}>取消</Button>:<div className="db-dialog-foot">
      <div className="db-dialog-foot-main"><Button className="db-dialog-test" disabled={!!busy} onClick={event => { if (event.currentTarget.form?.reportValidity()) void run(true) }}>{busy === 'test' ? '测试中…' : '测试连接'}</Button></div>
      <div className="db-dialog-foot-actions"><Button onClick={requestClose}>取消</Button><Button variant="primary" type="submit" disabled={!!busy}><Database size={14} />{busy === 'connect' ? (editing ? '保存中…' : '连接中…') : (editing ? '保存并重连' : '连接')}</Button></div>
    </div>}>
    {step === 'pick' && !editing && <div className="db-connection-pick">
      <div className="db-connection-pick-layout">
        <aside className="db-connection-pick-side" aria-label="连接类型">
          {!pickQuery && recent.length > 0 && <div className="db-connection-pick-side-group">
            <p className="db-connection-pick-group-title">最近使用</p>
            {recent.map(pickItem)}
          </div>}
          {pickGroups.map(group => <div key={group.id} className="db-connection-pick-side-group">
            <p className="db-connection-pick-group-title">{group.title}</p>
            {group.dialects.map(pickItem)}
          </div>)}
          {!pickQuery && onImport && <button type="button" className="db-connection-pick-item db-connection-pick-import" onClick={onImport}>
            <FileInput size={14} />
            <span>从 Navicat 导入</span>
          </button>}
        </aside>
        <div className="db-connection-pick-main">
          <div className="db-connection-pick-toolbar">
            <p className="db-connection-pick-title">选择一个连接类型</p>
            <div className="db-connection-pick-search">
              <SearchField label="搜索连接类型" placeholder="搜索连接类型" value={pickSearch} onChange={setPickSearch} clearLabel="清空搜索" />
            </div>
          </div>
          {pickGroups.length === 0 ? <p className="db-muted db-connection-pick-empty">没有匹配的连接类型。</p> : <>
            {!pickQuery && recent.length > 0 && <section className="db-connection-pick-block">
              <h3>最近使用过的</h3>
              <div className="db-connection-pick-grid">{recent.map(pickCard)}</div>
            </section>}
            {pickGroups.map(group => <section key={group.id} className="db-connection-pick-block">
              <h3>{group.title}</h3>
              <div className="db-connection-pick-grid">{group.dialects.map(pickCard)}</div>
            </section>)}
          </>}
        </div>
      </div>
    </div>}

    {step === 'form' && <>
      <div className="db-connection-fields-scroll"><fieldset disabled={!!busy || acceptancePending} className="db-connection-fields">
        <section className="db-form-card">
          <h3 className="db-form-section-title">基本信息</h3>
          <FormField label="连接名称 · 可选"><input value={input.name} maxLength={80} onChange={event => patch({ name: event.target.value })} placeholder="留空自动生成" /></FormField>
          {source.importText && <ConnectionTextInput key={input.dialect} importer={source.importText} apply={r=>{const next=applyConnectionText(input,source.createInput({passwordStorage}),r);setInput(next);setDirty(true);setMessage('');setSuccess(false)}}/>}
          {source.fields(input, patch, editing)}
        </section>
        {source.showCredentials(input) && <section className="db-form-card">
          <h3 className="db-form-section-title">认证</h3>
          <div className="db-form-row"><label className="db-form-label">用户名{!auth.username && ' · 可选'}<input required={!!auth.username} value={input.username} maxLength={128} onChange={event => patch({ username: event.target.value })} autoComplete="off" /></label><label className="db-form-label">密码{!auth.password && ' · 可选'}<input type="password" value={input.password} maxLength={4096} required={!!auth.password && !(editing?.hasPassword && reusableLogin(editing.settings,input) && !(editing.hasCa && input.resetSavedCa))} onChange={event => patch({ password: event.target.value })} autoComplete="new-password" placeholder={editing?.hasPassword && reusableLogin(editing.settings,input) && !(editing.hasCa && input.resetSavedCa) ? '留空使用已保存密码' : '输入密码'} /></label></div>
        </section>}
        <section className="db-form-card">
          <h3 className="db-form-section-title">环境与权限</h3>
          <label className="db-form-label">权限<select value={normalizeEnvironment(input.environment)} onChange={event => patch({ environment: event.target.value as SourceConnectionInput['environment'] })}><option value="unset">{environmentLabel.unset}（请显式选择可写环境）</option><option value="sit">{environmentLabel.sit}</option><option value="uat">{environmentLabel.uat}</option><option value="pvt">{environmentLabel.pvt}</option></select></label>
          <p className="db-muted db-connection-permission-note">{source.permissionNote}</p>
          <div className="db-remember-row"><label className="db-remember"><input type="checkbox" checked={!!input.rememberPassword} disabled={passwordStorage === false} onChange={event => patch({ rememberPassword: event.target.checked })} />记住密码{passwordStorage === false && <small>当前环境无法加密保存密码</small>}</label><ResourceHelp label="密码保存说明">用当前 Windows 账户加密保存，仅本机当前用户可解密。{editing?.hasPassword && '已保存密码，留空则继续使用。'}</ResourceHelp></div>
        </section>
      </fieldset></div>
      {message && (success ? <p className="db-connection-success" role="status">{message}</p> : <ResourceError message={message}/>)}

    </>}
  </DialogFrame>{confirmation}</>
}
