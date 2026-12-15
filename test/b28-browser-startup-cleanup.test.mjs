import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const preload = pathToFileURL(resolve(root, 'test/fixtures/b28-browser-startup-preload.mjs')).href
const cases = [
  { name: 'theme listen', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'listen', closes: ['server-close'] },
  { name: 'theme launch', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'launch', closes: ['server-close'] },
  { name: 'theme newPage', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'newPage', closes: ['browser-close', 'server-close'] },
  { name: 'region listen', script: 'scripts/region-ga01-03/index.mjs', failure: 'listen', closes: ['server-close'] },
  { name: 'region launch', script: 'scripts/region-ga01-03/index.mjs', failure: 'launch', closes: ['server-close'] },
  { name: 'region newContext', script: 'scripts/region-ga01-03/index.mjs', failure: 'newContext', closes: ['browser-close', 'server-close'] },
  { name: 'region newPage', script: 'scripts/region-ga01-03/index.mjs', failure: 'newPage', closes: ['context-close', 'browser-close', 'server-close'] },
  { name: 'whole-page navigate', script: 'scripts/ui-whole-page-acceptance.mjs', failure: 'navigate', closes: ['browser-close', 'server-close'], failureInStdout: true },
]

function run(script, failure, marker) {
  const started = Date.now()
  const child = spawn(process.execPath, ['--import', preload, resolve(root, script)], {
    cwd: root,
    env: { ...process.env, B28_STARTUP_MARKER: marker, B28_STARTUP_FAILURE: failure },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  return new Promise((resolveOutcome, reject) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      resolveOutcome({ code, signal, stdout, stderr, elapsed: Date.now() - started })
    })
  })
}

async function assertPortRebindable(port) {
  const probe = createServer()
  await new Promise((resolveListening, reject) => {
    probe.once('error', reject)
    probe.listen(port, '127.0.0.1', resolveListening)
  })
  await new Promise((resolveClosed, reject) => probe.close(error => error ? reject(error) : resolveClosed()))
}

for (const fixture of cases) test(`B-28 ${fixture.name} failure closes acquired resources`, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-b28-startup-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const marker = join(directory, 'resources.jsonl')
  const outcome = await run(fixture.script, fixture.failure, marker)

  assert.equal(outcome.signal, null, `child did not exit normally:\n${outcome.stderr}`)
  assert.ok(outcome.elapsed < 15_000, `child exceeded the 15s exit limit: ${outcome.elapsed}ms`)
  assert.notEqual(outcome.code, 0, 'the injected startup failure must remain observable')
  assert.match(fixture.failureInStdout ? outcome.stdout : outcome.stderr, new RegExp(`B-28 mock ${fixture.failure} failure`))

  const events = readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.deepEqual(events.filter(event => event.event !== 'listening').map(event => event.event), fixture.closes)
  const listening = events.filter(event => event.event === 'listening')
  assert.equal(listening.length, 1, 'the test server must have bound before the injected failure')
  assert.equal(typeof listening[0].port, 'number')
  await assertPortRebindable(listening[0].port)
})
