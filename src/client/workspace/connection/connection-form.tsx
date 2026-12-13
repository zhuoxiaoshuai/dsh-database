import {authenticationRequired} from '../../../shared/connection-rules.mjs'
import {submitConnection} from './submit-connection.ts'
import {applyConnectionText} from '../../../shared/connection-text.ts'
import {connectionFailureText, connectionTestSuccess} from '../../../shared/connection-test-text.ts'
import {ConnectionTextInput} from './connection-text-input.tsx'
import {IconButton, Button} from '../parts/controls/button.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, Database, FileInput, WandSparkles, X } from 'lucide-react'
import { NacosDiscoveryDialog, type DiscoveredDatasource } from './connection-form-nacos-discovery.tsx'
import { normalizeEnvironment, environmentLabel } from '../../../shared/connection-permission.ts'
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
  TABLE_LOCK_ACTION_OPTIONS,
  tableLocksForSave,
  tableLocksFromSettings,
  tableNotesForSave,
  tableNotesFromSettings,
} from './table-rule-form.ts'

/** 标签文字 + 问号：字段说明只进浮层，正文不占行高（见 docs/connection-form-spec.md）。 */
function FieldLabelText({text, label, help}: {text: ReactNode; label: string; help: ReactNode}) {
  return <span className="db-form-label-text">{text}<ResourceHelp label={label}>{help}</ResourceHelp></span>
}

