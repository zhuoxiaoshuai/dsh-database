import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditLog } from '../../../src/host/audit-log.ts'

/** 固定时间源，避免测试依赖真实时钟。 */
const FIXED_NOW = () => new Date('2026-12-10T00:00:00.000Z')

/** 每个用例独立的临时目录，结束后递归清理。 */
async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-audit-log-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** 最小合法事件；用 overrides 覆盖单个字段。 */
function event(overrides = {}) {
  return {
    kind: 'write-allowed',
    source: 'sql',
    action: 'UPDATE app.users',
    outcome: 'allowed',
    ...overrides,
  }
}

function lines(text) {
  return text.split('\n').filter(line => line.length > 0)
}

test('should append events in call order when appending three times', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  for (const action of ['first', 'second', 'third']) {
    assert.equal(await log.append(event({ action })), true)
  }

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['first', 'second', 'third'])
  // 每条记录都必须固定落 actor，本轮只有 AI 通道。
  assert.deepEqual(records.map(record => record.actor), ['ai', 'ai', 'ai'])
  assert.deepEqual(records.map(record => record.at), [
    '2026-12-10T00:00:00.000Z',
    '2026-12-10T00:00:00.000Z',
    '2026-12-10T00:00:00.000Z',
  ])
})

test('should keep whole lines when twenty appends run concurrently', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })
  const actions = Array.from({ length: 20 }, (_, index) => `concurrent-${index}`)

  const results = await Promise.all(actions.map(action => log.append(event({ action }))))

  assert.deepEqual(results, new Array(20).fill(true))
  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.equal(records.length, 20)
  assert.deepEqual(records.map(record => record.action), actions)
})

test('should omit undefined fields and unknown keys when optional values are absent', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  // sql/parameters 是白名单外的字段，必须被丢弃；同时验证 undefined 不会写为 null。
  assert.equal(await log.append({
    ...event(),
    sql: 'SELECT secret FROM users',
    parameters: ['secret'],
  }), true)

  const record = JSON.parse(lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))[0])
  // actor 是必落字段，即使调用方没传也要出现。
  assert.deepEqual(Object.keys(record).sort(), ['action', 'actor', 'at', 'kind', 'outcome', 'source'])
  assert.equal(record.actor, 'ai')
  assert.equal(JSON.stringify(record).includes('secret'), false)
  assert.equal(JSON.stringify(record).includes('null'), false)
})

test('should force actor to ai when the caller omits or forges it', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  // 省略 actor：落盘仍固定为 'ai'。
  assert.equal(await log.append(event({ action: 'omitted' })), true)
  // 运行时伪造缺失（null）：兜底同样落 'ai'；类型层面只接受 'ai'，其他值不可达。
  assert.equal(await log.append(event({ action: 'forged', actor: null })), true)

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['omitted', 'forged'])
  assert.deepEqual(records.map(record => record.actor), ['ai', 'ai'])
})

test('should rotate into audit.1 when the current file reaches maxBytes', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, maxBytes: 100, now: FIXED_NOW })

  assert.equal(await log.append(event({ action: 'rotate-first' })), true)
  assert.equal(await log.append(event({ action: 'rotate-second' })), true)

  const current = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  const history = lines(await readFile(join(directory, 'audit.1.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.equal(current.length, 1)
  assert.equal(history.length, 1)
  assert.equal(current[0].action, 'rotate-second')
  assert.equal(history[0].action, 'rotate-first')
})

test('should keep at most two history files when keepFiles is 2', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, maxBytes: 1, keepFiles: 2, now: FIXED_NOW })

  for (let index = 0; index < 6; index += 1) {
    assert.equal(await log.append(event({ action: `retain-${index}` })), true)
  }

  const history = (await readdir(directory)).filter(name => /^audit\.\d+\.jsonl$/.test(name))
  assert.deepEqual(history.sort(), ['audit.1.jsonl', 'audit.2.jsonl'])
  const current = JSON.parse(lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))[0])
  const oldest = JSON.parse(lines(await readFile(join(directory, 'audit.2.jsonl'), 'utf8'))[0])
  assert.equal(current.action, 'retain-5')
  assert.equal(oldest.action, 'retain-3')
})

test('should return false and report once when the directory is an existing file', async t => {
  const directory = await tempDirectory(t)
  const blocked = join(directory, 'blocked')
  await writeFile(blocked, 'not a directory', 'utf8')
  const errors = []
  const log = createAuditLog({
    directory: blocked,
    now: FIXED_NOW,
    onError: message => errors.push(message),
  })

  assert.equal(await log.append(event()), false)
  assert.equal(await log.append(event()), false)
  assert.equal(errors.length, 1)

  // 修复目录后仍要继续尝试，不能因为曾经失败就永久熔断。
  await rm(blocked, { force: true })
  await mkdir(blocked, { recursive: true })
  assert.equal(await log.append(event({ action: 'recovered' })), true)
  const record = JSON.parse(lines(await readFile(join(blocked, 'audit.jsonl'), 'utf8'))[0])
  assert.equal(record.action, 'recovered')
  assert.equal(errors.length, 1)
})

test('should keep both writers when two instances append to the same directory', async t => {
  const directory = await tempDirectory(t)
  const first = createAuditLog({ directory, now: FIXED_NOW })
  const second = createAuditLog({ directory, now: FIXED_NOW })

  assert.equal(await first.append(event({ action: 'from-first' })), true)
  assert.equal(await second.append(event({ action: 'from-second' })), true)

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['from-first', 'from-second'])
})
