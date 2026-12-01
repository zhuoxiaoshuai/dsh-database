import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

// Exercise this checkout's built runtime, without an installer or ancestor node_modules.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tarCommand = process.platform === 'win32'
  ? join(process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar'
const out = join(root, 'artifacts/redundancy-implementation/standalone-runtime')
await mkdir(out, { recursive: true })
function run(file, args, cwd = root) {
  const result = spawnSync(file, args, { cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }, maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`${file} failed: ${result.error?.message || result.stderr || result.stdout}`)
  return result.stdout
}
function within(path, parent) { return path === parent || path.startsWith(parent + sep) }
const candidates = [process.env.DSH_ACCEPT_SYSTEM_TEMP, tmpdir(),
  process.platform === 'win32' ? join(homedir(), 'AppData/Local/Temp') : '/tmp'].filter(Boolean).map(path => resolve(path))
const systemTemp = candidates.find(path => !within(path, root))
assert.ok(systemTemp, 'Set DSH_ACCEPT_SYSTEM_TEMP to a writable system temporary directory outside this checkout')
await mkdir(systemTemp, { recursive: true })
const isolated = await mkdtemp(join(systemTemp, 'dsh-current-runtime-'))
let child
const report = { status: 'RUNNING', isolated, source: 'current checkout lib + current standalone dependency archive', checks: [] }
try {
  // Explicitly require an existing current build; this script never runs codegen/build.
  await readFile(join(root, 'lib/serve.js'))
  run(process.execPath, ['scripts/pack-standalone-runtime.mjs', '--out', out])
  run(tarCommand, ['-xzf', join(out, 'standalone-modules.tgz'), '-C', isolated])
  await cp(join(root, 'lib'), join(isolated, 'lib'), { recursive: true })
  await copyFile(join(root, 'package.json'), join(isolated, 'package.json'))
  run(process.execPath, ['.runtime-verify.cjs'], isolated)
  const req = createRequire(join(isolated, 'package.json'))
  const inventory = JSON.parse(await readFile(join(isolated, '.runtime-manifest.json'), 'utf8'))
  for (const dependency of inventory.dependencies) {
    assert.ok(within(resolve(req.resolve(dependency)), isolated), `Dependency escaped isolation: ${dependency}`)
  }
  for (const sdk of ['@deepseek-ai/dsh-tools', '@deepseek-ai/cordis']) {
    assert.throws(() => req.resolve(sdk), { code: 'MODULE_NOT_FOUND' }, `${sdk} must be absent`)
  }
  report.checks.push('all production dependencies resolve inside extraction; DSH SDK absent')
  await writeFile(join(isolated, 'acceptance-runner.mjs'), `
import { startStandalone } from './lib/serve.js';
const started = await startStandalone();
process.send({type:'started',url:started.url,port:started.port,root:started.root});
process.on('message', async message => {
  if(message !== 'close') return;
  try { await started.close(); process.send({type:'closed'},()=>process.exit(0)); }
  catch(error) { console.error(error); process.exit(1); }
});
`)
  let stderr = ''
  child = spawn(process.execPath, ['acceptance-runner.mjs'], { cwd: isolated, windowsHide: true,
    env: { ...process.env, PORT: '0', DSH_DATABASE_HOME: join(isolated, 'home'), NODE_PATH: '', NODE_OPTIONS: '' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  child.stderr.on('data', bytes => { stderr += bytes })
  const exited = new Promise(done => child.once('exit', (code, signal) => done({ code, signal })))
  const waitMessage = type => new Promise((done, reject) => {
    const cleanup = () => { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError) }
    const onMessage = message => { if (message.type === type) { cleanup(); done(message) } }
    const onExit = code => { cleanup(); reject(Error(`Runtime exited ${code}: ${stderr}`)) }
    const onError = error => { cleanup(); reject(error) }
    const timer = setTimeout(() => { cleanup(); reject(Error(`Runtime ${type} timed out: ${stderr}`)) }, 30000)
    child.on('message', onMessage); child.once('exit', onExit); child.once('error', onError)
  })
  const started = await waitMessage('started')
  assert.ok(started.port > 0)
  assert.equal(resolve(started.root), join(isolated, 'home'))
  const request = (path, options) => fetch(new URL(path, started.url), { ...options, signal: AbortSignal.timeout(10000) })
  const page = await request('/')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /preview\.js/)
  const setCookie = page.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/)
  const cookie = setCookie.split(';')[0]
  for (const asset of ['preview.js', 'preview.css']) {
    const response = await request(asset)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), await readFile(join(root, 'lib/preview', asset), 'utf8'))
  }
  assert.equal((await request('api/database/connections')).status, 403)
  const authenticated = await request('api/database/connections', { headers: { cookie } })
  assert.equal(authenticated.status, 200)
  await authenticated.json()
  assert.equal((await request('api/database/connections', { method: 'POST', headers: { cookie, origin: 'http://evil.example' }, body: '{}' })).status, 403)
  assert.equal((await request('missing')).status, 404)
  report.checks.push('current page and exact assets; cookie authentication; cross-origin rejection')
  const closed = waitMessage('closed')
  child.send('close')
  await closed
  const terminal = await exited
  assert.equal(terminal.code, 0, stderr)
  await assert.rejects(() => request('/'))
  report.checks.push('graceful server/service close, exit 0, listening socket closed')
  report.status = 'PASS'
} catch (error) {
  report.status = 'FAIL'; report.error = error.stack || String(error); throw error
} finally {
  if (child && child.exitCode === null) child.kill()
  await writeFile(join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  // Only remove the fresh directory this invocation created in the selected system temp.
  assert.equal(dirname(resolve(isolated)), resolve(systemTemp))
  assert.ok(isolated.startsWith(join(systemTemp, 'dsh-current-runtime-')))
  await rm(isolated, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(JSON.stringify(report, null, 2))