export function ConnectionForm({ bridge, editing, passwordStorage, recentDialects, onClose, onConnected, onStarted, onImport }: { bridge: WorkspaceBridge; editing?: Connection; passwordStorage?: boolean; recentDialects?: Dialect[]; onClose(): void; onConnected(connection: Connection): void; onStarted?(started: import('../../../shared/connection-lifecycle.ts').ConnectionStart & { connection?: Connection; failure?: string; revision?: number; structureRevision?: number }): void; onImport?(): void }) {
  const [step, setStep] = useState<'pick' | 'form'>(editing ? 'form' : 'pick')
  const [pickSearch, setPickSearch] = useState('')
  const [input, setInput] = useState<SourceConnectionInput>(() => {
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
  const [discovering, setDiscovering] = useState(false)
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
    // 新建连接不预置数据锁/表释义：undefined 表示未配置，不能写成空数组（空数组表示显式清空）。
    setInput({
      ...clientModules.get(dialect).connection.createInput({ passwordStorage }),
      redactionRules: [],
      tableLocks: undefined,
      tableNotes: undefined,
    } as SourceConnectionInput)
    setStep('form')
  }
  // 发现结果只做预填：按引擎重建一份空白输入，主机/账号/密码取自配置，不触发保存/连接/测试。
  const applyDiscovered = (source: DiscoveredDatasource) => {
    const created = clientModules.get(source.engine).connection.createInput({ passwordStorage })
    setInput({
      ...created,
      host: source.host,
      port: source.port,
      database: source.database,
      username: source.username,
      password: source.password ?? '',
      redactionRules: [],
      tableLocks: undefined,
      tableNotes: undefined,
    } as SourceConnectionInput)
    setStep('form'); setDirty(true); setMessage(''); setSuccess(false); setDiscovering(false)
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
  return <><DialogFrame title={title} ariaLabel={editing?'编辑数据库连接':'新建数据库连接'} close={()=>void requestClose()} closeLabel="关闭连接窗口" lead={step==='form'&&!editing?<IconButton label="返回选择连接类型" onClick={()=>setStep('pick')}><ChevronLeft size={16}/></IconButton>:undefined} badge={step==='form'?source.displayName:undefined} busy={!!busy} className={`db-connection-dialog${step==='pick'&&!editing?' is-picking':''}`} onInvalidCapture={event=>{const details=(event.target as HTMLElement).closest('details');if(details)details.open=true}} onSubmit={event=>{event.preventDefault();if(step==='form')void run(false)}} footer={step==='pick'?<Button onClick={requestClose}>取消</Button>:<div className="db-dialog-foot">
      <div className="db-dialog-foot-main"><Button className="db-dialog-test" disabled={!!busy} onClick={event => { if (event.currentTarget.form?.reportValidity()) void run(true) }}>{busy === 'test' ? '测试中…' : '测试连接'}</Button>
        {message && (success
          ? <p className="db-connection-success db-connection-result" role="status" title={message}>{message}</p>
          : <p className="db-connection-result db-connection-error" role="alert" title={message}>{message}</p>)}
      </div>
      <div className="db-dialog-foot-actions"><Button onClick={requestClose}>取消</Button><Button variant="primary" type="submit" disabled={!!busy}><Database size={14} />{busy === 'connect' ? (editing ? '保存中…' : '连接中…') : (editing ? '保存并重连' : '连接')}</Button></div>
    </div>}>
    {step === 'pick' && !editing && <div className="db-connection-pick">
      <div className="db-connection-pick-layout">
        <aside className="db-connection-pick-side" aria-label="连接类型">
          {pickGroups.map(group => <div key={group.id} className="db-connection-pick-side-group">
            <p className="db-connection-pick-group-title">{group.title}</p>
            {group.dialects.map(pickItem)}
          </div>)}
          {!pickQuery && onImport && <button type="button" className="db-connection-pick-item db-connection-pick-import" onClick={onImport}>
            <FileInput size={14} />
            <span>从 Navicat 导入</span>
          </button>}
          {!pickQuery && !editing && <button type="button" className="db-connection-pick-item db-connection-pick-import" onClick={() => setDiscovering(true)}>
            <WandSparkles size={14} />
            <span>从 Nacos 发现</span>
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
          <h3 className="db-form-section-title">连接信息{source.help && <ResourceHelp label={source.help.label}>{source.help.text}</ResourceHelp>}</h3>
          {source.importText && <ConnectionTextInput key={input.dialect} importer={source.importText} apply={r=>{const next=applyConnectionText(input,source.createInput({passwordStorage}),r);setInput({...next, redactionRules: input.redactionRules ?? []});setDirty(true);setMessage('');setSuccess(false)}}/>}
          <div className="db-form-grid">
            <label className="db-form-label">连接名称 · 可选<input value={input.name} maxLength={80} onChange={event => patch({ name: event.target.value })} placeholder="留空自动生成" /></label>
            <label className="db-form-label"><FieldLabelText text="权限" label="权限说明" help={source.permissionNote} /><select aria-label="权限" value={normalizeEnvironment(input.environment)} onChange={event => patch({ environment: event.target.value as SourceConnectionInput['environment'] })}><option value="unset">{environmentLabel.unset}（请显式选择）</option><option value="sit">{environmentLabel.sit}</option><option value="uat">{environmentLabel.uat}</option><option value="pvt">{environmentLabel.pvt}</option></select></label>
            {source.endpoint?.(input, patch, editing)}
            {source.fields?.(input, patch, editing, bridge)}
            {source.showCredentials(input) && <div className="db-form-row db-form-credentials">
              <label className="db-form-label">用户名{!auth.username && ' · 可选'}<input required={!!auth.username} value={input.username} maxLength={128} onChange={event => patch({ username: event.target.value })} autoComplete="off" /></label>
              <label className="db-form-label">密码{!auth.password && ' · 可选'}<input type="password" value={input.password} maxLength={4096} required={!!auth.password && !reuseSavedPassword} onChange={event => patch({ password: event.target.value })} autoComplete="new-password" placeholder={reuseSavedPassword ? '留空使用已保存密码' : '输入密码'} /></label>
            </div>}
            {(source.flags || source.showCredentials(input)) && <div className="db-form-checks">
              {source.flags?.(input, patch, editing)}
              <span className="db-form-checks-pair">
                {source.showCredentials(input) && <label className="db-form-check"><input type="checkbox" checked={!!input.rememberPassword} disabled={passwordStorage === false} onChange={event => patch({ rememberPassword: event.target.checked })} />记住密码</label>}
                {source.showCredentials(input) && passwordStorage !== false && <ResourceHelp label="密码保存说明">密码仅保存在本机，只对当前用户可用。修改其它连接参数仍沿用已保存密码，只有重填密码才会更新。</ResourceHelp>}
              </span>
            </div>}
            {source.afterFlags?.(input, patch, editing)}
          </div>
        </section>
        <details className="db-form-details">
          <summary className="db-form-details-summary"><span>高级设置</span>{advancedBadge && <span className="db-form-details-badge">{advancedBadge}</span>}</summary>
          <div className="db-form-details-body">
            {source.advanced && <section className="db-form-detail-block">
              <h4 className="db-form-section-title">连接选项</h4>
              <div className="db-form-grid">{source.advanced(input, patch, editing)}</div>
            </section>}
            <section className="db-form-detail-block">
              <h4 className="db-form-section-title">敏感列<ResourceHelp label="敏感列说明">AI 读取结果时按规则处理列：掩码替换为固定标记，省略直接删列，允许按原样返回。密码、Token 等内置敏感列始终掩码。</ResourceHelp></h4>
              {redactionRules.length === 0 && <p className="db-form-empty">未配置规则，AI 结果按原样返回。</p>}
              {redactionRules.map((rule, index) => <div className="db-form-rule" key={index}>
                <div className="db-form-grid db-form-grid-rule">
                  <label className="db-form-label">列名 · 必填<input value={rule.column} maxLength={128} onChange={event => changeRedactionRule(index, { column: event.target.value })} placeholder="例如 amount" /></label>
                  <label className="db-form-label">表 · 可选<input value={rule.table ?? ''} maxLength={128} onChange={event => changeRedactionRule(index, { table: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有表" /></label>
                  <label className="db-form-label">Schema · 可选<input value={rule.schema ?? ''} maxLength={128} onChange={event => changeRedactionRule(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></label>
                  <label className="db-form-label">动作<select value={rule.action} onChange={event => changeRedactionRule(index, { action: event.target.value as RedactionAction })}>
                    {REDACTION_ACTION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select></label>
                </div>
                <IconButton label={`移除第 ${index + 1} 条敏感列`} onClick={() => removeRedactionRule(index)}><X size={14} /></IconButton>
              </div>)}
              <div className="db-form-detail-actions">
                <Button disabled={redactionRules.length >= MAX_REDACTION_RULES} onClick={addRedactionRule}>添加敏感列</Button>
                {redactionRules.length > 0 && <small className="db-muted">{redactionRules.length} / {MAX_REDACTION_RULES} 条</small>}
              </div>
            </section>
            {sqlFamily && <>
              <section className="db-form-detail-block">
                <h4 className="db-form-section-title">数据锁<ResourceHelp label="数据锁说明">AI 对该表的访问限制；只读=AI 可读不可写，禁止访问=AI 读写都拒绝；仅约束 AI，人工 SQL 与网格维护不受影响。</ResourceHelp></h4>
                {tableLocks.length === 0 && <p className="db-form-empty">未配置数据锁，AI 按环境分级访问。</p>}
                {tableLocks.map((lock, index) => <div className="db-form-rule" key={index}>
                  <div className="db-form-grid db-form-grid-rule is-3">
                    <label className="db-form-label">表名 · 必填<input value={lock.table} maxLength={128} onChange={event => changeTableLock(index, { table: event.target.value })} placeholder="例如 orders" /></label>
                    <label className="db-form-label">Schema · 可选<input value={lock.schema ?? ''} maxLength={128} onChange={event => changeTableLock(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></label>
                    <label className="db-form-label">动作<select value={lock.action} onChange={event => changeTableLock(index, { action: event.target.value as TableLockAction })}>
                      {TABLE_LOCK_ACTION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select></label>
                  </div>
                  <IconButton label={`移除第 ${index + 1} 条数据锁`} onClick={() => removeTableLock(index)}><X size={14} /></IconButton>
                </div>)}
                <div className="db-form-detail-actions">
                  <Button disabled={tableLocks.length >= MAX_TABLE_LOCKS} onClick={addTableLock}>添加数据锁</Button>
                  <small className="db-muted">{tableLocks.length} / {MAX_TABLE_LOCKS}</small>
                </div>
              </section>
              <section className="db-form-detail-block">
                <h4 className="db-form-section-title">表释义<ResourceHelp label="表释义说明">给 AI 的表级业务含义；仅在 database_catalog 回执里返回，不参与权限判定。</ResourceHelp></h4>
                {tableNotes.length === 0 && <p className="db-form-empty">未配置表释义，AI 按表名与列名推断。</p>}
                {tableNotes.map((note, index) => <div className="db-form-rule" key={index}>
                  <div className="db-form-grid db-form-grid-rule is-note">
                    <label className="db-form-label">表名 · 必填<input value={note.table} maxLength={128} onChange={event => changeTableNote(index, { table: event.target.value })} placeholder="例如 orders" /></label>
                    <label className="db-form-label">Schema · 可选<input value={note.schema ?? ''} maxLength={128} onChange={event => changeTableNote(index, { schema: event.target.value.trim() ? event.target.value : undefined })} placeholder="留空匹配所有" /></label>
                    <label className="db-form-label"><span className="db-form-label-text">释义 · 必填<span className="db-form-count">{note.summary.length} / {TABLE_NOTE_MAX_CHARS}</span></span><input value={note.summary} maxLength={TABLE_NOTE_MAX_CHARS} onChange={event => changeTableNote(index, { summary: event.target.value })} placeholder="例如 订单主表，一行一个订单" /></label>
                  </div>
                  <IconButton label={`移除第 ${index + 1} 条表释义`} onClick={() => removeTableNote(index)}><X size={14} /></IconButton>
                </div>)}
                <div className="db-form-detail-actions">
                  <Button disabled={tableNotes.length >= MAX_TABLE_NOTES} onClick={addTableNote}>添加表释义</Button>
                  <small className="db-muted">{tableNotes.length} / {MAX_TABLE_NOTES}</small>
                </div>
              </section>
            </>}
          </div>
        </details>
      </fieldset></div>

    </>}
  </DialogFrame>{confirmation}{discovering && <NacosDiscoveryDialog bridge={bridge} onPick={applyDiscovered} onClose={() => setDiscovering(false)} />}</>
}
