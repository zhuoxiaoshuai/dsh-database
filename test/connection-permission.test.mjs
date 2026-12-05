import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, globSync } from 'node:fs'
import { canManualWrite, canAiWrite, normalizeEnvironment, environmentLabel } from '../src/shared/connection-permission.ts'

test('normalizeEnvironment maps legacy values and keeps missing environments unset', () => {
  assert.equal(normalizeEnvironment('dev'), 'sit')
  assert.equal(normalizeEnvironment('test'), 'sit')
  assert.equal(normalizeEnvironment('staging'), 'uat')
  assert.equal(normalizeEnvironment('sit'), 'sit')
  assert.equal(normalizeEnvironment('uat'), 'uat')
  assert.equal(normalizeEnvironment('pvt'), 'pvt')
  // 生产环境已取消：存量 prod 不再归入 PVT，降级为未设置（只读）。
  assert.equal(normalizeEnvironment('prod'), 'unset')
  // 缺失环境不再静默回落 UAT：保持未设置，界面提示用户显式选择。
  assert.equal(normalizeEnvironment(''), 'unset')
  assert.equal(normalizeEnvironment(undefined), 'unset')
  assert.equal(normalizeEnvironment('unknown'), 'unset')
})

test('manual writes are allowed on sit and uat only', () => {
  assert.equal(canManualWrite('sit'), true)
  assert.equal(canManualWrite('dev'), true)
  assert.equal(canManualWrite('uat'), true)
  assert.equal(canManualWrite('staging'), true)
  assert.equal(canManualWrite('pvt'), false)
  assert.equal(canManualWrite('prod'), false)
  assert.equal(canManualWrite('unset'), false)
  assert.equal(canManualWrite(''), false)
})

test('AI writes are allowed on sit only', () => {
  assert.equal(canAiWrite('sit'), true)
  assert.equal(canAiWrite('dev'), true)
  assert.equal(canAiWrite('uat'), false)
  assert.equal(canAiWrite('staging'), false)
  assert.equal(canAiWrite('pvt'), false)
  assert.equal(canAiWrite('prod'), false)
  assert.equal(canAiWrite('unset'), false)
  assert.equal(canAiWrite(''), false)
})

test('environment labels never promise a capability the gates deny', () => {
  // 守卫「文案说能写、闸门不让写」这一类矛盾：权限矩阵与文案必须同源，任何环境都不得例外。
  const matrix = {
    sit: { manual: true, ai: true },
    uat: { manual: true, ai: false },
    pvt: { manual: false, ai: false },
    unset: { manual: false, ai: false },
  }
  for (const [env, expected] of Object.entries(matrix)) {
    assert.equal(canManualWrite(env), expected.manual, `${env} 人工写入权限与矩阵不符`)
    assert.equal(canAiWrite(env), expected.ai, `${env} AI 写入权限与矩阵不符`)
  }
  assert.match(environmentLabel.sit, /AI 与人工均可读写/)
  assert.match(environmentLabel.uat, /AI 只读，人工可读写/)
  // PVT/unset 的人工 SQL 通道没有环境闸门（按账号权限），只有网格与结构维护被 canManualWrite 挡住；
  // 文案必须如实区分这两者，不能笼统写「人工只读」。
  assert.match(environmentLabel.pvt, /AI 只读；人工 SQL 按账号权限，网格与结构维护只读/)
  assert.match(environmentLabel.unset, /AI 只读；人工 SQL 按账号权限，网格与结构维护只读/)
})

test('environment select options render the shared labels instead of literals', () => {
  // 标签一旦在别处硬编码就会与闸门漂移：连接表单曾硬编码第二份，
  // 在 PVT 已改为人工只读后仍显示「人工 SQL 可写」。
  // 只看 <option value="sit|uat|pvt|unset">：写入确认弹窗里的「SIT · 连接名」是目标串，不是标签。
  const root = new URL('../', import.meta.url)
  const offenders = []
  for (const file of globSync('src/**/*.{ts,tsx}', { cwd: root })) {
    const text = readFileSync(new URL(file, root), 'utf8')
    for (const match of text.matchAll(/<option value="(?:sit|uat|pvt|unset)"[^>]*>([^<]*)</g)) {
      if (!match[1].includes('{')) offenders.push(`${file}: ${match[1].trim()}`)
    }
  }
  assert.deepEqual(offenders, [], `环境选项文案被硬编码：${offenders.join(', ')}`)
})
