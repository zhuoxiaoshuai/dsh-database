export type Environment = 'sit' | 'uat' | 'pvt' | 'unset'

export { environmentLabel, normalizeEnvironment, isWritableEnvironment } from './connection-permission.mjs'
