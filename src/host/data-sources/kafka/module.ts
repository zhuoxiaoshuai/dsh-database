import { normalizeKafkaConfig, kafkaFingerprint, kafkaCaDigest } from './connection.mjs'
import { kafkaRuntime } from './runtime.mjs'
import { kafkaExplorer } from './explorer.ts'
import { kafkaKnowledge } from './knowledge.ts'
import { kafkaExecution } from './execution.ts'
import type { HostSourceModule } from '../module-types.ts'
import type { KafkaConnectionInput, SourceConnectionSettings } from '../../../shared/workbench.ts'
import { requireRedactionRules, sanitizeRedactionRules } from '../../../shared/redaction.ts'

export const kafkaModule: HostSourceModule = {
  id: 'kafka', family: 'kafka', runtime: kafkaRuntime,
  connection: {
    validate: (input, options) => {
      const config = normalizeKafkaConfig(input, options) as KafkaConnectionInput
      // 保存路径：非法规则抛字段级错误；未提供时保持字段缺省。
      const rules = requireRedactionRules((input as { redactionRules?: unknown } | null)?.redactionRules)
      return rules !== undefined ? { ...config, redactionRules: rules } : config
    },
    fingerprint: input => kafkaFingerprint(input),
    sameLogin: (saved, input) => kafkaFingerprint(saved) === kafkaFingerprint({ ...input,
      caDigest: input.caPem ? undefined : 'caDigest' in saved ? saved.caDigest : undefined }),
    requiresPassword: input => (input as KafkaConnectionInput).saslMechanism !== 'none',
    toSavedSettings: (input, caPem) => {
      const { password: _password, caPem: _caPem, rememberPassword: _remember, useSavedPassword: _use, ...settings } = input
      return { ...settings, caDigest: kafkaCaDigest(caPem) } as SourceConnectionSettings
    },
    normalizeStoredSettings: raw => {
      // 旧记录缺字段按无规则处理；损坏的规则丢弃而不让整条连接读不出来。
      const rules = sanitizeRedactionRules(raw.redactionRules)
      const input = normalizeKafkaConfig({ ...raw, password: '', useSavedPassword: true }, { passwordOptional: true })
      const { password: _password, caPem: _caPem, rememberPassword: _remember, useSavedPassword: _use, ...settings } = input
      const digest = 'caDigest' in raw && typeof raw.caDigest === 'string' && /^[0-9a-f]{64}$/.test(raw.caDigest) ? raw.caDigest : ''
      return { ...settings, caDigest: digest, ...(rules.ok && rules.rules.length ? { redactionRules: rules.rules } : {}) } as SourceConnectionSettings
    },
  },
  explorer: kafkaExplorer, knowledge: kafkaKnowledge, execution: { mode: 'standard-text', ...kafkaExecution },
}
