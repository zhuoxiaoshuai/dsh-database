import { launchBrowser } from './lib/browser.mjs'
import assert from 'node:assert/strict'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve('artifacts/ui/kafka-catalog-tree')
await mkdir(outdir, { recursive: true })
await build({
  stdin: { resolveDir: resolve('.'), sourcefile: 'kafka-catalog-tree-fixture.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
    import './src/client/style.css'

    const kafka = {
      id: 'kafka-fixture', generation: 'g1', name: 'Kafka · 127.0.0.1', dialect: 'kafka',
      environment: 'sit', database: '', live: true, health: 'ready',
    }
    const redis = {
      id: 'redis-fixture', generation: 'g1', name: 'Redis · local', dialect: 'redis',
      environment: 'sit', database: '0', databases: ['0', '1', '2'], version: '7', live: true, health: 'ready',
    }
    const mysql = {
      id: 'mysql-fixture', generation: 'g1', name: 'MySQL · local', dialect: 'mysql',
      environment: 'sit', database: 'app', version: '8', live: true, health: 'ready',
    }
    const aiDocument = { sourceId: 'kafka', text: '', context: {}, revision: 1, controller: 'ai' }
    const probe = { failDetails: false, calls: [] }
    window.kafkaTreeFixture = probe
    const bridge = {
      mode: 'host', connections: [kafka], tables: () => [],
      execute: async () => { throw new Error('unused') },
      executeText: async () => ({kind:'peek',topic:'orders',partition:0,start:'0',low:'0',high:'1',complete:true,messages:[{offset:'0',timestamp:'1',key:{kind:'text',text:'order-1',length:7},value:{kind:'text',text:'inspection-message',length:18},headers:{trace:{kind:'text',text:'trace-1',length:7}}}]}),
      catalog: async (item, input) => {
        if (item?.dialect === 'mysql' && input?.kind === 'schemas') return { items: [{ name: 'app' }, { name: 'hr' }], more: false, collectedAt: '', source: 'test' }
        return { items: [], more: false, collectedAt: '', source: 'test' }
      },
      explorer: async (_connection, action, input) => {
        probe.calls.push({action,input})
        if (action === 'list') {
          if (input.parent === 'folder:groups') {
            return { sourceId: 'kafka', nodes: [{ ref: 'group:billing', title: 'billing', kind: 'group', hasChildren: true }], complete: true }
          }
          return { sourceId: 'kafka', nodes: [
            { ref: 'topic:app-logs', title: 'app-logs', kind: 'topic', hasChildren: false, metadata:{partitionCount:1,replicationFactor:'2',health:'正常'} },
            { ref: 'topic:orders', title: 'orders', kind: 'topic', hasChildren: false, metadata:{partitionCount:2,replicationFactor:'2',health:'异常'} },
          ], complete: true }
        }
        if (action === 'read') {
          if (probe.failDetails && input.refresh && String(input.ref).startsWith('gtopic:')) throw new Error('FIXTURE_REFRESH_DENIED')
          if (String(input.ref).startsWith('topic-owners:')) return {kind:'topic-owners',topic:'orders',owners:[{partition:0,groupId:'billing',host:'/10.10.1.11',clientId:'billing-worker',memberId:'billing-member-1'},{partition:1,groupId:'billing',host:'/10.20.1.12',clientId:'billing-worker',memberId:'billing-member-2'}],scannedGroups:1,failed:0,complete:true,collectedAt:new Date().toISOString()}
          if (String(input.ref).startsWith('topic-groups:')) return {kind:'topic-groups',topic:'orders',associations:[{groupId:'billing',assigned:true,committed:true,complete:true}],complete:true,failed:0,scanned:1,collectedAt:new Date().toISOString()}
          if (String(input.ref).startsWith('group-summary:')) return {kind:'group-summary',groupId:'billing',topics:[{topic:'orders',assignedPartitions:2,totalLag:'4',knownLag:'4',knownPartitions:2,partitionCount:2,complete:true,abnormalPartitions:1,uncommittedPartitions:0}],topicCount:1,totalLag:'4',knownLag:'4',knownPartitions:2,partitionCount:2,complete:true,abnormalPartitions:1,uncommittedPartitions:0,collectedAt:new Date().toISOString()}
          if (String(input.ref).startsWith('gtopic:')) return {kind:'group-topic',groupId:'billing',topic:'orders',state:'Stable',complete:true,collectedAt:new Date().toISOString(),partitions:[{partition:0,earliest:'0',current:'8',end:'12',lag:'4',status:'normal',consumer:'billing-worker',consumerId:'billing-member-1',clientId:'billing-worker',host:'/10.10.1.11'},{partition:1,earliest:'8',current:'8',end:'8',lag:'0',status:'normal',consumer:'billing-worker-2',consumerId:'billing-member-2',clientId:'billing-worker-2',host:'/10.20.1.12'}]}
          if (String(input.ref).startsWith('group:')) return { kind: 'group', groupId: 'billing', state: 'Stable', protocol: 'roundrobin', protocolType: 'consumer', complete: true, members: [
            {memberId:'billing-member-1',clientId:'billing-worker',clientHost:'/10.10.1.11',assignment:{orders:[0]}},
            {memberId:'billing-member-2',clientId:'billing-worker-2',clientHost:'/10.20.1.12',assignment:{orders:[1]}},
            {memberId:'billing-member-3',clientId:'billing-worker-3',clientHost:'/10.30.1.13',assignment:{}},
            {memberId:'billing-member-4',clientId:'billing-worker-4',clientHost:'/10.40.1.14',assignment:{},assignmentKnown:false},
          ], topics: ['orders'] }
          return { kind: 'topic', topic: 'orders', collectedAt:new Date().toISOString(), partitions: [
            { partition: 0, leader: 1, replicas: [1, 2], isr:[1,2], health:'正常', low: '0', high: '12' },
            { partition: 1, leader: -1, replicas: [1, 2], isr:[], health:'无 Leader', low: '8', high: '8' },
          ] }
        }
        throw new Error('unexpected explorer action')
      },
      executions: async (action) => {
        if (action === 'execution-wait') { await new Promise(resolve => setTimeout(resolve, 500)); return { revision: 0, items: [], events: [] } }
        if (action === 'execution-document-get') return { document: aiDocument }
        return { items: [] }
      },
    }
    function Fixture() {
      const [rows, setRows] = useState([kafka, redis, mysql])
      const [id, setId] = useState(kafka.id)
      const active = rows.find(item => item.id === id) || rows[0]
      return <div className="db-workbench"><WorkbenchShell
        bridge={bridge} connection={active} connections={rows}
        onPick={setId} onAdd={() => {}} onEdit={() => {}}
        onWorkbench={(target, patch) => setRows(current => current.map(item => item.id === target ? { ...item, workbench: { ...item.workbench, ...patch } } : item))}
        onVisibleSchemas={async (target, visibleSchemas) => setRows(current => current.map(item => item.id === target ? { ...item, workbench: { ...item.workbench, visibleSchemas } } : item))}
      /></div>
    }
    createRoot(document.getElementById('app')).render(<Fixture />)
  ` },
  bundle: true, format: 'esm', outdir, entryNames: 'fixture', assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app,.db-workbench,.db-shell{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')
const server = await startFixtureServer(outdir)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  if (errors.length) throw new Error(errors.join('\n'))
  await page.getByLabel('Kafka 工作区', { exact: true }).waitFor()
  const sidebar = page.getByLabel('我的连接')
  const expandKafka = page.getByRole('button', { name: '展开 Kafka · 127.0.0.1', exact: true })
  await expandKafka.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await expandKafka.isVisible()) await expandKafka.click()
  await sidebar.getByText('Topics', { exact: true }).waitFor()
  await sidebar.getByText('消费组', { exact: true }).waitFor()
  // 对象列表挂在左侧分类的下一级；单击分类只出列表（树不展开），双击列表行进详情。
  await sidebar.locator('.db-schema-node').filter({ hasText: 'Topics' }).click()
  await page.locator('.db-kafka-catalog-list').filter({ visible: true }).getByRole('row').filter({ hasText: 'orders' }).first().dblclick()
  // 详情页两个页签共用一套骨架：默认落在「分区」，切到「消费概览」才挂关联组表。
  await page.getByRole('group', { name: 'Topic 详情页签' }).waitFor()
  await page.getByRole('columnheader', { name: '副本', exact: true }).waitFor()
  await page.getByText('副本因子 2').waitFor()
  // 分区表默认只看有积压/有消费者；取消筛选后空分区与无 Leader 才会出现。
  for (const label of ['有积压分区', '有消费者分区']) {
    const box = page.getByLabel(label, { exact: true })
    if (await box.isChecked()) await box.uncheck()
  }
  // End 列空分区以「空」pill 呈现
  await page.getByRole('cell', { name: '空', exact: true }).waitFor()
  await page.getByRole('cell', { name: '无', exact: true }).waitFor()
  await page.screenshot({path:resolve(outdir,'topic.png')})
  await page.getByRole('group', { name: 'Topic 详情页签' }).getByRole('button', { name: '消费概览', exact: true }).click()
  await page.getByRole('button',{name:'查看消费组 billing 的消费明细',exact:true}).first().waitFor()
  await page.screenshot({path:resolve(outdir,'topic-consumption.png')})
  await page.getByRole('button',{name:'查看消费组 billing 的消费明细',exact:true}).first().click()
  await page.getByRole('cell',{name:'/10.10.1.11',exact:true}).first().waitFor()
  await page.getByRole('cell',{name:'/10.20.1.12',exact:true}).first().waitFor()
  // 截图前把指针移开，避免残留的 title 悬浮提示遮挡钻取标题。
  await page.mouse.move(1,1); await page.waitForTimeout(120)
  await page.screenshot({path:resolve(outdir,'partition-consumption.png')})
  await page.evaluate(()=>window.kafkaTreeFixture.failDetails=true)
  // 刷新属于操作，收在“更多 Kafka 操作”菜单内。
  await page.getByRole('button',{name:'更多 Kafka 操作'}).click()
  await page.getByRole('menuitem',{name:'刷新当前详情',exact:true}).click()
  await page.getByText(/FIXTURE_REFRESH_DENIED/).waitFor()
  await page.getByRole('cell',{name:'/10.10.1.11',exact:true}).first().waitFor()
  await page.evaluate(()=>window.kafkaTreeFixture.failDetails=false)
  await page.getByRole('button',{name:'更多 Kafka 操作'}).click()
  await page.getByRole('menuitem',{name:'刷新当前详情',exact:true}).click()
  await page.getByText(/FIXTURE_REFRESH_DENIED/).waitFor({state:'detached'})
  // 次级入口保留完整消费组：双击消费组行跳转，返回后仍回到来源 Topic（分区页签）。
  await page.getByRole('row').filter({ hasText: 'billing' }).first().dblclick()
  await page.getByRole('button',{name:'返回来源 Topic',exact:true}).click()
  await page.getByRole('heading', { name: 'orders', exact: true }).waitFor()
  await page.getByRole('group', { name: 'Topic 详情页签' }).getByRole('button', { name: '分区', exact: true }).click()
  await page.getByRole('columnheader',{name:'副本',exact:true}).waitFor()
  assert.equal(await page.getByRole('columnheader',{name:'已分配分区',exact:true}).count(), 0)
  await page.locator('.db-workbench').evaluate(el=>el.classList.add('db-dark'))
  await page.screenshot({path:resolve(outdir,'topic-dark.png')})
  await page.locator('.db-workbench').evaluate(el=>el.classList.remove('db-dark'))
  await sidebar.locator('.db-schema-node').filter({ hasText: '消费组' }).click()
  await page.locator('.db-kafka-catalog-list').filter({ visible: true }).getByRole('row').filter({ hasText: 'billing' }).first().dblclick()
  await page.getByRole('group', { name: '消费组详情页签' }).getByRole('button', { name: 'Topic 汇总', exact: true }).click()
  await page.getByRole('columnheader',{name:'已分配分区',exact:true}).waitFor()
  // 组内 Topic 面包屑：orders → 分区消费 → 返回组详情。
  const topicSummary = page.locator('.db-table').filter({ has: page.getByRole('columnheader',{name:'已分配分区',exact:true}) })
  await topicSummary.getByRole('button',{name:'orders',exact:true}).click()
  await page.getByRole('cell',{name:'/10.10.1.11',exact:true}).first().waitFor()
  await page.getByRole('button',{name:'返回消费组 billing',exact:true}).click()
  await page.getByRole('columnheader',{name:'已分配分区',exact:true}).waitFor()
  await page.getByRole('group', { name: '消费组详情页签' }).getByRole('button', { name: '成员', exact: true }).click()
  await page.getByRole('cell',{name:'billing-worker',exact:true}).first().waitFor()
  await page.screenshot({path:resolve(outdir,'group.png')})
  // 成员页签下 Topic 汇总表不挂载：两个页签互斥
  assert.equal(await page.getByRole('columnheader', { name: '已分配分区', exact: true }).count(), 0)
  const showOnly = async (connectionName, menuLabel, keepLabels, goneLabel) => {
    await page.getByRole('button', { name: `更多 ${connectionName} 操作`, exact: true }).click()
    await page.getByRole('menuitem', { name: menuLabel, exact: true }).click()
    await page.getByRole('button', { name: '清空', exact: true }).click()
    for (const label of keepLabels) await page.getByRole('checkbox', { name: label, exact: true }).check()
    await page.getByRole('button', { name: '保存', exact: true }).click()
    // 保存必须当场生效：对话框关闭且被排除节点消失。接口不兼容时在这里立即失败，
    // 而不是让失败退化成下游 30 秒超时。
    await page.getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'detached', timeout: 3000 })
    await sidebar.getByText(goneLabel, { exact: true }).waitFor({ state: 'detached', timeout: 3000 })
  }
  await showOnly('Kafka · 127.0.0.1', '显示的分类', ['消费组'], 'Topics')
  await sidebar.getByText('消费组', { exact: true }).waitFor()
  await page.getByRole('button', { name: '更多 Kafka · 127.0.0.1 操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '显示的分类', exact: true }).click()
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  // 清空名单同样必须当场保存成功。
  await page.getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'detached', timeout: 3000 })
  await sidebar.getByText('Topics', { exact: true }).waitFor()
  const expandRedis = page.getByRole('button', { name: '展开 Redis · local', exact: true })
  await expandRedis.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await expandRedis.isVisible()) await expandRedis.click()
  await sidebar.locator('.db-schema-node').filter({ hasText: 'db1' }).click()
  await showOnly('Redis · local', '显示的数据库', ['db1', 'db2'], 'db0')
  await sidebar.getByText('db1', { exact: true }).waitFor()
  await sidebar.getByText('db2', { exact: true }).waitFor()
  const expandMysql = page.getByRole('button', { name: '展开 MySQL · local', exact: true })
  await expandMysql.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await expandMysql.isVisible()) await expandMysql.click()
  await sidebar.locator('.db-schema-node').filter({ hasText: /^app$/ }).click()
  await showOnly('MySQL · local', '显示的数据库', ['app'], 'hr')
  await sidebar.getByText('app', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'PASS', checks: ['left catalog roots', 'topics list', 'describe table', 'groups from left tree', 'no right switcher', 'kafka child filter', 'redis child filter', 'mysql child filter','on-demand associations','association jump and return','partition Hosts','failed refresh retains detail','group summaries'], pageErrors: errors }))
} catch (error) {
  const body = await page.locator('body').innerText().catch(() => '')
  console.error(JSON.stringify({ pageErrors: errors, message: error.message, body: body.slice(0, 800) }, null, 2))
  throw error
} finally { await page.close(); await browser.close(); await new Promise(resolve => server.close(resolve)) }
