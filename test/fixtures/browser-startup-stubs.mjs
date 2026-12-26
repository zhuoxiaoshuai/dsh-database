/**
 * Browser and bundler replacements for browser-startup cleanup tests.
 *
 * The real Playwright client and esbuild native binary are irrelevant once
 * launch/bundle are mocked; the B28 preload resolves both imports here before
 * the acceptance scripts load them.
 */
import { appendFileSync } from 'node:fs'

const marker = process.env.B28_STARTUP_MARKER
const failure = process.env.B28_STARTUP_FAILURE
const record = (event, details = {}) => appendFileSync(marker, `${JSON.stringify({ event, ...details })}\n`)
const fail = stage => { throw new Error(`B-28 mock ${stage} failure`) }

const page = {
  on() {},
  setDefaultTimeout() {},
  async goto() { if (failure === 'navigate') fail('navigate') },
  async close() { record('page-close') },
}
const context = {
  async newPage() {
    if (failure === 'newPage') fail('newPage')
    return page
  },
  async close() { record('context-close') },
}
const browser = {
  async newPage() {
    if (failure === 'newPage') fail('newPage')
    return page
  },
  async newContext() {
    if (failure === 'newContext') fail('newContext')
    return context
  },
  async close() { record('browser-close') },
}

export const chromium = {
  async launch() {
    if (failure === 'launch') fail('launch')
    return browser
  },
}

export async function build() {
  return { errors: [], warnings: [] }
}

export async function transform() {
  return { code: '', map: '', warnings: [] }
}

export default { chromium, build, transform }