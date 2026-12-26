import { useState } from 'react'
import { normalizeEnvironment } from '../../../shared/connection-permission.ts'
import type { ConnectionFormSource } from './connection-form-types.ts'
import type { ConnectionInput, SqlitePickMode, WorkspaceBridge } from '../../../shared/workbench.ts'
import { sqliteSource } from '../../../shared/data-sources/sqlite.ts'
import { Button } from '../parts/controls/button.tsx'
import { ConnectionField } from './connection-form-ui.tsx'

/** 文件型连接的初始值：主机/端口/用户名只是必填字段的占位，真正身份是 filePath。 */
function sqliteInput(options: { passwordStorage?: boolean; editing?: import('../../../shared/workbench.ts').Connection }): ConnectionInput {
  const blank: ConnectionInput = {
    name: '', dialect: 'sqlite', host: '', port: 0, database: 'main', oracleMode: 'service',
    username: '', password: '', environment: 'unset', rememberPassword: false, filePath: '',
  }
  const editing = options.editing
  if (!editing || editing.dialect !== 'sqlite') return blank
  const settings = editing.settings as { filePath?: string } | undefined
  return {
    ...blank,
    name: editing.name,
    filePath: settings?.filePath ?? '',
    environment: normalizeEnvironment(editing.environment) as ConnectionInput['environment'],
  }
}

/**
 * 数据库文件行：粘贴 / 选择已有文件 / 新建空库三件事都在这一行完成。
 * 系统文件框由宿主弹（浏览器拿不到本机绝对路径），宿主同时校验扩展名。
 */
function SqliteFileField({ input, patch, bridge }: { input: ConnectionInput; patch: (value: Partial<ConnectionInput>) => void; bridge?: WorkspaceBridge }) {
  const [picking, setPicking] = useState<SqlitePickMode | ''>('')
  const [message, setMessage] = useState('')
  const pick = async (mode: SqlitePickMode) => {
    if (!bridge?.pickSqliteFile) { setMessage('当前版本不支持选择文件，请直接粘贴路径。'); return }
    setPicking(mode)
    setMessage('')
    try {
      const result = await bridge.pickSqliteFile({ mode, defaultPath: input.filePath || undefined })
      if ('path' in result) {
        patch({ filePath: result.path })
        if (mode === 'new') setMessage('已创建空数据库，保存后即可使用。')
      } else if ('unsupported' in result) setMessage(result.message)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '选择文件失败，请直接粘贴路径。')
    } finally {
      setPicking('')
    }
  }
  return <ConnectionField label="数据库文件" className="db-form-span db-form-path" footer={message ? <p className="db-form-warn" role="status">{message}</p> : undefined}>
    <span className="db-form-path-field">
      <input id="db-sqlite-path" required value={input.filePath ?? ''} maxLength={1024} onChange={event => patch({ filePath: event.target.value })} placeholder="粘贴或选择 .db / .sqlite 文件路径" autoComplete="off" />
      <Button disabled={!!picking} onClick={() => void pick('open')}>{picking === 'open' ? '选择中…' : '选择'}</Button>
      <Button disabled={!!picking} onClick={() => void pick('new')}>{picking === 'new' ? '新建中…' : '新建'}</Button>
    </span>
  </ConnectionField>
}

export const sqliteConnectionForm: ConnectionFormSource = {
  id: 'sqlite', displayName: sqliteSource.displayName,
  permissionNote: '写入范围由环境分级决定：SIT 可写，UAT 人工可写，PVT 只读；AI 仅在 SIT 写入。',
  help: { label: 'SQLite 连接说明', text: '选择或粘贴 .db / .sqlite / .sqlite3 文件即可；新建会创建一个空数据库。' },
  createInput: options => sqliteInput(options),
  showCredentials: () => false,
  fields(input, patch, _editing, bridge) {
    if (input.dialect !== 'sqlite') return null
    return <SqliteFileField input={input} patch={patch} bridge={bridge} />
  },
}