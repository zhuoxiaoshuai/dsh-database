import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

// Kafka 内部 Topic「消息读取」页首屏提示占用测量：真实 KafkaOverview + 真实 style.css。
// 同一脚本在改前/改后各跑一次，输出 getBoundingClientRect 与截图，便于逐项对照。
const outdir = resolve(process.env.KAFKA_READ_OUT || 'artifacts/ui/kafka-message-read')
const label = process.env.KAFKA_READ_LABEL || 'run'
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'kafka-message-read-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/client/style.css'
      import { KafkaOverview } from './src/client/kafka/overview.tsx'

      const width = Number(new URLSearchParams(location.search).get('w') || 1024)
      // 与截图同构：内部 Topic、50 个分区、副本因子 1，读取结果只有一个值 "0"。
      const partitions = Array.from({ length: 50 }, (_, index) => ({ partition: index, leader: 1, low: '0', high: '12', replicas: [1], isr: [1], health: '正常' }))
      const peek = { kind: 'peek', topic: '__consumer_offsets', partition: 0, start: '0', high: '1', low: '0', elapsedMs: 7, complete: true,
        messages: [{ offset: '0', timestamp: '2026-11-10T02:00:00.000Z', key: { kind: 'null', length: 0 }, value: { kind: 'text', length: 1, text: '0' }, headers: {} }] }
      const bridge = {
        tables: () => [], execute: async () => ({}), executeText: async (_connection, text) => (String(text).startsWith('PEEK') ? peek : { result: { type: 'string', value: 'PONG' } }),
        explorer: async (_connection, action, input) => {
          if (action === 'list') return { nodes: [{ ref: 'topic:__consumer_offsets', title: '__consumer_offsets', kind: 'topic', hasChildren: false }], complete: true }
          const ref = (input && input.ref) || ''
          if (ref.startsWith('topic:')) return { kind: 'describe', topic: '__consumer_offsets', partitions, collectedAt: '2026-11-10T02:00:00.000Z' }
          return { kind: 'topic-groups', topic: '__consumer_offsets', associations: [], complete: true, failed: 0, scanned: 0 }
        },
        executions: async () => ({ items: [] }), templates: async () => ({ items: [] }),
      }
      const connection = { id: 'kafka', generation: 'g1', name: 'kafka', dialect: 'kafka', environment: 'sit', database: '', live: true, health: 'ready' }
      createRoot(document.getElementById('app')).render(
        <div className="db-workbench db-scheme-light" data-instance="main" style={{ width, height: '100%', display: 'flex', flexDirection: 'column' }}>
          <KafkaOverview bridge={bridge} connection={connection} catalog="topics" onUse={() => {}} />
        </div>,
      )
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1024, height: 900 } })
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/?w=1024`)
  await page.getByRole('button', { name: '__consumer_offsets', exact: true }).click()
  await page.getByRole('columnheader', { name: '副本', exact: true }).waitFor()
  await page.getByRole('button', { name: '消息', exact: true }).click()
  await page.getByRole('button', { name: '读取消息', exact: true }).click()
  await page.getByText('已到达本次读取上界', { exact: false }).waitFor()
  await page.evaluate(() => document.fonts.ready)

  const metrics = await page.evaluate(() => {
    const box = element => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80), top: +rect.top.toFixed(1), bottom: +rect.bottom.toFixed(1),
        height: +rect.height.toFixed(1), width: +rect.width.toFixed(1), fontSize: style.fontSize, lineHeight: style.lineHeight,
        fontFamily: style.fontFamily.split(',')[0], fontWeight: style.fontWeight, color: style.color,
        paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, marginTop: style.marginTop, marginBottom: style.marginBottom }
    }
    const visible = element => !!element && element.getBoundingClientRect().height > 0
    const detail = document.querySelector('.db-kafka-overview-detail')
    const results = [...document.querySelectorAll('.db-kafka-results')].find(visible)
    const message = [...document.querySelectorAll('.db-kafka-message')].find(visible)
    const valueCode = message && message.querySelector('code')
    const valueRow = message && [...message.querySelectorAll('p')].find(item => /^Value/.test(item.textContent || ''))
    const resultChildren = results ? [...results.children] : []
    const buttons = results ? [...results.querySelectorAll(':scope > button')].map(item => item.textContent.trim()) : []
    const resultsTop = results ? results.getBoundingClientRect().top : 0
    const resultsBottom = results ? results.getBoundingClientRect().bottom : 0
    const valueTop = valueCode ? valueCode.getBoundingClientRect().top : 0
    const valueBottom = valueCode ? valueCode.getBoundingClientRect().bottom : 0
    return {
      viewport: { width: innerWidth, height: innerHeight },
      detail: box(detail), heading: box(document.querySelector('.db-kafka-overview-detail .db-resource-heading')),
      headingSummary: box(document.querySelector('.db-kafka-overview-detail .db-resource-summary')),
      internalNote: box(document.querySelector('.db-kafka-overview-detail .db-info-note')),
      headingActions: [...document.querySelectorAll('.db-kafka-overview-detail .db-resource-heading .db-resource-actions button')].map(item => item.textContent.trim() || item.getAttribute('aria-label')),
      tabs: box(document.querySelector('.db-kafka-tabs')),
      formSection: box(document.querySelector('.db-resource-section-form')),
      formNote: box(document.querySelector('.db-resource-section-form .db-muted')),
      formButtons: [...document.querySelectorAll('.db-resource-section-form button')].map(item => item.textContent.trim()),
      results: box(results),
      resultChildren: resultChildren.map(box),
      resultButtons: buttons,
      message: box(message), messageSummary: box(document.querySelector('.db-kafka-msg-item > summary')),
      valueRow: box(valueRow), valueCode: box(valueCode),
      actionsDisclosure: box(document.querySelector('.db-kafka-tools')),
      hintsAboveValue: +(valueTop - resultsTop).toFixed(1),
      hintsBelowValue: +(resultsBottom - valueBottom).toFixed(1),
      rowsAboveValue: resultChildren.filter(item => item.getBoundingClientRect().top < valueTop).map(item => (item.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)),
    }
  })
  const detail = page.locator('.db-kafka-overview-detail')
  await detail.screenshot({ path: resolve(outdir, `${label}-detail.png`) })
  await page.screenshot({ path: resolve(outdir, `${label}-full.png`) })
  // 展开结果“操作”折叠：确认导出/下一段/复制排障摘要全部在折叠体内，且不侵占结果摘要行。
  await page.locator('.db-kafka-result-actions > summary').click()
  const expanded = await page.evaluate(() => {
    const body = document.querySelector('.db-kafka-result-actions-body')
    const meta = document.querySelector('.db-kafka-result-meta')
    return { bodyHeight: body ? +body.getBoundingClientRect().height.toFixed(1) : 0,
      metaHeight: meta ? +meta.getBoundingClientRect().height.toFixed(1) : 0,
      actions: body ? [...body.querySelectorAll('button')].map(item => item.textContent.trim()) : [] }
  })
  await detail.screenshot({ path: resolve(outdir, `${label}-actions-open.png`) })
  await writeFile(resolve(outdir, `${label}.json`), JSON.stringify({ label, metrics, expanded, errors }, null, 2))
  console.log(JSON.stringify({ label, outdir, metrics, expanded, errors }, null, 2))
} finally {
  await browser.close()
  server.close()
}
