export type Environment = 'sit' | 'uat' | 'pvt' | 'unset'

export { environmentLabel, normalizeEnvironment, canManualWrite, canAiWrite } from './connection-permission.mjs'
