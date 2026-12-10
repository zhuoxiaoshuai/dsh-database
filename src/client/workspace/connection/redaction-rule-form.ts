import { sanitizeRedactionRules, type RedactionAction, type RedactionRule, type RedactionRulesResult } from '../../../shared/redaction.ts'

/** 动作下拉顺序：掩码是敏感列的默认动作，允许放行放在最后，降低误选概率。 */
export const REDACTION_ACTION_OPTIONS: readonly { value: RedactionAction; label: string }[] = [
  { value: 'mask', label: '掩码' },
  { value: 'omit', label: '省略' },
  { value: 'allow', label: '允许' },
]

/**
 * 编辑回填：旧连接没有规则时按空数组处理，并复制一份规则。
 * 表单后续整体替换数组，不直接改传入的已保存设置对象。
 */
export function redactionRulesFromSettings(settings: { redactionRules?: readonly RedactionRule[] } | undefined): RedactionRule[] {
  return (settings?.redactionRules ?? []).map(rule => ({ ...rule }))
}

/** 提交前校验：合法时返回 trim 后的规则；空数组表示显式清空全部规则。 */
export function redactionRulesForSave(rules: readonly RedactionRule[] | undefined): RedactionRulesResult {
  return sanitizeRedactionRules(rules ?? [])
}
