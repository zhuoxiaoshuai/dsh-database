import type { PasswordProtector } from '../../src/password-protector.ts'

/** Reversible test-only encoding; never used to save real credentials. */
export const memoryPasswordProtector: PasswordProtector = {
  available: true,
  protect: async value => Buffer.from(value, 'utf8').toString('base64'),
  unprotect: async value => Buffer.from(value, 'base64').toString('utf8'),
}
