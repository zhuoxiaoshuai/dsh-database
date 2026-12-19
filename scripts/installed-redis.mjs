import { installedApi } from './lib/installed-api.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { createClient } from 'redis'
import { existingTestContainer, requiredTestSecret, reuseTestEnvironment } from './existing-test-environment.mjs'

const exec = promisify(execFile)
const docker = async args => (await exec('docker', args, { windowsHide: true, timeout: 30000, maxBuffer: 1048576 })).stdout.trim()

/** Real installed DSH/Web UI against an owned, disposable Redis instance. */
export async function installedRedis(page, sessionId) {
  const marker = randomUUID(), label = 'dsh.database.redis.acceptance'
  const reuse = reuseTestEnvironment(), key = `dsh:web:${marker}:fixture`, prefix = key.slice(0, -3)
  let id, port, username = '', password = '', stage = 'start Redis fixture'
  try {
    if (reuse) {
      stage = 'existing Redis test credentials'
      password = requiredTestSecret('DSH_TEST_REDIS_PASSWORD')
      username = process.env.DSH_TEST_REDIS_USERNAME || ''
      port = (await existingTestContainer('redis', 6379)).port
    }
    else {
      id = await docker(['run', '--detach', '--label', `${label}=${marker}`, '--publish', '127.0.0.1::6379', 'redis:alpine', 'redis-server', '--save', '', '--appendonly', 'no'])
      assert.match(id, /^[a-f0-9]{64}$/)
      port = Number((await docker(['port', id, '6379/tcp'])).match(/127\.0\.0\.1:(\d+)/)?.[1])
    }
    assert.ok(port)
    const api = installedApi(page, sessionId)
    stage = 'new Redis connection form'
    await page.getByRole('button', { name: '添加连接', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建数据库连接' })
    await dialog.locator('.db-connection-pick-card').filter({ hasText: 'Redis' }).click()
    await dialog.getByLabel('连接名称 · 可选').fill('Redis Web acceptance')
    await dialog.getByLabel('主机地址').fill('127.0.0.1')
    await dialog.getByLabel('端口').fill(String(port))
    await dialog.getByLabel('DB 编号').fill('0')
    if (password) {
      await dialog.getByLabel(/^用户名/).fill(username)
      await dialog.getByLabel(/^密码/).fill(password)
    }
    await dialog.getByRole('button', { name: '连接', exact: true }).click()
    const redis = page.locator('[aria-label="Redis 工作区"]')
    await redis.waitFor({ timeout: 15000 })
    stage = 'Redis command and Key browser'
    // 命令台页签不是常驻 tab，由页签条左侧的「＋」直接打开（单动作入口，不再弹菜单）。
    await redis.getByRole('button', { name: '新建任务' }).click()
    const commandEditor = redis.getByLabel('Redis 命令')
    await commandEditor.fill('PI')
    await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'PING' }).first().waitFor()
    await commandEditor.press('Enter')
    assert.equal(await commandEditor.textContent(), 'PING')
    await commandEditor.press('ControlOrMeta+Enter')
    await redis.getByText('PONG', { exact: false }).first().waitFor()
    await commandEditor.fill(`SET ${key} ready`)
    await redis.getByRole('button', { name: '执行', exact: true }).click()
    stage = 'Redis Key completion on installed Web'
    await commandEditor.fill(`GET ${prefix}`)
    await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: key }).first().waitFor({ timeout: 10000 })
    await commandEditor.press('Enter')
    assert.equal(await commandEditor.textContent(), `GET ${key}`)
    await commandEditor.press('ControlOrMeta+Enter')
    await redis.getByText('ready', { exact: true }).first().waitFor()
    assert.match(await redis.locator('.db-command-hint').textContent(), /中文|读取|Key/)
    stage = 'Redis Key browser'
    await redis.getByRole('tab', { name: '总览' }).click()
    const keyDrawerButton = redis.getByRole('button', { name: '打开 Key 列表' })
    if (await keyDrawerButton.isVisible()) await keyDrawerButton.click()
    await redis.getByRole('textbox', { name: '搜索 Key' }).fill(`dsh:web:${marker}:*`)
    await redis.getByRole('button', { name: '重新扫描' }).click()
    // 完整 Key 由树行 data-title 承载（title 现在只在裁切时挂载）。
    await redis.locator(`.db-search-tree-body button[data-title="${key}"]`).click()
    await redis.getByText('String', { exact: true }).waitFor()
    await redis.locator('.db-redis-key-toolbar').getByText(/^TTL /).waitFor()
    const listed = await api({ action: 'execution-list' })
    assert.equal(listed.status, 200)
    const manual = listed.body.items.filter(item => item.initiator === 'user' && item.operation === 'redis_execute' && item.connectionName === 'Redis Web acceptance')
    assert.equal(manual.length, 3, 'PING, SET and GET each create one manual execution record')
    assert.deepEqual(manual.map(item => item.title).sort(), ['Redis GET', 'Redis PING', 'Redis SET'])
    assert.ok(!JSON.stringify(manual).includes(key), 'history must not persist command arguments')
    assert.ok(manual.every(item => item.resultPersisted === false))
    const connection = (await page.evaluate(async sessionId => (await (await fetch('/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId))).json()).connections, sessionId)).find(item => item.name === 'Redis Web acceptance')
    assert.ok(connection?.generation)
    const mismatch = await api({ action: 'catalog', id: connection.id, generation: connection.generation, input: { kind: 'schemas' } })
    assert.notEqual(mismatch.status, 200)
    stage = 'Redis shared AI document'
    await redis.getByRole('tab', { name: 'AI Query' }).click()
    await redis.getByLabel('Redis 命令').fill('PING')
    await redis.getByRole('button', { name: '执行当前内容', exact: true }).first().click()
    await redis.getByText('PONG', { exact: false }).first().waitFor()
    await redis.getByRole('button', { name: '归还 AI' }).click()
    stage = 'Redis shared knowledge'
    // 经验库已并入对象页签的「查询」分类，不再单独占页签。
    await redis.locator('.db-query-tab[data-tab-kind="objects"] button[role=tab]').first().click()
    await redis.getByRole('tab', { name: '查询', exact: true }).click()
    await redis.getByLabel('Redis 命令').fill(`GET ${key}`)
    await redis.getByLabel('标题').fill('Redis fixture GET')
    await redis.getByRole('button', { name: '保存', exact: true }).click()
    await redis.getByText('Redis fixture GET', { exact: true }).first().waitFor()
    // 命令台页签与 SQL 查询同壳：名字是「连接名 N」，按 kind 定位而不是按文案。
    await redis.locator('.db-query-tab[data-tab-kind="query"] button[role=tab]').first().click()
    await commandEditor.fill(reuse ? `DEL ${key}` : 'FLUSHDB')
    await redis.getByRole('button', { name: '执行', exact: true }).click()
    return 'Redis installed Web UI: connection form, command, SCAN, Key details, AI document, knowledge, history and SQL/Redis isolation passed'
  } catch (error) {
    error.acceptanceStage = stage
    if (stage === 'Redis Key completion on installed Web') {
      error.acceptanceDebug = await page.evaluate(async ({ sessionId, prefix }) => {
        const base = '/plugins/database/connections?conversationId=' + encodeURIComponent(sessionId)
        const listed = await (await fetch(base)).json()
        const connection = listed.connections?.find(item => item.name === 'Redis Web acceptance')
        let suggest
        if (connection) {
          const response = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'redis-key-suggest', id: connection.id, generation: connection.generation, input: { prefix } }) })
          const body = await response.json().catch(() => ({}))
          suggest = { status: response.status, count: Array.isArray(body.keys) ? body.keys.length : undefined, error: String(body.error || '').slice(0, 120) }
        }
        return { live: connection?.live, generationPresent: !!connection?.generation, suggest,
          hint: document.querySelector('.db-command-hint')?.textContent?.slice(0, 200),
          tooltips: [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map(node => node.textContent?.slice(0, 80)).slice(0, 8) }
      }, { sessionId, prefix }).catch(() => ({ unavailable: true }))
    }
    throw error
  } finally {
    if (reuse && port) {
      const cleanup = createClient({ username: username || undefined, password, socket: { host: '127.0.0.1', port, connectTimeout: 3000, reconnectStrategy: false } })
      cleanup.on('error', () => {})
      try { await cleanup.connect(); await cleanup.del(key) } finally { if (cleanup.isOpen) cleanup.destroy() }
    }
    if (id) await docker(['rm', '--force', id]).catch(() => {})
  }
}
