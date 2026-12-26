import { useEffect, useRef, useState } from 'react'
import { normalizeEnvironment } from '../../shared/connection-permission.ts'
import type { KafkaConnectionInput } from '../../shared/workbench.ts'
import type { ConnectionFormSource } from '../workspace/connection/connection-form-types.ts'
import { ConnectionCheck, ConnectionField, ConnectionSelect } from '../workspace/connection/connection-form-ui.tsx'
import { kafkaSource } from '../../shared/data-sources/kafka.ts'
import { kafkaText } from '../../shared/connection-text.ts'

/** Broker 地址分隔符：换行、空白与逗号都视为地址边界。 */
function splitBrokers(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean)
}

/**
 * Broker 地址多行输入。
 * 受控值若直接绑定 brokers.join('\n')，输入末尾换行会被 filter(Boolean) 吃掉并回写单行，
 * 导致回车无法换行。这里保留「原文 + 解析数组」双态：输入只更新原文，失焦才归一为每行一个。
 */
function KafkaBrokersField({ brokers, onChange }: { brokers: string[]; onChange(value: string[]): void }) {
  const joined = brokers.join('\n')
  const [text, setText] = useState(joined)
  const applied = useRef(joined)
  useEffect(() => {
    // 仅在外部值变化（导入、编辑回填、重置）时覆盖原文，输入过程中不打断光标与换行
    if (joined === applied.current) return
    applied.current = joined
    setText(joined)
  }, [joined])
  const change = (raw: string) => {
    setText(raw)
    const parsed = splitBrokers(raw)
    applied.current = parsed.join('\n')
    onChange(parsed)
  }
  const normalize = () => {
    const normalized = text.split(/\r?\n/).map(item => item.trim()).filter(Boolean).join('\n')
    if (normalized === text) return
    applied.current = normalized
    setText(normalized)
  }
  return <textarea required rows={3} value={text} onChange={event => change(event.target.value)} onBlur={normalize}
    placeholder={'broker1.example:9092\nbroker2.example:9092'} />
}

export const kafkaConnectionForm: ConnectionFormSource = {
  importText: kafkaText,
  id: 'kafka', displayName: kafkaSource.displayName,
  permissionNote: '读取使用临时消费组，不提交业务消费位置；发布消息、创建/删除 Topic、扩容分区、创建 ACL 与位点修复仅在 SIT 开放，并保留二次确认。',
  createInput({ passwordStorage, editing }): KafkaConnectionInput {
    if (editing?.dialect === 'kafka') {
      const settings = editing.settings
      return {
        name: editing.name, dialect: 'kafka', brokers: settings && 'brokers' in settings ? settings.brokers : [],
        tls: settings?.tls === true, saslMechanism: settings && 'saslMechanism' in settings ? settings.saslMechanism : 'none',
        username: settings?.username || '', password: '', environment: normalizeEnvironment(editing.environment),
        rememberPassword: !!editing.hasPassword,
      }
    }
    return {
      name: '', dialect: 'kafka', brokers: [], tls: false, saslMechanism: 'none', username: '', password: '',
      environment: 'unset', rememberPassword: passwordStorage !== false,
    }
  },
  showCredentials(input) {
    return input.dialect === 'kafka' && input.saslMechanism !== 'none'
  },
  fields(input, patch) {
    if (input.dialect !== 'kafka') return null
    return <>
      <ConnectionField label="Broker 地址 · 每行一个" className="db-form-span"><KafkaBrokersField brokers={input.brokers} onChange={brokers => patch({ brokers })} /></ConnectionField>
      <ConnectionField label="认证机制"><ConnectionSelect value={input.saslMechanism} onChange={event => patch({ saslMechanism: event.target.value as KafkaConnectionInput['saslMechanism'], ...(event.target.value === 'none' ? { username: '', password: '' } : {}) })}>
        <option value="none">无认证</option><option value="plain">SASL PLAIN</option><option value="scram-sha-256">SCRAM-SHA-256</option><option value="scram-sha-512">SCRAM-SHA-512</option>
      </ConnectionSelect></ConnectionField>
      {input.saslMechanism === 'plain' && !input.tls && <p className="db-form-warn db-form-span" role="status">凭据会通过未加密连接传输，仅用于可信网络。</p>}
    </>
  },
  flags(input, patch) {
    if (input.dialect !== 'kafka') return null
    return <ConnectionCheck label="使用 TLS（验证服务器证书）" checked={input.tls} onChange={checked => patch({ tls: checked, ...(!checked ? { caPem: '' } : {}) })} />
  },
  afterFlags(input, patch) {
    if (input.dialect !== 'kafka' || !input.tls) return null
    return <ConnectionField label="自定义 CA 证书" optional className="db-form-span"><textarea rows={4} value={input.caPem || ''} onChange={event => patch({ caPem: event.target.value })} placeholder="-----BEGIN CERTIFICATE-----" /></ConnectionField>
  },
}
