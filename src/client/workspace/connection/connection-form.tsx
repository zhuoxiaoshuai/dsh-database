import {authenticationRequired} from '../../../shared/connection-rules.mjs'
import {submitConnection} from './submit-connection.ts'
import {applyConnectionText} from '../../../shared/connection-text.ts'
import {connectionFailureText, connectionTestSuccess} from '../../../shared/connection-test-text.ts'
import {ConnectionTextInput} from './connection-text-input.tsx'
import {IconButton, Button} from '../parts/controls/button.tsx'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileInput, X } from 'lucide-react'
import { normalizeEnvironment, environmentOptionLabel } from '../../../shared/connection-permission.ts'
import { MAX_REDACTION_RULES, type RedactionAction, type RedactionRule } from '../../../shared/redaction.ts'
import { MAX_TABLE_LOCKS, type TableLock, type TableLockAction } from '../../../shared/sql-locks.ts'
import { MAX_TABLE_NOTES, TABLE_NOTE_MAX_CHARS, type TableNote } from '../../../shared/table-notes.ts'
import type { Connection, SourceConnectionInput, Dialect, WorkspaceBridge } from '../../../shared/workbench.ts'
import { clientModules } from '../../data-sources/registry.ts'
import type {} from './connection-form-types.ts'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import {useWorkbenchConfirm} from '../parts/overlay/confirm.tsx'
import { DialectLogo } from '../shell/dialect-logo.tsx'
import { ResourceHelp } from '../parts/overlay/action-menu.tsx'
import { SearchField } from '../parts/controls/search-field.tsx'
import { groupConnectionTypes, matchesConnectionType } from './connection-groups.ts'
import { REDACTION_ACTION_OPTIONS, redactionRulesForSave, redactionRulesFromSettings } from './redaction-rule-form.ts'
import {
  ConnectionCheck,
  ConnectionChecks,
  ConnectionDialogFooter,
  ConnectionField,
  ConnectionGroup,
  ConnectionSelect,
  useConnectionValueTitles,
} from './connection-form-ui.tsx'
import {
  TABLE_LOCK_ACTION_OPTIONS,
  tableLocksForSave,
  tableLocksFromSettings,
  tableNotesForSave,
  tableNotesFromSettings,
} from './table-rule-form.ts'

export type DiscoveredPrefill = {
  dialect: 'mysql' | 'oracle'
  host: string
  port: number
  database: string
  username: string
  password?: string
  oracleMode?: 'service' | 'sid'
}

