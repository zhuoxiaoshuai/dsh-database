import { useMemo, useState } from 'react'
import { DialogFrame } from '../workspace/parts/overlay/dialog-frame.tsx'
import { CopyButton } from '../workspace/parts/feedback/copy-button.tsx'
import { downloadBlob } from '../workspace/parts/feedback/download.ts'
import { ResourceError } from '../workspace/parts/feedback/resource-error.tsx'
import { splitKafkaCommands } from '../../shared/kafka-batch.ts'
import { formatKafkaShell, kafkaClientProperties, kafkaShellProfile } from '../../shared/kafka-shell.mjs'
import type { Connection } from '../../shared/workbench.ts'

type ShellPart = { script: string; notes: string[]; unsupported?: string }
export type KafkaShellExportResult = { script: string; notes: string[]; unsupported: string[]; clientProperties: string }

/** 把当前编辑器里的 Kafka 命令逐条转换为一行可执行的官方 CLI 命令；不支持的命令只提示、不阻断其余命令。 */
export function buildKafkaShellExport(text: string, connection: Connection): KafkaShellExportResult {
  const profile = kafkaShellProfile(connection.settings)
  const commands = splitKafkaCommands(text)
  if (!commands.length) throw new Error('没有可导出的 Kafka 命令：请先写入命令，或选中要导出的片段。')
  const notes: string[] = []
  const unsupported: string[] = []
  const parts: string[] = []
  commands.forEach((command, index) => {
    const part = formatKafkaShell(command.operation, profile) as ShellPart
    if (index > 0) parts.push('', `# ${index + 1}. ${command.text.split(/\s/, 1)[0].toUpperCase()}`)
    parts.push(part.script.replace(/\n+$/, ''))
    for (const note of part.notes) if (!notes.includes(note)) notes.push(note)
    if (part.unsupported) unsupported.push(`第 ${index + 1} 条：${part.unsupported}`)
  })
  return { script: `${parts.join('\n')}\n`, notes, unsupported, clientProperties: kafkaClientProperties(profile) }
}

/** 触发器：按需打开导出弹窗，命令文本在打开时取当前编辑器内容或选中片段。 */
export function KafkaShellExportTrigger({ text, connection, label = '导出为服务器命令', className = 'db-text-button', disabled = false }: {
  text: string; connection: Connection; label?: string; className?: string; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>{label}</button>
    {open && <KafkaShellExportDialog text={text} connection={connection} close={() => setOpen(false)}/>}
  </>
}

export function KafkaShellExportDialog({ text, connection, close }: { text: string; connection: Connection; close(): void }) {
  const result = useMemo<{ value?: KafkaShellExportResult; error?: string }>(() => {
    try { return { value: buildKafkaShellExport(text, connection) } }
    catch (error) { return { error: error instanceof Error ? error.message : '无法生成服务器命令。' } }
  }, [text, connection])
  const value = result.value
  return <DialogFrame title="导出为服务器命令" size="wide" close={close}
    context={`${connection.name} · ${connection.environment.toUpperCase()} · 一行一条命令，假定 Kafka CLI 已在 PATH · 不包含任何密码`}
    footer={<>
      {value && <><CopyButton text={value.script}>复制命令</CopyButton>
        <button type="button" onClick={() => downloadBlob(value.script, 'kafka-commands.sh', 'text/x-shellscript;charset=utf-8')}>下载 .sh</button></>}
      <button type="button" onClick={close}>关闭</button>
    </>}>
    {result.error ? <ResourceError message={result.error}/> : value && <>
      {value.unsupported.length > 0 && <p className="db-warning-note">{value.unsupported.join(' ')}</p>}
      <pre className="db-kafka-shell-script" aria-label="服务器命令预览">{value.script}</pre>
      {value.clientProperties && <details className="db-resource-disclosure">
        <summary>client.properties 模板（密码需自行填写）</summary>
        <pre className="db-kafka-shell-script">{value.clientProperties}</pre>
      </details>}
      {value.notes.length > 0 && <ul className="db-kafka-shell-notes">{value.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
    </>}
  </DialogFrame>
}
