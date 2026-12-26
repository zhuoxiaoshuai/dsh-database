import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'

const script = resolve('scripts/storage-fault-acceptance.mjs')
const hangingChild = resolve('test/fixtures/storage-fault-hang-child.mjs')
const deadlineMs = 300

test('storage fault acceptance bounds missing ready and leaves no child', { timeout: 20000 }, async t => {
  const child = spawn(process.execPath, ['--experimental-strip-types', script], {
    env: { ...process.env, DSH_STORAGE_FAULT_CHILD: hangingChild, DSH_STORAGE_FAULT_DEADLINE_MS: String(deadlineMs) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const closed = once(child, 'close')
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('storage fault acceptance exceeded its outer deadline')), 15000)
  })
  let outcome
  try {
    outcome = await Promise.race([closed.then(([code, signal]) => ({ code, signal })), deadline])
  } finally { clearTimeout(timer) }
  assert.equal(outcome.code, 1, stderr)
  assert.equal(outcome.signal, null)
  const report = JSON.parse(stdout.trim())
  assert.equal(report.status, 'FAIL')
  assert.match(report.error, new RegExp(`did not send durable ready within ${deadlineMs}ms`))
  const pid = Number(report.error.match(/pid=(\d+)/)?.[1])
  assert.ok(Number.isInteger(pid) && pid > 0)
  assert.throws(() => process.kill(pid, 0), 'the hanging fixture child must be terminated')
})
