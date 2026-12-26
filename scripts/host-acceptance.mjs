import { launchBrowser } from './lib/browser.mjs'
/** Boot the installed Harness with a disposable profile, never the user's profile. */
import { mkdir, mkdtemp, writeFile, readFile, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { installedBusiness } from './installed-business.mjs'
import { installedRedis } from './installed-redis.mjs'
import { installedNacos } from './installed-nacos.mjs'
import { installedKafka } from './installed-kafka.mjs'
import { dismissHarnessOnboarding } from './harness-onboarding.mjs'
import { openDatabaseWorkbench } from './lib/host-workbench.mjs'

const desktop = process.env.DSH_DESKTOP_APP || ''
const electronRuntime = Boolean(desktop) && existsSync(join(desktop, 'DeepSeek Harness.exe')) && existsSync(join(desktop, 'resources/app.asar'))
const node = desktop ? (electronRuntime ? join(desktop, 'DeepSeek Harness.exe') : join(desktop, 'node_modules/node/bin/node.exe')) : ''
const cli = desktop ? (electronRuntime ? join(desktop, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js') : join(desktop, 'node_modules/@deepseek-ai/dsh/lib/bin.js')) : ''
const runtimeArguments = electronRuntime ? ['--expose-internals'] : []
const runtimeEnvironment = electronRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}
await mkdir('artifacts/host', { recursive: true })
const run = await mkdtemp(resolve('artifacts/host/run-')), profile = join(run, 'profiles/web'), work = join(run, 'work')
if (!existsSync(node) || (!electronRuntime && !existsSync(cli))) {
  const report = { status: 'NOT_RUN', stage: 'environment', run, installedHarness: 'NOT_RUN',
    reason: 'DSH 安装目录中缺少 Node 或 Harness CLI；请通过 DSH_DESKTOP_APP 指定当前安装根目录或旧 app／app.asar.unpacked 目录。',
    databaseExecution: 'NOT_RUN', realDatabase: 'NOT_RUN', liveDesktopRestart: 'NOT_RUN', checks: [] }
  await writeFile(join(run, 'report.json'), JSON.stringify(report, null, 2))
  await writeFile(resolve('artifacts/host/latest.json'), JSON.stringify(report, null, 2))
  throw new Error(report.reason)
}
await mkdir(work); await mkdir(join(run, 'storages'))
const commandTimeout = Number(process.env.DSH_ACCEPTANCE_COMMAND_TIMEOUT_MS) > 0 ? Number(process.env.DSH_ACCEPTANCE_COMMAND_TIMEOUT_MS) : 300000
async function command(executable, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, executable === node ? [...runtimeArguments, ...args] : args, { cwd, env: executable === node ? { ...env, ...runtimeEnvironment } : env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; const timer = setTimeout(() => { child.kill(); reject(new Error('Package operation timed out')) }, commandTimeout)
    child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
    child.on('error', reject); child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(output.slice(-6000))) })
  })
}
const npmCli = resolve(process.execPath, '..', 'node_modules/npm/bin/npm-cli.js')
const packOutput = await command(process.execPath, [npmCli, 'pack', '--json', '--pack-destination', run], process.cwd(), process.env)
const jsonStart = Math.max(packOutput.lastIndexOf('\n['), packOutput.startsWith('[') ? 0 : -1)
if (jsonStart < 0) throw new Error(`npm pack did not return JSON: ${packOutput.slice(-1000)}`)
const [packed] = JSON.parse(packOutput.slice(jsonStart).trim())
// 发布内容白名单：根级文件、文档、lib/、locale/ 与预置 JDBC 桥接产物。
// 新增顶层文件必须登记到 RELEASE_ROOTS，其余路径一律视为泄漏的构建残留。
const RELEASE_ROOTS = new Set(['package.json', 'README.md', 'README.zh.md', 'LICENSE', 'NOTICE', 'SECURITY.md', 'cordis.patch.yml', 'icon.svg', 'dsh-database.cmd'])
const releaseFile = path => RELEASE_ROOTS.has(path) || path.startsWith('locale/') || path.startsWith('lib/') || path.startsWith('docs/')
for (const file of packed.files) assert.ok(releaseFile(file.path), `Unexpected release file: ${file.path}`)
const tarball = join(run, packed.filename)
await mkdir(profile, { recursive: true })
// Thin mode uses pure JS; explicitly decline the driver's optional native installation check.
// pnpm 11 otherwise exits before the Harness CLI can register the bundle.
await writeFile(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nallowBuilds:\n  oracledb: false\n')
if (process.env.DSH_TEST_ALLOW_VERSION) {
  await command(node, [cli, 'plugin', '--profile', 'web', 'allow-version', `${packed.name}@${packed.version}`, '--dsh-version', process.env.DSH_TEST_ALLOW_VERSION, '--accept-risk'], work, { ...process.env, DSH_HOME: run, DSH_TELEMETRY_DISABLED: '1' })
}
await writeFile(join(run, 'install.log'), await command(node, [cli, 'plugin', '--profile', 'web', 'add', tarball], work, { ...process.env, DSH_HOME: run, DSH_TELEMETRY_DISABLED: '1' }))
const installedPath = await realpath(join(profile, 'node_modules/dsh-db-suite'))
assert.ok(installedPath.startsWith(profile), 'Plugin must resolve inside the installed profile, never the source checkout')
const timestamp = new Date().toISOString()
await writeFile(join(run, 'storages/workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 2 }, global: { initialized: true, workspaceIds: ['database-acceptance'], archivedSessionIds: [] }, tables: { workspaces: { 'database-acceptance': { path: work, title: 'Database M0 验证', sessionIds: [], createdAt: timestamp, updatedAt: timestamp } } } }))
assert.ok(JSON.parse(await readFile(join(profile, 'package.json'), 'utf8')).dsh.profile.bundles.includes('dsh-db-suite'), 'CLI must register the plugin bundle')
const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve)); const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve))
const child = spawn(node, [...runtimeArguments, cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port)], { cwd: work, windowsHide: true, env: { ...process.env, ...runtimeEnvironment, DSH_HOME: run, DSH_DATABASE_NO_MERGE: '1', DSH_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
let log = '', failure, browser, page, stage = 'boot host'
const pageErrors = [], consoleErrors = [], serverErrors = []
child.stdout.on('data', chunk => { log += chunk }); child.stderr.on('data', chunk => { log += chunk }); child.on('error', error => { failure = error })
const desktopManifest = await readFile(join(desktop, 'package.json'), 'utf8').then(JSON.parse).catch(() => null)
const installedHarness = electronRuntime ? (await command(node, [cli, '--version'], work, { ...process.env, DSH_HOME: run, DSH_TELEMETRY_DISABLED: '1' })).trim().split(/\r?\n/).filter(Boolean).pop() : JSON.parse(await readFile(join(desktop, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version
const report = { status: 'RUNNING', installedDesktop: desktopManifest?.version || (electronRuntime ? 'ASAR_NODE_RUNTIME' : 'NOT_AVAILABLE_ASAR'), installedHarness, databaseExecution: 'ALPHA_CONTROLLED_MAINTENANCE_UNVERIFIED', realDatabase: 'NOT_RUN', liveDesktopRestart: 'NOT_RUN', checks: [] }
try {
  let url
  const deadline = Date.now() + 55000
  while (Date.now() < deadline) {
    if (failure) throw failure
    assert.equal(child.exitCode, null, 'isolated Harness exited before ready')
    url = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/)?.[1]
    if (url) break
    await delay(250)
  }
  assert.ok(url, 'Harness URL not emitted')
  const origin = new URL(url).origin
  const unauthorized = await fetch(`${origin}/plugins/database/status?conversationId=unknown`)
  assert.equal(unauthorized.status, 401)
  report.checks.push('Uncredentialed plugin HTTP request rejected by real host authentication')
  browser = await launchBrowser({  headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } })
  page = await context.newPage()
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('response', response => { if (response.status() >= 500 && new URL(response.url()).pathname.startsWith('/plugins/database/')) serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`) })
  stage = 'open workspace'
  await page.goto(url)
  await dismissHarnessOnboarding(page)
  stage = 'mount conversation sidebar'
  const mountedSidebar = page.locator('[data-sidebar-right-session]:not([hidden])').first()
  if (!await mountedSidebar.count()) {
    const chooseWorkspace = page.getByRole('button', { name: '选择工作区', exact: true })
    if (await chooseWorkspace.isVisible().catch(() => false)) {
      await chooseWorkspace.click()
      await page.getByText('Database M0 验证', { exact: true }).last().click()
    }
  }
  const savedSession = page.getByText('新会话', { exact: true }).last()
  if (await savedSession.count()) await savedSession.click()
  await mountedSidebar.waitFor({ state: 'attached', timeout: 20000 })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  stage = 'open database sidebar'
  await openDatabaseWorkbench(page)
  const panel = page.getByText('选择或添加数据库连接', { exact: true })
  await panel.waitFor({ timeout: 15000 })
  report.checks.push('Database tab opens from a mounted DSH conversation')
  await page.screenshot({ path: join(run, 'host-workbench.png') })
  assert.equal(await page.getByText('ORD-20260912-0081', { exact: true }).count(), 0)
  report.checks.push('Real Loader mounted host and client; no fixture data in real DSH surface')
  const sessionId = await panel.locator('xpath=ancestor-or-self::*[@data-conversation][1]').getAttribute('data-conversation')
  assert.ok(sessionId)
  const reply = await page.evaluate(async sessionId => { const response = await fetch('/plugins/database/status?conversationId=' + encodeURIComponent(sessionId)); return { status: response.status, body: await response.json() } }, sessionId)
  assert.equal(reply.status, 200); assert.equal(reply.body.executionEnabled, true)
  const nonexistent = await page.evaluate(async () => (await fetch('/plugins/database/status?conversationId=missing')).status)
  assert.equal(nonexistent, 404)
  report.checks.push('Authenticated browser status bound to a real host session; unknown session denied')
  assert.equal((await fetch(`${origin}/plugins/database/connections?conversationId=${encodeURIComponent(sessionId)}`)).status, 401)
  const connectionApiChecks = await page.evaluate(async sessionId => {
    const endpoint = '/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId)
    const list = await fetch(endpoint)
    const invalid = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'test', input: {} }) })
    const missing = await fetch('/plugins/database/connections?conversationId=missing')
    return { list: list.status, body: await list.json(), invalid: invalid.status, missing: missing.status }
  }, sessionId)
  assert.equal(connectionApiChecks.list, 200)
  assert.deepEqual(connectionApiChecks.body.connections, [])
  assert.equal(connectionApiChecks.invalid, 400)
  assert.equal(connectionApiChecks.missing, 404)
  report.checks.push('Real host connection API enforces authentication, rejects invalid input and denies unknown conversations')
  const executionList = await page.evaluate(async sessionId => {
    const response = await fetch('/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'execution-list' }) })
    return { status: response.status, body: await response.json() }
  }, sessionId)
  assert.equal(executionList.status, 200)
  assert.ok(Array.isArray(executionList.body.items))
  report.checks.push('Authenticated execution-list is conversation-scoped; live AI tool/callId correlation remains NOT_RUN')
  const assistantSession = await page.evaluate(async () => {
    const response = await fetch('/plugins/database/chat/session', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
    return { status: response.status, body: await response.json().catch(() => ({})) }
  })
  assert.equal(assistantSession.status, 200, JSON.stringify(assistantSession.body))
  assert.equal(typeof assistantSession.body.sessionId, 'string')
  assert.ok(assistantSession.body.sessionId.length > 0)
  report.checks.push('Authenticated browser created a database assistant side session through the dynamically registered preset')
  const assistantMemory = await page.evaluate(async () => {
    const response = await fetch('/plugins/database/assistant-memory')
    return { status: response.status, body: await response.json().catch(() => ({})) }
  })
  assert.equal(assistantMemory.status, 200)
  assert.equal(Array.isArray(assistantMemory.body.entries), true)
  report.checks.push('Database assistant memory route responds in real host')
  if (await panel.isVisible()) {
    report.checks.push('Database workbench entry remains idempotent in real DSH')
  } else {
    await openDatabaseWorkbench(page); await panel.waitFor()
    report.checks.push('Panel closes and reopens inside real DSH')
  }
  stage = 'verify native assistant composer'
  const assistantSqlite = join(work, 'assistant-ui.sqlite')
  await writeFile(assistantSqlite, '')
  const assistantConnect = await page.evaluate(async ({ sessionId, filePath }) => {
    const response = await fetch('/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'connect', input: { dialect: 'sqlite', name: 'assistant-ui', filePath, database: 'main', environment: 'sit' } }),
    })
    return { status: response.status, body: await response.json().catch(() => ({})) }
  }, { sessionId, filePath: assistantSqlite })
  assert.equal(assistantConnect.status, 200, JSON.stringify(assistantConnect.body))
  await page.reload()
  await dismissHarnessOnboarding(page)
  await openDatabaseWorkbench(page)
  await page.waitForTimeout(1200)
  const assistantConnectionRow = page.getByText('assistant-ui', { exact: true }).first()
  await assistantConnectionRow.waitFor({ timeout: 15000 })
  await assistantConnectionRow.click()
  await page.waitForTimeout(1000)
  const aiRail = page.locator('.db-detail-rail button[aria-label="AI"]').first()
  await aiRail.waitFor({ timeout: 15000 })
  await aiRail.click()
  const assistantPanel = page.locator('.plugin-chat-panel').first()
  await assistantPanel.waitFor({ timeout: 15000 })
  const nativeEditor = assistantPanel.locator('[contenteditable="true"]').first()
  await nativeEditor.waitFor({ timeout: 15000 })
  assert.equal(await assistantPanel.locator('.plugin-chat-composer, .plugin-chat-input, .plugin-chat-queue, .plugin-chat-model').count(), 0, '自绘输入条/队列/模型控件必须不存在')
  assert.equal(await assistantPanel.locator('textarea').count(), 0, '插件面板不应出现自绘 textarea')
  assert.equal(await assistantPanel.locator('.plugin-chat-entry').count(), 0, '助手会话内必须隐藏数据库入口按钮')
  assert.equal(await assistantPanel.getByText('标准模式', { exact: true }).count(), 0, 'side 会话必须隐藏 preset 切换控件')
  assert.ok((await assistantPanel.innerText()).includes('问数据库相关的问题…'), '原生输入条未显示插件占位文案')
  const nativeButtonLabels = await assistantPanel.locator('button').evaluateAll(list => list.map(button => button.getAttribute('aria-label') || (button.textContent || '').trim()))
  for (const label of ['添加文件或调用指令', '请选择模型', '发送消息']) {
    assert.ok(nativeButtonLabels.some(value => value.includes(label)), `原生输入条缺少控件: ${label}`)
  }
  report.checks.push('Assistant panel renders the host native composer (attachments/slash, access mode, model, send) with plugin placeholder, hides foreign input-bar entries, and has no custom composer, preset switch or database entry')
  const foreignEntryIsolation = await assistantPanel.evaluate(panel => {
    const results = []
    for (const side of ['left', 'right']) {
      const wrapper = panel.querySelector(`[data-slot="conversation.input.${side}"]`)
      if (wrapper === null) { results.push({ side, wrapper: false }); continue }
      const foreign = document.createElement('div')
      foreign.setAttribute('data-slot-item', '')
      foreign.setAttribute('data-plugin', 'acceptance-foreign-plugin')
      foreign.style.display = 'contents'
      foreign.textContent = '终端'
      wrapper.appendChild(foreign)
      const display = getComputedStyle(foreign).display
      foreign.remove()
      results.push({ side, wrapper: true, display })
    }
    return results
  })
  for (const result of foreignEntryIsolation) {
    assert.equal(result.wrapper, true, `助手面板缺少原生输入条 ${result.side} 槽位容器`)
    assert.equal(result.display, 'none', `助手面板必须隐藏其它插件注入输入条 ${result.side} 的入口`)
  }
  stage = 'verify native composer focus and session restore'
  await nativeEditor.click()
  await page.keyboard.type('你能做什么？')
  await page.keyboard.press('Enter')
  await delay(500)
  const focusAfterEnter = await page.evaluate(() => {
    const active = document.activeElement
    return { tag: active?.tagName, editable: active?.getAttribute?.('contenteditable') }
  })
  assert.equal(focusAfterEnter.tag, 'DIV')
  assert.equal(focusAfterEnter.editable, 'true')
  const storedAssistantSession = await page.evaluate(() => localStorage.getItem('plugin-chat:database:session'))
  assert.ok(storedAssistantSession && storedAssistantSession.startsWith('session-'), '侧会话 id 未写入 localStorage')
  report.checks.push('Native composer keeps focus in its contenteditable editor after Enter and stores the side session id for restore')
  await page.reload()
  await dismissHarnessOnboarding(page)
  await openDatabaseWorkbench(page)
  await page.waitForTimeout(1200)
  await page.getByText('assistant-ui', { exact: true }).first().click()
  await page.waitForTimeout(800)
  const aiRailAfterReload = page.locator('.db-detail-rail button[aria-label="AI"]').first()
  await aiRailAfterReload.waitFor({ timeout: 15000 })
  await aiRailAfterReload.click()
  const restoredPanel = page.locator('.plugin-chat-panel').first()
  await restoredPanel.waitFor({ timeout: 15000 })
  await page.waitForTimeout(1000)
  assert.equal(await page.evaluate(() => localStorage.getItem('plugin-chat:database:session')), storedAssistantSession)
  assert.equal(await restoredPanel.locator('.plugin-chat-home').count(), 0, '刷新后应恢复上次会话而不是新建空白会话')
  assert.ok((await restoredPanel.innerText()).includes('你能做什么？'), '刷新后未恢复上次会话消息')
  report.checks.push('Reload restores the previous database assistant side session from localStorage')
  if (process.env.DSH_TEST_DATABASES === '1') {
    for (const dialect of ['mysql', 'oracle']) report.checks.push(await installedBusiness(page, sessionId, dialect, run))
    report.realDatabase = process.env.DSH_TEST_EXISTING_ENV === '1'
      ? 'Existing local MySQL and Oracle 19c test instances: installed plugin read and controlled DML/DDL in isolated run namespaces; SID NOT_RUN'
      : 'MySQL 8.4.5 and Oracle Free 23 (19c NOT_RUN): installed plugin read and controlled DML/DDL acceptance'
    report.databaseExecution = process.env.DSH_TEST_EXISTING_ENV === '1' ? 'EXISTING_TEST_NAMESPACE_DML_DDL_VERIFIED' : 'DISPOSABLE_FIXTURE_DML_DDL_VERIFIED'
  }
  if (process.env.DSH_TEST_REDIS === '1') report.checks.push(await installedRedis(page, sessionId))
  if (process.env.DSH_TEST_KAFKA === '1') report.checks.push(await installedKafka(page, sessionId))
  if (process.env.DSH_TEST_NACOS === '1') report.checks.push(await installedNacos(page, sessionId, run))
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(serverErrors, [])
  report.checks.push('No browser page errors')
  report.status = 'PASS'
} catch (error) {
  report.status = 'FAIL'; report.error = error.message; report.stage = error.acceptanceStage || stage
  report.diagnostics = {
    ...(error.acceptanceDebug ? { acceptanceDebug: error.acceptanceDebug } : {}),
    guideEntryCount: page ? await page.locator('[data-sidebar-right-guide-entry="database"]').count().catch(() => 0) : 0,
    workspaceCount: page ? await page.getByText('Database M0 验证', { exact: true }).count().catch(() => 0) : 0,
    mountedSidebarCount: page ? await page.locator('[data-sidebar-right-session]:not([hidden])').count().catch(() => 0) : 0,
    sidebarTabs: page ? await page.getByRole('tab').allTextContents().then(items => items.map(value => value.trim()).filter(Boolean).slice(0, 12)).catch(() => []) : [],
    pageErrors: pageErrors.slice(0, 5).map(value => value.replace(/token=[^\s"']+/g, 'token=[REDACTED]').slice(0, 250)),
    consoleErrors: consoleErrors.slice(0, 5).map(value => value.replace(/token=[^\s"']+/g, 'token=[REDACTED]').slice(0, 250)),
    serverErrors: serverErrors.slice(0, 5),
  }
  await page?.screenshot({ path: join(run, 'failure.png') }).catch(() => {})
  if (page) await writeFile(join(run, 'page.txt'), await page.locator('body').innerText().catch(() => 'unavailable'))
  process.exitCode = 1
} finally {
  await browser?.close()
  child.kill()
  await writeFile(join(run, 'boot.log'), log.replace(/token=[^\s"']+/g, 'token=[REDACTED]'))
  await writeFile(join(run, 'report.json'), JSON.stringify(report, null, 2))
  await writeFile('artifacts/host/latest.json', JSON.stringify({ run, ...report }, null, 2))
  console.log(JSON.stringify({ run, ...report }, null, 2))
}
