/** Runtime copy for host worker threads (shipped as lib/shared/connection-permission.mjs). */

export const environmentLabel = {
  sit: 'SIT · AI 与人工均可读写',
  uat: 'UAT · AI 只读，人工可读写',
  pvt: 'PVT · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
  unset: '未设置 · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
}

/** 权限下拉框短标签；完整后果放在标签旁的 `?` 帮助中，避免长选项撑宽控件。 */
export const environmentOptionLabel = {
  sit: 'SIT · 可编辑',
  uat: 'UAT · 人工可写',
  pvt: 'PVT · 只读',
  unset: '未设置 · 只读',
}

/** 缺失或无法识别的环境保持未设置，不再静默回落到 UAT。生产环境已取消：存量 prod 降级为未设置。 */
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

/**
 * Nacos 等结构化写通道的 AI 写入策略：
 * - direct：SIT 直接执行（可选 confirmSitWrites 审批）；
 * - approval：UAT 逐次人工即时授权后可写；
 * - deny：PVT、未设置或连接级只读锁硬拒，不可授权。
 * @param {string} env
 * @param {boolean} [readOnly]
 * @returns {'direct' | 'approval' | 'deny'}
 */
export function aiWritePolicy(env, readOnly = false) {
  if (readOnly === true) return 'deny'
  const environment = normalizeEnvironment(env)
  if (environment === 'sit') return 'direct'
  if (environment === 'uat') return 'approval'
  return 'deny'
}

/**
 * Nacos 配置明文的 AI 脱敏授权策略：仅 SIT/UAT 可逐次人工授权；PVT/未设置不可授权。
 * 连接只读锁只约束写入，不改变读取侧的脱敏授权口径。
 * @param {string} env
 * @returns {'approval' | 'deny'}
 */
export function aiUnmaskPolicy(env) {
  const environment = normalizeEnvironment(env)
  return environment === 'sit' || environment === 'uat' ? 'approval' : 'deny'
}
