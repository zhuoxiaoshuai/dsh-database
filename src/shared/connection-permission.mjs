/** Runtime copy for host worker threads (shipped as lib/shared/connection-permission.mjs). */

export const environmentLabel = {
  sit: 'SIT · AI 与人工均可读写',
  uat: 'UAT · AI 只读，人工可读写',
  pvt: 'PVT · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
  unset: '未设置 · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
}

/** 缺失或无法识别的环境保持未设置，不再静默回落到 UAT。生产环境已取消：存量 prod 降级为未设置。 */
export function normalizeEnvironment(value) {
  const raw = String(value || '').toLowerCase()
  if (raw === 'sit' || raw === 'uat' || raw === 'pvt') return raw
  if (raw === 'dev' || raw === 'test') return 'sit'
  if (raw === 'staging') return 'uat'
  return 'unset'
}

/** 人工 SQL、网格编辑与结构维护可写。 */
export function canManualWrite(env) {
  const environment = normalizeEnvironment(env)
  return environment === 'sit' || environment === 'uat'
}

/** AI 可写；同时是 AI 查询结果不脱敏的环境判据（SIT 是唯一 AI 完整访问环境）。 */
export function canAiWrite(env) {
  return normalizeEnvironment(env) === 'sit'
}
