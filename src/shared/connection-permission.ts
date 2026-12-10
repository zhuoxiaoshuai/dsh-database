export type Environment = 'sit' | 'uat' | 'pvt' | 'unset'

export { environmentLabel, normalizeEnvironment, canManualWrite, canAiWrite, isConnectionReadOnly } from './connection-permission.mjs'
