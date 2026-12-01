import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'

const directory = resolve('artifacts/ui/redis-write-owner')
await mkdir(directory, { recursive: true })
await build({ stdin: { resolveDir: resolve('.'), loader: 'tsx', contents: `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { RedisOverview } from './src/client/redis/overview.tsx'
import { RedisKeyCard } from './src/client/redis/key-card.tsx'
import './src/client/style.css'
const writes = [], probes = []
const bridge = {
  mode: 'host', tables: () => [], execute: async () => ({}),
  explorer: async (_connection, _action, input) => ({ nodes: (input.database === '0' ? ['shared', 'old'] : ['shared', 'old']).map(title => ({ ref: 'key:' + title, title, kind: 'key' })), complete: true }),
  redis: async (_connection, _action, input) => {
    if (input.operation === 'read') return { key: input.key, keyType: 'string', ttl: -1, value: { result: { type: 'string', value: 'value' } } }
    return new Promise(resolve => writes.push({ input, resolve }))
  },
}
function Overview() {
  const [database, setDatabase] = useState('0')
  window.ownerProbe = { setDatabase, writes, resolveWrite(index, value) { writes[index].resolve(value) } }
  return <div className="db-workbench"><div className="db-source-workspace" style={{ height: '100%', width: '100%' }}><RedisOverview bridge={bridge} connection={{ id: 'redis', generation: 'g1', name: 'Redis', dialect: 'redis', database: '0', environment: 'sit', live: true, health: 'ready' }} database={database} /></div></div>
}
function Card() {
  const [owner, setOwner] = useState('key-a')
  window.cardProbe = { setOwner, probes, resolveProbe(index, value) { probes[index].resolve(value) } }
  return <RedisKeyCard kind="bloom" owner={owner} card={{ count: 1, lines: [] }} onAdd={() => {}} onExists={value => new Promise(resolve => probes.push({ value, resolve }))} />
}
createRoot(document.getElementById('app')).render(<><div id="overview"><Overview /></div><div id="card"><Card /></div></>)
` }, bundle: true, format: 'esm', outfile: resolve(directory, 'fixture.js') })
await writeFile(resolve(directory, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}#overview{height:600px}</style><div id="app"></div><script type="module" src="/fixture.js"></script>')
const { createServer } = await import('node:http')
const { readFile } = await import('node:fs/promises')
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://fixture').pathname
  const file = path === '/fixture.js' ? 'fixture.js' : path === '/fixture.css' ? 'fixture.css' : 'index.html'
  response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
  response.end(await readFile(resolve(directory, file)))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.locator('button[data-title="shared"]').waitFor()
  await page.getByRole('button', { name: '新建 Key', exact: true }).click()
  await page.getByLabel('Key', { exact: true }).fill('late-created')
  await page.getByLabel('初始值').fill('new')
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await page.waitForFunction(() => window.ownerProbe.writes.length === 1)
  await page.evaluate(() => window.ownerProbe.setDatabase('1'))
  await page.locator('button[data-title="shared"]').waitFor()
  await page.evaluate(() => window.ownerProbe.resolveWrite(0, { result: { result: { type: 'string', value: 'OK' } } }))
  await page.waitForTimeout(50)
  assert.equal(await page.locator('button[data-title="late-created"]').count(), 0, 'stale create must not enter the new database')

  await page.evaluate(() => window.ownerProbe.setDatabase('0'))
  await page.locator('button[data-title="old"]').waitFor()
  await page.locator('button[data-title="old"]').click()
  await page.getByRole('button', { name: '更多 Key 操作' }).click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  await page.getByRole('button', { name: '删除 Key', exact: true }).click()
  await page.waitForFunction(() => window.ownerProbe.writes.length === 2)
  await page.evaluate(() => window.ownerProbe.setDatabase('1'))
  await page.locator('button[data-title="old"]').waitFor()
  await page.evaluate(() => window.ownerProbe.resolveWrite(1, { result: { result: { type: 'integer', value: '1' } } }))
  await page.waitForTimeout(50)
  assert.equal(await page.locator('button[data-title="old"]').count(), 1, 'stale delete must not hide the same key in the new database')

  const probe = page.getByLabel('是否存在', { exact: true })
  await probe.fill('member-a')
  await page.getByRole('button', { name: '是否存在', exact: true }).click()
  await page.waitForFunction(() => window.cardProbe.probes.length === 1)
  await page.evaluate(() => window.cardProbe.setOwner('key-b'))
  await page.waitForFunction(() => document.querySelector('[aria-label="是否存在"]')?.value === '')
  assert.equal(await probe.inputValue(), '')
  await page.evaluate(() => window.cardProbe.resolveProbe(0, '存在'))
  await page.waitForTimeout(50)
  assert.equal(await page.getByText('存在', { exact: true }).count(), 0, 'late answer must not cross key owners')

  await probe.fill('member-b')
  await page.getByRole('button', { name: '是否存在', exact: true }).click()
  await page.waitForFunction(() => window.cardProbe.probes.length === 2)
  await probe.fill('member-c')
  await page.evaluate(() => window.cardProbe.resolveProbe(1, '不存在'))
  await page.waitForTimeout(50)
  assert.equal(await page.getByText('不存在', { exact: true }).count(), 0, 'late answer must not outlive its probe')
  assert.deepEqual(errors, [])
  const report = { status: 'PASS', checks: ['stale create isolated by database', 'stale delete isolated by database', 'card state reset by key owner', 'late Bloom answer rejected'], liveRedis: 'NOT_RUN', pageErrors: errors }
  await writeFile(resolve(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  await page.close()
  await browser.close()
  await new Promise(done => server.close(done))
}