export function ConnectionForm({ bridge, editing, folderId, passwordStorage, recentDialects, prefill, onClose, onConnected, onStarted, onImport }: { bridge: WorkspaceBridge; editing?: Connection; folderId?: string; passwordStorage?: boolean; recentDialects?: Dialect[]; prefill?: DiscoveredPrefill; onClose(): void; onConnected(connection: Connection): void; onStarted?(started: import('../../../shared/connection-lifecycle.ts').ConnectionStart & { connection?: Connection; failure?: string; revision?: number; structureRevision?: number }): void; onImport?(): void }) {
  const [step, setStep] = useState<'pick' | 'form'>(editing || prefill ? 'form' : 'pick')
  const [pickSearch, setPickSearch] = useState('')
  const [input, setInput] = useState<SourceConnectionInput>(() => {
    if (prefill && !editing) {
      const created = clientModules.get(prefill.dialect).connection.createInput({ passwordStorage })
      return {
        ...created,
        host: prefill.host,
        port: prefill.port,
        database: prefill.database,
        username: prefill.username,
        password: prefill.password ?? '',
        ...(prefill.dialect === 'oracle' ? { oracleMode: prefill.oracleMode ?? 'service' } : {}),
        redactionRules: [],
        tableLocks: undefined,
        tableNotes: undefined,
      } as SourceConnectionInput
    }
    const created = clientModules.get(editing?.dialect ?? 'mysql').connection.createInput({ passwordStorage, editing })
    // 编辑回填以已保存设置为准：部分数据源的 createInput 不会带出规则，这里统一补齐。
    // 数据锁与表释义是 SQL 专属字段（Kafka 设置里没有），读取时按可选字段收窄。
    const settings = editing?.settings as { tableLocks?: readonly TableLock[]; tableNotes?: readonly TableNote[] } | undefined
    return {
      ...created,
      redactionRules: redactionRulesFromSettings(editing?.settings),
      tableLocks: tableLocksFromSettings(settings),
      tableNotes: tableNotesFromSettings(settings),
    } as SourceConnectionInput
  })
  const [busy, setBusy] = useState<'test' | 'connect'>(), [message, setMessage] = useState(''), [success, setSuccess] = useState(false)
  const [editTick, setEditTick] = useState(0)
  const [dirty, setDirty] = useState(!!prefill)
  const alive = useRef(true), pending = useRef(false)
  const testing = useRef<AbortController>()
  const operationId = useRef<string>()
  const fieldsRef = useRef<HTMLFieldSetElement>(null)
  const [acceptancePending, setAcceptancePending] = useState(false)
  const {confirm,confirmation}=useWorkbenchConfirm()
  useEffect(() => () => { alive.current = false; testing.current?.abort() }, [])
  const patch = (value: Partial<SourceConnectionInput>) => { setDirty(true); setInput(previous => ({ ...previous, ...value } as SourceConnectionInput)); setMessage(''); setSuccess(false); setEditTick(value => value + 1) }
  const requestClose = async () => {
    if (busy === 'connect') return
    testing.current?.abort()
    if(dirty&&!await confirm({title:'放弃连接修改',body:'连接信息尚未保存，确定关闭？',confirmLabel:'放弃修改'}))return
    if(!alive.current||pending.current)return
    onClose()
  }
  const pickDialect = (dialect: Dialect) => {
    // 新建连接不预置数据锁/表释义：undefined 表示未配置，不能写成空数组（空数组表示显式清空）。
    setInput({
      ...clientModules.get(dialect).connection.createInput({ passwordStorage }),
      redactionRules: [],
      tableLocks: undefined,
      tableNotes: undefined,
    } as SourceConnectionInput)
    setStep('form')
  }
  // 已保存密码只在用户没有重填密码时复用：连接参数变化不再要求重输（规范：只有改密码才重输）。
  const reuseSavedPassword = !input.password && !!editing?.hasPassword
  const payload = (): SourceConnectionInput => {
    // 只读由 SIT/UAT/PVT 环境分级承担，连接级只读锁已停用：不再随表单保存。
    const { readOnly: _retired, ...rest } = input
    return {
      ...rest,
      environment: normalizeEnvironment(input.environment),
      useSavedPassword: reuseSavedPassword,
    } as SourceConnectionInput
  }
  const run = async (testOnly: boolean) => {
    if (pending.current) return
    // 保存前统一校验：空列名、非法动作在本地拦下并给出第几条规则的字段错误。
    const rules = redactionRulesForSave(input.redactionRules)
    if (!rules.ok) { setSuccess(false); setMessage(rules.error); return }
    // 数据锁与表释义同样先本地校验；字段本身未配置时保留 undefined，不写入 body。
    const locks = tableLocksForSave(tableLocksInput)
    if (!locks.ok) { setSuccess(false); setMessage(locks.error); return }
    const notes = tableNotesForSave(tableNotesInput)
    if (!notes.ok) { setSuccess(false); setMessage(notes.error); return }
    pending.current = true; setBusy(testOnly ? 'test' : 'connect'); setMessage(''); setSuccess(false)
    try {
      if (testOnly && !bridge.testConnection) throw new Error('连接服务不可用，请重新打开工作台。')
      const body = {
        ...payload(),
        redactionRules: rules.rules,
        ...(tableLocksInput !== undefined ? { tableLocks: locks.locks } : {}),
        ...(tableNotesInput !== undefined ? { tableNotes: notes.notes } : {}),
      } as SourceConnectionInput
      if (testOnly) {
        const result = await bridge.testConnection!(body, editing?.id, (testing.current = new AbortController()).signal)
        if (alive.current) { setSuccess(true); setMessage(connectionTestSuccess(result.version, result.elapsedMs)) }
      } else if (bridge.startConnection) {
        operationId.current ||= crypto.randomUUID()
        const targetFolderId = editing ? undefined : folderId
        const started = await bridge.startConnection(body, operationId.current, editing?.id, targetFolderId)
        operationId.current = undefined; setAcceptancePending(false)
        body.password = ''; body.caPem = ''
        if (alive.current) { setInput(previous => ({ ...previous, password: '', caPem: '' })); onStarted?.(started); onClose() }
      } else {
        const connection = await submitConnection(bridge,body,editing?.id,editing ? undefined : folderId)
        if (!alive.current) return
        setInput(previous => ({ ...previous, password: '' })); onConnected(connection); onClose()
      }
    } catch (error) {
      const unknown = !!(error as {acceptanceUnknown?: boolean})?.acceptanceUnknown
      if (!unknown) operationId.current = undefined
      if (alive.current) {setAcceptancePending(unknown); setMessage(unknown ? '未能确认连接请求是否已接受；再次提交将核对同一个操作，请勿另建重复连接。' : connectionFailureText(error))}
    }
    finally { pending.current = false; testing.current = undefined; if (alive.current) setBusy(undefined) }
  }
  const source = clientModules.get(input.dialect).connection
  const auth=authenticationRequired(input)
  const title = editing ? '编辑连接' : '新建连接'
  const redactionRules = input.redactionRules ?? []
  const changeRedactionRule = (index: number, value: Partial<RedactionRule>) => patch({
    redactionRules: redactionRules.map((rule, current) => current === index ? { ...rule, ...value } : rule),
  })
  const addRedactionRule = () => {
    if (redactionRules.length >= MAX_REDACTION_RULES) return
    patch({ redactionRules: [...redactionRules, { column: '', action: 'mask' }] })
  }
  const removeRedactionRule = (index: number) => patch({ redactionRules: redactionRules.filter((_, current) => current !== index) })
  // SQL 专属字段：Kafka 输入不含数据锁/表释义，读取时按可选字段收窄。
  const tableLocksInput = (input as { tableLocks?: TableLock[] }).tableLocks
  const tableNotesInput = (input as { tableNotes?: TableNote[] }).tableNotes
  const tableLocks = tableLocksInput ?? []
  const tableNotes = tableNotesInput ?? []
  const sqlFamily = clientModules.get(input.dialect).descriptor.family === 'sql'
  const changeTableLock = (index: number, value: Partial<TableLock>) => patch({
    tableLocks: tableLocks.map((lock, current) => current === index ? { ...lock, ...value } : lock),
  })
  const addTableLock = () => {
    if (tableLocks.length >= MAX_TABLE_LOCKS) return
    patch({ tableLocks: [...tableLocks, { table: '', action: 'readonly' }] })
  }
  const removeTableLock = (index: number) => patch({ tableLocks: tableLocks.filter((_, current) => current !== index) })
  const changeTableNote = (index: number, value: Partial<TableNote>) => patch({
    tableNotes: tableNotes.map((note, current) => current === index ? { ...note, ...value } : note),
  })
  const addTableNote = () => {
    if (tableNotes.length >= MAX_TABLE_NOTES) return
    patch({ tableNotes: [...tableNotes, { table: '', summary: '' }] })
  }
  const removeTableNote = (index: number) => patch({ tableNotes: tableNotes.filter((_, current) => current !== index) })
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
  // 折叠区标题只汇报已配置的条数：默认收起也必须让人知道里面动过什么。
  const advancedBadge = [
    redactionRules.length ? `敏感列 ${redactionRules.length}` : '',
    sqlFamily && tableLocks.length ? `数据锁 ${tableLocks.length}` : '',
    sqlFamily && tableNotes.length ? `表释义 ${tableNotes.length}` : '',
  ].filter(Boolean).join(' · ')
  const showCredentials = source.showCredentials(input)
  const endpoint = source.endpoint?.(input, patch, editing)
  const fields = source.fields?.(input, patch, editing, bridge)
  const flags = source.flags?.(input, patch, editing)
  const afterFlags = source.afterFlags?.(input, patch, editing)
  useConnectionValueTitles(fieldsRef, input)
  return <><DialogFrame title={title} ariaLabel={editing?'编辑数据库连接':'新建数据库连接'} close={()=>void requestClose()} closeLabel="关闭连接窗口" lead={step==='form'&&!editing?<IconButton label="返回选择连接类型" onClick={()=>setStep('pick')}><ChevronLeft size={14}/></IconButton>:undefined} badge={step==='form'?source.displayName:undefined} titleExtra={step==='form'&&source.help?<ResourceHelp label={source.help.label}>{source.help.text}</ResourceHelp>:undefined} busy={!!busy} className={`db-connection-dialog${step==='pick'&&!editing?' is-picking':''}`} onInvalidCapture={event=>{const details=(event.target as HTMLElement).closest('details');if(details)details.open=true}} onSubmit={event=>{event.preventDefault();if(step==='form')void run(false)}} band={step==='form'&&source.importText?<ConnectionTextInput key={input.dialect} importer={source.importText} resetSignal={editTick} apply={r=>{const next=applyConnectionText(input,source.createInput({passwordStorage}),r);setInput({...next,redactionRules:input.redactionRules??[]});setDirty(true);setMessage('');setSuccess(false)}}/>:undefined} footer={step==='pick'?<Button className="db-dialog-pick-cancel" onClick={()=>void requestClose()}>取消</Button>:<ConnectionDialogFooter busy={busy} message={message} success={success} editing={!!editing} onTest={event=>{if(event.currentTarget.form?.reportValidity())void run(true)}} onCancel={()=>void requestClose()} />}>
    {step === 'pick' && !editing && <div className="db-connection-pick">
      <div className="db-connection-pick-layout">
        <aside className="db-connection-pick-side" aria-label="连接类型">
          {pickGroups.map(group => <div key={group.id} className="db-connection-pick-side-group">
            <p className="db-connection-pick-group-title">{group.title}</p>
            {group.dialects.map(pickItem)}
          </div>)}
          {!pickQuery && onImport && <button type="button" className="db-connection-pick-item db-connection-pick-import" onClick={onImport}>
            <FileInput size={14} />
            <span>从其它数据源导入</span>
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

    {step === 'form' && <fieldset ref={fieldsRef} disabled={!!busy || acceptancePending} className="db-connection-fields">
      <section className="db-form-card">
        <div className="db-form-grid">
          <ConnectionGroup>
            <ConnectionField label="连接名称" optional><input value={input.name} maxLength={80} onChange={event => patch({ name: event.target.value })} placeholder="留空自动生成" /></ConnectionField>
            <ConnectionField label="权限" help={{ label: '权限说明', text: source.permissionNote }}>
              <ConnectionSelect aria-label="权限" value={normalizeEnvironment(input.environment)} onChange={event => patch({ environment: event.target.value as SourceConnectionInput['environment'] })}>
                <option value="unset">{environmentOptionLabel.unset}</option>
                <option value="sit">{environmentOptionLabel.sit}</option>
                <option value="uat">{environmentOptionLabel.uat}</option>
                <option value="pvt">{environmentOptionLabel.pvt}</option>
              </ConnectionSelect>
            </ConnectionField>
            {endpoint}
            {fields}
          </ConnectionGroup>
          {(showCredentials || flags || afterFlags) && <ConnectionGroup className="db-form-credentials">
            {showCredentials && <>
              <ConnectionField label="用户名" optional={!auth.username}><input required={!!auth.username} value={input.username} maxLength={128} onChange={event => patch({ username: event.target.value })} autoComplete="off" /></ConnectionField>
              <ConnectionField label="密码" optional={!auth.password}><input type="password" value={input.password} maxLength={4096} required={!!auth.password && !reuseSavedPassword} onChange={event => patch({ password: event.target.value })} autoComplete="new-password" placeholder={reuseSavedPassword ? '留空使用已保存密码' : '输入密码'} /></ConnectionField>
            </>}
            {(showCredentials || flags) && <ConnectionChecks hasFlags={!!flags}>
              {flags}
              {showCredentials && <span className="db-form-checks-pair">
                <ConnectionCheck label="记住密码" checked={!!input.rememberPassword} disabled={passwordStorage === false} onChange={checked => patch({ rememberPassword: checked })} />
                {passwordStorage !== false && <ResourceHelp label="密码保存说明">密码仅保存在本机，只对当前用户可用。修改其它连接参数仍沿用已保存密码，只有重填密码才会更新。</ResourceHelp>}
              </span>}
            </ConnectionChecks>}
            {afterFlags}
          </ConnectionGroup>}
        </div>
      </section>
      <details className="db-form-details">
        <summary className="db-form-details-summary"><span className="db-form-details-chevron" aria-hidden="true"><ChevronRight size={14} /></span><span>高级设置</span>{advancedBadge && <span className="db-form-details-badge">{advancedBadge}</span>}</summary>
        <div className="db-form-details-body">
          {source.advanced && <section className="db-form-detail-block">
            <h4 className="db-form-section-title">连接选项</h4>
            <div className="db-form-grid">{source.advanced(input, patch, editing)}</div>
          </section>}
          <section className="db-form-detail-block">
            <h4 className="db-form-section-title">敏感列<ResourceHelp label="敏感列说明">AI 读取结果时按规则处理列：掩码替换为固定标记，省略直接删列，允许按原样返回。密码、Token 等内置敏感列始终掩码。</ResourceHelp></h4>
            {redactionRules.map((rule, index) => <div className="db-form-rule" key={index}>
              <div className="db-form-grid db-form-grid-rule">
                <ConnectionField label="列名"><input value={rule.column} maxLength={128} onChange={event => changeRedactionRule(index, { column: event.target.value })} placeholder="例如 amount" /></ConnectionField>
                <ConnectionField label="表" optional><input value={rule.table ?? ''} maxLength={128} onChange={event => changeRedactionRule(index, { table: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有表" /></ConnectionField>
                <ConnectionField label="Schema" optional><input value={rule.schema ?? ''} maxLength={128} onChange={event => changeRedactionRule(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></ConnectionField>
                <ConnectionField label="动作"><ConnectionSelect value={rule.action} onChange={event => changeRedactionRule(index, { action: event.target.value as RedactionAction })}>
                  {REDACTION_ACTION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </ConnectionSelect></ConnectionField>
              </div>
              <IconButton label={`移除第 ${index + 1} 条敏感列`} onClick={() => removeRedactionRule(index)}><X size={14} /></IconButton>
            </div>)}
            <div className="db-form-detail-actions">
              {redactionRules.length === 0 && <p className="db-form-empty">未配置规则，AI 结果按原样返回。</p>}
              <Button className="db-form-add" disabled={redactionRules.length >= MAX_REDACTION_RULES} onClick={addRedactionRule}>添加敏感列</Button>
              {redactionRules.length > 0 && <small className="db-form-count">{redactionRules.length} / {MAX_REDACTION_RULES} 条</small>}
            </div>
          </section>
          {sqlFamily && <>
            <section className="db-form-detail-block">
              <h4 className="db-form-section-title">数据锁<ResourceHelp label="数据锁说明">AI 对该表的访问限制；只读=AI 可读不可写，禁止访问=AI 读写都拒绝；仅约束 AI，人工 SQL 与网格维护不受影响。</ResourceHelp></h4>
              {tableLocks.map((lock, index) => <div className="db-form-rule" key={index}>
                <div className="db-form-grid db-form-grid-rule is-3">
                  <ConnectionField label="表名"><input value={lock.table} maxLength={128} onChange={event => changeTableLock(index, { table: event.target.value })} placeholder="例如 orders" /></ConnectionField>
                  <ConnectionField label="Schema" optional><input value={lock.schema ?? ''} maxLength={128} onChange={event => changeTableLock(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></ConnectionField>
                  <ConnectionField label="动作"><ConnectionSelect value={lock.action} onChange={event => changeTableLock(index, { action: event.target.value as TableLockAction })}>
                    {TABLE_LOCK_ACTION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </ConnectionSelect></ConnectionField>
                </div>
                <IconButton label={`移除第 ${index + 1} 条数据锁`} onClick={() => removeTableLock(index)}><X size={14} /></IconButton>
              </div>)}
              <div className="db-form-detail-actions">
                {tableLocks.length === 0 && <p className="db-form-empty">未配置数据锁，AI 按环境分级访问。</p>}
                <Button className="db-form-add" disabled={tableLocks.length >= MAX_TABLE_LOCKS} onClick={addTableLock}>添加数据锁</Button>
                {tableLocks.length > 0 && <small className="db-form-count">{tableLocks.length} / {MAX_TABLE_LOCKS}</small>}
              </div>
            </section>
            <section className="db-form-detail-block">
              <h4 className="db-form-section-title">表释义<ResourceHelp label="表释义说明">给 AI 的表级业务含义；仅在 db_describe / db_list 回执里返回，不参与权限判定。</ResourceHelp></h4>
              {tableNotes.map((note, index) => <div className="db-form-rule" key={index}>
                <div className="db-form-grid db-form-grid-rule is-note">
                  <ConnectionField label="表名"><input value={note.table} maxLength={128} onChange={event => changeTableNote(index, { table: event.target.value })} placeholder="例如 orders" /></ConnectionField>
                  <ConnectionField label="Schema" optional><input value={note.schema ?? ''} maxLength={128} onChange={event => changeTableNote(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></ConnectionField>
                  <ConnectionField label="释义" count={`${note.summary.length} / ${TABLE_NOTE_MAX_CHARS}`}><input value={note.summary} maxLength={TABLE_NOTE_MAX_CHARS} onChange={event => changeTableNote(index, { summary: event.target.value })} placeholder="例如 订单主表，一行一个订单" /></ConnectionField>
                </div>
                <IconButton label={`移除第 ${index + 1} 条表释义`} onClick={() => removeTableNote(index)}><X size={14} /></IconButton>
              </div>)}
              <div className="db-form-detail-actions">
                {tableNotes.length === 0 && <p className="db-form-empty">未配置表释义，AI 按表名与列名推断。</p>}
                <Button className="db-form-add" disabled={tableNotes.length >= MAX_TABLE_NOTES} onClick={addTableNote}>添加表释义</Button>
                {tableNotes.length > 0 && <small className="db-form-count">{tableNotes.length} / {MAX_TABLE_NOTES}</small>}
              </div>
            </section>
          </>}
        </div>
      </details>
    </fieldset>}
  </DialogFrame>{confirmation}</>
}