export type Environment = 'sit' | 'uat' | 'pvt' | 'unset'

/** 可显式选择的连接环境；`unset` 只用于存量未设置，不允许新选。 */
export const CONNECTION_ENVIRONMENTS = ['sit', 'uat', 'pvt'] as const

export { environmentLabel, environmentOptionLabel, normalizeEnvironment, canManualWrite, canAiWrite, aiWritePolicy, aiUnmaskPolicy, isConnectionReadOnly } from './connection-permission.mjs'
