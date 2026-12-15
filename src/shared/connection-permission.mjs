/** Runtime copy for host worker threads (shipped as lib/shared/connection-permission.mjs). */

export const environmentLabel = {
  sit: 'SIT · AI 与人工均可读写',
  uat: 'UAT · AI 只读，人工可读写',
  pvt: 'PVT · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
  unset: '环境未标注 · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
}

/**
 * 缺失或无法识别的环境保持未设置，不再静默回落到 UAT。生产环境已取消：存量 prod 降级为未设置。
 * 取消的原因是不再把生产库当可写环境——降级后 AI 只读、人工 SQL 按账号权限，不会被误判成可写。
 * 「环境未标注」是中性状态，不等于 PVT/UAT，只用于显示区分。
 */
export function normalizeEnvironment(value) {
  const raw = String(value || '').toLowerCase()
  if (raw === 'sit' || raw === 'uat' || raw === 'pvt') return raw
  if (raw === 'dev' || raw === 'test') return 'sit'
  if (raw === 'staging') return 'uat'
  return 'unset'
}

/**
 * 连接级只读锁：独立于 SIT/UAT/PVT 环境分级，开启后所有写入通道一律拒绝。
 * 缺省（undefined/false）视为未锁定，存量连接行为与升级前一致。
 * @param {{ readOnly?: boolean } | undefined} settings
 * @returns {boolean}
 */
export function isConnectionReadOnly(settings) {
  return settings?.readOnly === true
}

/**
 * 人工 SQL、网格编辑与结构维护可写。
 * @param {string} env
 * @param {boolean} [readOnly] 连接级只读锁优先于环境分级
 * @returns {boolean}
 */
export function canManualWrite(env, readOnly = false) {
  if (readOnly === true) return false
  const environment = normalizeEnvironment(env)
  return environment === 'sit' || environment === 'uat'
}

/**
 * AI 可写；同时是 AI 查询结果不脱敏的环境判据（SIT 是唯一 AI 完整访问环境）。
 * @param {string} env
 * @param {boolean} [readOnly] 连接级只读锁优先于环境分级
 * @returns {boolean}
 */
export function canAiWrite(env, readOnly = false) {
  if (readOnly === true) return false
  return normalizeEnvironment(env) === 'sit'
}
