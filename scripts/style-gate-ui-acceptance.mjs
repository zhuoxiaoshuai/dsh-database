import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { collectStyleMetrics, FONT_SIZE_EXEMPTIONS, HEIGHT_EXEMPTIONS, ICON_SIZE_EXEMPTIONS, STYLE_GATE_LIMITS } from './style-gate-metrics.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve(process.env.STYLE_GATE_OUT || 'artifacts/ui/style-gate')
await mkdir(outdir, { recursive: true })
await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'style-gate-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/client/style.css'
      import { SqlRunWorkspace } from './src/client/sql-run-workspace.tsx'
      import { QueryResultFrame } from './src/client/workspace/parts/layout/query-result-frame.tsx'
      import { QueryResultGrid } from './src/client/query-result-grid.tsx'
      import { ObjectWorkspace } from './src/client/object-workspace.tsx'
      import { ConnectionTreeBranch } from './src/client/workspace/shell/connection-tree-branch.tsx'
      import { StandardSourceMount } from './test/fixtures/workspace-sources.tsx'
      import { clientModules } from './src/client/data-sources/registry.ts'
      import { useWorkbenchTheme } from './src/client/workspace/parts/theme/use-workbench-theme.ts'
      import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'
      import { ObjectHome } from './src/client/object-home.tsx'
      import { ConnectionForm } from './src/client/workspace/connection/connection-form.tsx'
      import { VisibleCatalogDialog } from './src/client/workspace/shell/visible-catalog-dialog.tsx'
      import { sqlCatalogFilterCopy } from './src/client/workspace/shell/catalog-filter-copy.ts'
      import { WorkbenchShell } from './src/client/workspace/shell/workbench-shell.tsx'
      import { ResourceHelp } from './src/client/workspace/parts/overlay/action-menu.tsx'
      import { QueriesPage } from './src/client/sql/queries-page.tsx'
      import { CommandQueriesPage } from './src/client/workspace/knowledge/command-queries-page.tsx'
      import { OracleValuePanel } from './src/client/oracle-value-panel.tsx'
      import { KafkaResultView } from './src/client/kafka/results.tsx'
      import { KafkaTopicGroups, KafkaGroupTopics } from './src/client/kafka/inspection-panels.tsx'
      import { KafkaObjectList } from './src/client/kafka/object-list.tsx'
      import { AiQueryFrame } from './src/client/ai-executions.tsx'
      import { SchemaCache } from './src/client/schema/schema-cache.ts'
      import { ResourceActions } from './src/client/workspace/parts/controls/resource-actions.tsx'
      import { ReadonlyResultGrid } from './src/client/results.tsx'

      const result = { columns: ['id', 'payload', 'status'], rows: Array.from({ length: 80 }, (_, i) => [String(i + 1), JSON.stringify({ index: i + 1, text: 'long value '.repeat(16) }), i % 2 ? 'ready' : 'pending']), truncated: false, elapsedMs: 12 }
      const connection = { id: 'fixture-long-connection', generation: 'g1', name: 'fixture-long-connection', dialect: 'mysql', environment: 'sit', database: 'app', live: true, health: 'ready' }
      const connections = Object.fromEntries(['kafka', 'redis', 'nacos'].map(dialect => [dialect, { id: dialect, generation: 'g1', name: dialect, dialect, environment: 'sit', database: dialect === 'redis' ? '0' : '', live: true, health: 'ready' }]))
      const executionRecord = { executionId: 'fixture-ai-exec', title: 'fixture AI 记录', connectionId: 'kafka', generation: 'g1', connectionName: 'kafka', dialect: 'kafka', environment: 'sit', operation: 'LIST TOPICS', type: 'query', status: 'succeeded', initiator: 'ai', historyVisible: true, createdAt: new Date(Date.now() - 60000).toISOString(), updatedAt: new Date(Date.now() - 59000).toISOString(), sql: 'TOPICS', tables: [], events: [] }
      const executionDocument = { sourceId: 'kafka', text: 'TOPICS', context: {}, revision: 1, controller: 'ai' }
      const knowledgeItems = [{ id: 'k1', title: '查看 Topic 列表', summary: '列出集群 Topic', text: 'TOPICS', tags: ['查询'], version: 2, analysis: { operation: 'LIST' }, createdAt: new Date(Date.now() - 120000).toISOString() }]
      const templateItems = [{ id: 't1', title: '每日订单统计', schema: 'app', summary: '按天汇总订单量', tags: ['查询', '统计'], version: 1, dialect: 'mysql', updatedAt: '2026-11-07T00:00:00.000Z', features: { tables: ['records'] }, originalSql: 'SELECT COUNT(*) FROM records' }]
      const hashValue = { result: { type: 'map', value: [['name', 'Alice'], ['role', 'admin'], ['team', 'platform']].map(([field, text]) => [{ type: 'string', value: field }, { type: 'string', value: text }]) } }
      const bridge = {
        conversationId: 'style-gate', tables: () => [], execute: async () => ({}), executeText: async () => ({ result: { type: 'string', value: 'PONG' } }),
        explorer: async (c, action, input) => {
          if (c.dialect === 'redis') {
            if (action === 'list') return { nodes: [{ ref: 'key:sample%3Akey', title: 'sample:key', kind: 'key' }, { ref: 'key:profile%3Ahash', title: 'profile:hash', kind: 'key' }], complete: true }
            if (input && input.ref === 'key:profile%3Ahash') return { keyType: 'hash', ttl: 240, value: hashValue }
            return { keyType: 'string', ttl: 120, value: { result: { type: 'string', value: 'sample value' } } }
          }
          if (action === 'list') {
            if (input && input.parent === 'folder:groups') return { nodes: [{ ref: 'group:orders-consumer', title: 'orders-consumer', kind: 'group' }], complete: true }
            return { nodes: [{ ref: 'topic:orders', title: 'orders', kind: 'topic' }, { ref: 'topic:__consumer_offsets', title: '__consumer_offsets', kind: 'topic' }], complete: true }
          }
          const ref = (input && input.ref) || ''
          if (ref.startsWith('topic-groups:')) return { kind: 'topic-groups', topic: 'orders', associations: [{ groupId: 'orders-consumer', assigned: true, committed: true, complete: false }], complete: false, failed: 1, scanned: 12, collectedAt: '2026-11-07T02:00:00.000Z' }
          if (ref.startsWith('group-summary:')) return { kind: 'group-summary', groupId: 'orders-consumer', topics: [{ topic: 'orders', assignedPartitions: 1, totalLag: '2', knownLag: '2', knownPartitions: 1, partitionCount: 1, complete: false, abnormalPartitions: 1, uncommittedPartitions: 0 }], topicCount: 1, totalLag: '2', knownLag: '2', knownPartitions: 1, partitionCount: 1, complete: false, abnormalPartitions: 1, uncommittedPartitions: 0, resultTruncated: true, warning: '消费组 Topic 汇总不完整，请刷新后核对。', collectedAt: '2026-11-07T02:00:00.000Z' }
          if (ref.startsWith('group:')) return { kind: 'group', groupId: 'orders-consumer', state: 'Stable', protocol: 'range', protocolType: 'consumer', members: [{ memberId: 'member-1', clientId: 'consumer-app', clientHost: '/10.0.0.8', assignment: { orders: [0] } }], complete: false, resultTruncated: true, warning: '消费组成员或分区分配信息不完整，请刷新后核对。', collectedAt: '2026-11-07T02:00:00.000Z' }
          const topic = ref.startsWith('topic:') ? decodeURIComponent(ref.slice('topic:'.length)) : 'orders'
          return { kind: 'topic', topic, partitions: [{ partition: 0, leader: 1, replicas: [1, 2], low: '0', high: '10' }], resultTruncated: true, warning: 'Topic 详情达到大小上限，仅显示部分分区。' }
        },
        // 签名 redis(connection, action, input, signal)；redis-key 才携带 key。
        redis: async (c, action, input) => {
          if (action === 'redis-scan') return { cursor: '0', keys: ['sample:key', 'profile:hash'], complete: true }
          if (input && input.key === 'profile:hash') return { keyType: 'hash', ttl: 240, value: hashValue }
          return { keyType: 'string', ttl: 120, value: { result: { type: 'string', value: 'sample value' } } }
        },
        sourceRequest: async (c, action, input) => { switch (input.operation) { case 'nacos-namespaces': return { items: [{ namespace: '', namespaceShowName: 'public' }] }; case 'nacos-configs': return { items: [{ dataId: 'app.yaml', group: 'G' }], total: 1 }; case 'nacos-config': return { content: 'port: 8080', md5: 'base', type: 'yaml' }; case 'nacos-preview': return { kind: input.kind, before: 'port: 8080', after: input.content, previewToken: 'fixture', concurrencyProtection: 'best-effort', warning: '当前服务端不支持 CAS 校验，发布为尽力而为；请在发布后核对远端内容。' }; case 'nacos-write': return { executionStatus: 'unknown' }; default: return { items: [] } } },
        executions: async action => {
          if (action === 'execution-wait') return (await new Promise(done => setTimeout(done, 300)), { revision: 1, items: [executionRecord], events: [] })
          if (action === 'execution-document-get') return { document: executionDocument }
          if (action === 'execution-document-put') return { document: executionDocument, revision: 1 }
          if (action === 'execution-get') return { execution: executionRecord }
          return { items: [] }
        },
        // 真实签名是 templates(action, body, signal)，首个参数即动作名。
        // 查询页当前走 knowledge-template-search / knowledge-template-get（旧名 template-search 已不再调用）。
        templates: async (action, body) => action === 'knowledge-search' ? { items: knowledgeItems } : action === 'knowledge-template-search' || action === 'template-search' ? { items: templateItems } : action === 'knowledge-template-get' || action === 'template-get' ? { ...templateItems[0], originalSql: templateItems[0].originalSql } : action === 'template-tidy-get' || action === 'knowledge-tidy-get' ? { tidy: null } : { items: [] },
      }
      const objectConnection = { ...connection, id: 'object', name: 'Object', database: 'business' }
      const mysqlConnection = { ...connection, workbench: { schema: 'app' }, databases: ['app'] }
      const oracleConnection = { ...connection, id: 'oracle', name: 'Oracle', dialect: 'oracle', database: 'ORCL' }
      // 列注释必须进夹具：否则 .db-grid-column-comment 永不渲染，表头高度断言覆盖不到同行布局。
      const metadata = { columns: [{ name: 'id', type: 'bigint', key: 'PRI', comment: 'Primary identifier generated by the upstream order ingestion pipeline' }, { name: 'note', type: 'varchar(80)', comment: '业务备注：记录该行数据的来源渠道、人工核对结论与后续处理说明' }], indexes: { status: 'actual', values: [{ name: 'PRIMARY', type: 'BTREE', unique: true, columns: ['id'] }] }, constraints: { status: 'actual', values: [] }, definition: { status: 'actual', values: [{ ddl: 'CREATE TABLE records (id BIGINT PRIMARY KEY)' }] } }
      const rows = { columns: ['id', 'note'], rows: [['1', 'original'], ['2', 'second']], elapsedMs: 1, truncated: false }
      const catalogResult = input => {
        const base = { collectedAt: '2026-11-07', source: 'style gate fixture' }
        if (input.kind === 'schemas') return { ...base, items: [{ name: 'app' }, { name: 'business' }], more: false }
        if (input.kind === 'tables') return { ...base, items: [{ name: 'records', kind: 'TABLE', comment: '示例表' }, { name: 'orders_view', kind: 'VIEW', comment: '订单视图' }], more: false }
        return { ...base, ...metadata }
      }
      const objectBridge = { mode: 'preview', connections: [objectConnection], tables: () => [], execute: async () => rows, executeText: async () => ({ result: { type: 'string', value: 'PONG' } }), templates: async () => ({ items: [] }), catalog: async (_, input) => catalogResult(input), browse: async () => ({ ...rows, generatedSql: 'SELECT id, note FROM records' }), maintenance: async (_, input) => input.kind === 'capability' ? { id: 'cap', source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true, primaryKeys: ['id'], resultPrimaryKeys: ['id'], columns: [] } : { enabled: !!input.enabled } }
      const objectWarningBridge = { ...objectBridge, catalog: async (_, input) => input.kind === 'indexes' ? { ...catalogResult(input), indexes: { status: 'unavailable', reason: '索引信息不可用：当前账号缺少数据字典权限。' } } : catalogResult(input) }
      const cache = new SchemaCache(objectBridge.catalog)
      function SqlPage() {
        const [sql, setSql] = useState('SELECT id, payload, status FROM demo'), [open, setOpen] = useState(true), [ratio, setRatio] = useState(.5), [pane, setPane] = useState('result'), [selected, setSelected] = useState()
        return <SqlRunWorkspace connection={connection} schema="app" sql={sql} onChange={setSql} onRun={() => {}} resultKey="gate" resultOpen={open} onResultOpenChange={setOpen} editorRatio={ratio} onRatioChange={setRatio} actions={{ save: false, explain: false, ai: false }} resultFrame={<QueryResultFrame pane={pane} onPaneChange={setPane} summary={<span>80 行 · 12 ms</span>} message={<div className="db-sql-step-log"><p>Fixture message</p></div>}><QueryResultGrid result={result} readOnly allowInsert={false} primaryKeys={[]} changed={{}} draftRows={[]} selected={selected} onSelect={setSelected} onEditStart={() => {}} onEditCommit={() => {}} onEditCancel={() => {}} onRowSelect={row => setSelected({ row, col: 0 })} onContext={() => {}} detailColumn={selected ? result.columns[selected.col] : undefined} detailValue={selected ? result.rows[selected.row][selected.col] : undefined} /></QueryResultFrame>} />
      }
      // 窄宽结果框取样：真实组件（QueryResultFrame + 维护原因文本 + ResourceActions）固定 280 宽，
      // 让 db-result 容器同时命中 ≤640/≤520/≤300 三档，覆盖 .db-maintenance-reason、底栏提示与资源动作。
      function NarrowResultPage() {
        const [pane, setPane] = useState('result')
        const capability = { id: 'narrow-cap', source: 'table', canEnable: false, reason: '当前结果来自跨库联表，缺少主键，无法开启维护。', canInsert: false, canUpdate: false, canDelete: false, primaryKeys: [], resultPrimaryKeys: [], columns: [] }
        const narrowResult = { columns: ['id', 'note'], rows: [['1', 'alpha'], ['2', 'beta']], elapsedMs: 4, truncated: false }
        return <div style={{ width: 280, height: 360, display: 'flex', flexDirection: 'column' }}>
          <QueryResultFrame
            pane={pane}
            onPaneChange={setPane}
            footClassName="db-sql-result-foot"
            summary={<span>2 行 · 4 ms</span>}
            actions={<>
              <span className="db-muted db-sql-foot-hint" role="status" title="人工 SQL · 按数据库账号权限执行">人工 SQL · 按数据库账号权限执行</span>
              <span title={capability.reason}>不可维护<span className="db-maintenance-reason">：{capability.reason}</span></span>
              <ResourceActions label="更多维护操作" items={[
                { id: 'add', label: '新增', disabled: true, onClick: () => {} },
                { id: 'delete', label: '删除', disabled: true, onClick: () => {} },
                { id: 'save', label: '保存修改', priority: 'primary', disabled: true, onClick: () => {} },
                { id: 'discard', label: '撤销修改', priority: 'overflow', disabled: true, onClick: () => {} },
              ]} />
            </>}
          >
            <ReadonlyResultGrid result={narrowResult} />
          </QueryResultFrame>
        </div>
      }
      function ObjectPage({ initialSub = 'data', bridge: objectBridgeOverride = objectBridge }) {
        const [sub, setSub] = useState(initialSub)
        return <ObjectWorkspace bridge={objectBridgeOverride} connection={objectConnection} schema="business" table="records" isView={false} sub={sub} onSub={setSub} onStatus={() => {}} />
      }
      function ObjectHomePage() {
        return <ObjectHome schema="business" folder="table" objects={[{ name: 'records', kind: 'TABLE', comment: '示例表' }, { name: 'orders_archive', kind: 'TABLE', comment: '归档表' }]} busy={false} historical={false} highlight="orders_archive" connection={objectConnection} cache={cache} onHighlight={() => {}} onOpen={() => {}} onHint={() => {}} />
      }
      function TemplatesPage() {
        return <QueriesPage bridge={bridge} connection={mysqlConnection} active schema="app" onOpen={() => {}} onNew={() => {}} onSimilar={() => {}} onArchive={() => {}} onInsert={() => {}} />
      }
      function OraclePage() {
        const capability = { id: 'cap', source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true, primaryKeys: ['ID'], resultPrimaryKeys: ['ID'], identityColumns: [], insertColumns: ['CONTENT'], updateColumns: ['CONTENT'], columns: [{ resultColumn: 'CONTENT', sourceColumn: 'CONTENT', editable: true }] }
        return <OracleValuePanel context={{ bridge: objectBridge, connection: oracleConnection, schema: 'APP', table: 'DOCS', capability }} result={{ columns: ['ID', 'CONTENT'], rows: [['1', 'hello CLOB']] }} row={0} column={1} value="hello CLOB" meta={{ name: 'CONTENT', type: 'CLOB', kind: 'text' }} state={{ status: 'complete', ref: 'lob:1', length: 11, unit: '字符' }} writable />
      }
      function ConnectionFormPage() {
        return <ConnectionForm bridge={bridge} onClose={() => {}} onConnected={() => {}} />
      }
      function SchemaFilterPage() {
        const items = Array.from({ length: 24 }, (_, i) => ({ id: 'schema_' + i, label: 'schema_' + i }))
        return <VisibleCatalogDialog open items={items} draft={['schema_0', 'schema_1']} search="" caseInsensitive copy={sqlCatalogFilterCopy} onDraft={() => {}} onSearch={() => {}} onSave={() => {}} onClose={() => {}} />
      }
      function HelpPage() {
        return <div className="db-resource-actions"><ResourceHelp><p>查询工作台使用说明</p><ul><li>先选择连接，再执行 SQL。</li><li>执行前确认目标数据库与环境。</li></ul></ResourceHelp></div>
      }
      function WorkbenchPage() {
        return <WorkbenchShell bridge={objectBridge} connection={mysqlConnection} connections={[mysqlConnection]} folders={[]} onPick={() => {}} onAdd={() => {}} onEdit={() => {}} onConnect={() => {}} onDisconnect={() => {}} onDelete={() => {}} onUnavailable={() => {}} onVisibleSchemas={async () => {}} />
      }
      function KnowledgePage() {
        return <div className="db-source-workspace" aria-label="Kafka 工作区" style={{ height: '100%', minHeight: 0 }}>
          <CommandQueriesPage bridge={bridge} connection={connections.kafka} active sourceName="Kafka" onOpen={() => {}} onNew={() => {}} />
        </div>
      }
      function KafkaResultPage({ result: signal }) {
        return <section className="db-kafka-panel"><KafkaResultView result={signal} canWrite onUse={() => {}} /></section>
      }
      function KafkaGroupsPanelPage() {
        return <KafkaTopicGroups bridge={bridge} connection={connections.kafka} topic="orders" onNavigate={() => {}} />
      }
      function KafkaGroupsRoute() {
        const [opened, setOpened] = React.useState(null)
        return <React.Fragment>
          <KafkaObjectList bridge={bridge} connection={connections.kafka} category="groups" refreshToken={0} active
            onCategory={() => {}} onOpenTopic={() => {}} onOpenGroup={setOpened} />
          {opened && <KafkaGroupTopics bridge={bridge} connection={connections.kafka} groupId={opened} onTopic={() => {}} active />}
        </React.Fragment>
      }
      function ConnectionPage() {
        return <div className="db-catalog-tools"><ConnectionTreeBranch item={connection} selected expanded={false} connecting={false} treeBusy={false} search="" catalogRoot="" onPick={() => {}} onConnect={() => {}} onEdit={() => {}} onCopy={() => {}} onDisconnect={() => {}} onDelete={() => {}} onToggleExpanded={() => {}} onRefresh={() => {}} onFilter={() => {}} onActivateRoot={() => {}} onOpenOverflow={() => {}} onCloseOverflow={() => {}} /></div>
      }
      function Shell({ route, children }) {
        const theme = useWorkbenchTheme()
        return <div className={'db-workbench' + (theme.dark ? ' db-dark' : '')} {...theme.attributes} style={{ ...theme.style, width: '100%', height: '100%' }} data-instance="main" data-style-page={route}>{children}</div>
      }
      function AiPage() {
        return <AiQueryFrame bridge={bridge} connection={connections.kafka} subject="ai">
          <div className="db-ai-placeholder">AI 查询</div>
        </AiQueryFrame>
      }
      const SOURCE_ROUTES = {
        kafka: { dialect: 'kafka', catalogRoot: 'topics' },
        'kafka-overview': { dialect: 'kafka', catalogRoot: 'topics' },
        'kafka-internal-topic': { dialect: 'kafka', catalogRoot: 'topics' },
        'kafka-query': { dialect: 'kafka', catalogRoot: 'topics' },
        redis: { dialect: 'redis', catalogRoot: '0' },
        'redis-overview': { dialect: 'redis', catalogRoot: '0' },
        'redis-hash': { dialect: 'redis', catalogRoot: '0' },
        nacos: { dialect: 'nacos', catalogRoot: '' },
        'nacos-overview': { dialect: 'nacos', catalogRoot: '' },
        'nacos-concurrency': { dialect: 'nacos', catalogRoot: '' },
        'nacos-unknown': { dialect: 'nacos', catalogRoot: '' },
      }
      function App() {
        const [route, setRoute] = useState(location.hash.slice(1) || 'sql')
        window.fixture = { setRoute, setTheme: setWorkbenchTheme }
        const source = SOURCE_ROUTES[route]
        return <Shell route={route} key={route}>
          {route === 'sql' && <SqlPage />}
          {route === 'grid-detail' && <SqlPage />}
          {route === 'sql-narrow-result' && <NarrowResultPage />}
          {route === 'object' && <ObjectPage />}
          {route === 'object-columns' && <ObjectPage initialSub="columns" />}
          {route === 'object-indexes' && <ObjectPage initialSub="indexes" />}
          {route === 'object-indexes-unavailable' && <ObjectPage initialSub="indexes" bridge={objectWarningBridge} />}
          {route === 'object-home' && <ObjectHomePage />}
          {route === 'templates' && <TemplatesPage />}
          {route === 'oracle-value' && <OraclePage />}
          {route === 'connection-form' && <ConnectionFormPage />}
          {route === 'schema-filter' && <SchemaFilterPage />}
          {route === 'help' && <HelpPage />}
          {route === 'workbench' && <WorkbenchPage />}
          {route === 'knowledge' && <KnowledgePage />}
          {route === 'connection' && <ConnectionPage />}
          {route === 'kafka-peek-warning' && <KafkaResultPage result={{ kind: 'peek', topic: 'orders', partition: 0, start: '0', high: '100', messages: [], elapsedMs: 8, complete: false, reason: 'limit' }} />}
          {route === 'kafka-produce-warning' && <KafkaResultPage result={{ kind: 'produce-batch', topic: 'orders', receipts: [], notSent: 1, failedIndex: 0, status: 'unknown' }} />}
          {route === 'kafka-groups-warning' && <KafkaGroupsPanelPage />}
          {route === 'kafka-groups' && <KafkaGroupsRoute />}
          {route === 'ai' && <AiPage />}
          {source && <StandardSourceMount module={clientModules.get(source.dialect)} context={{ host: bridge, connection: connections[source.dialect], connections: Object.values(connections), catalogRoot: source.catalogRoot, refreshToken: 0, conversationId: 'style-gate', onPick: () => {} }} />}
        </Shell>
      }
      createRoot(document.getElementById('app')).render(<App />)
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
const origin = `http://127.0.0.1:${server.address().port}/`
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 720, height: 900 } })
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', error => { errors.push(error.message); console.error('[pageerror]', error.message) })
page.on('console', message => { if (message.type() === 'error') console.error('[console]', message.text()) })
const main = page.locator('[data-instance=main]')

async function theme(mode) {
  await page.evaluate(value => window.fixture.setTheme({ paletteId: 'mist-green', mode: value }), mode)
  await page.waitForFunction(value => document.querySelector('[data-instance=main]')?.dataset.dbScheme === value, mode)
  // 无限循环动画（加载转圈）永远不会停止，不能作为“等待动画结束”的条件；只放行 endTime 为 Infinity 的动画。
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().endTime === Infinity))
}

// 计数漂移根因：异步渲染（虚拟化行、元数据加载）会在 setup 的具体元素出现后再补一拍，
// 固定延时或单一元素等待都可能把测量卡在中间态。改为等字体就绪 + 连续两帧节点数与主区域尺寸一致。
async function settle() {
  // 先把鼠标归零：上一路由/上一次点击残留的 hover 会在 settle 之后插入工具提示，
  // 造成同一页面两次测量计数漂移（曾出现 workbench@560 多出 div.db-tooltip-layer）。
  await page.mouse.move(0, 0)
  await page.evaluate(async () => { delete window.__styleGateSettle; await document.fonts.ready })
  await page.waitForFunction(() => {
    const main = document.querySelector('[data-instance=main]')
    const rect = main ? main.getBoundingClientRect() : { width: 0, height: 0 }
    const signature = [document.querySelectorAll('*').length, Math.round(rect.width), Math.round(rect.height), document.body.scrollHeight].join('|')
    const state = window.__styleGateSettle
    if (!state || state.signature !== signature) {
      window.__styleGateSettle = { signature, stable: 0 }
      return false
    }
    state.stable += 1
    return state.stable >= 2
  }, null, { timeout: 5000 })
}

// 窄宽下经验库列表是抽屉：收起时 visibility:hidden，必须先打开才能测量列表内提示。
async function openKnowledgeDrawer() {
  const trigger = main.getByRole('button', { name: '打开经验列表', exact: true })
  if (await trigger.isVisible().catch(() => false)) await trigger.click()
}

// 安全提示必须落在 .db-warning-note 上；等待该元素同时锁定“没被降级成普通说明”。
// 用页面级作用域：Nacos 发布预览等弹层是 portal，不在 [data-instance=main] 内。
const warnNote = text => page.locator('.db-warning-note', { hasText: text }).first().waitFor()

const setups = {
  sql: async () => { await main.getByLabel('SQL 编辑器').waitFor(); await main.locator('.db-data-grid tbody tr').first().waitFor() },
  // 选中单元格后展开“字段详情”预览条：该按钮的深色边框对比度此前从未被任何路由测量到。
  'grid-detail': async () => {
    await main.locator('.db-data-grid tbody td').nth(1).click()
    await main.getByRole('button', { name: '展开字段详情', exact: true }).waitFor()
  },
  // 窄宽结果框的元素在窄容器里按设计 display:none，只能要求已挂载（attached），不能要求可见。
  'sql-narrow-result': async () => {
    await main.locator('.db-query-result-frame').waitFor()
    await main.locator('.db-maintenance-reason').waitFor({ state: 'attached' })
    await main.locator('.db-sql-result-foot .db-sql-foot-hint').waitFor({ state: 'attached' })
    await main.locator('.db-sql-result-foot .db-resource-actions > .db-icon-button').waitFor({ state: 'attached' })
  },
  kafka: async () => {
    console.log('[style-gate] kafka: workspace')
    await main.getByLabel('Kafka 工作区', { exact: true }).waitFor()
    console.log('[style-gate] kafka: topic')
    // Topic 列表是表格：单击选中、双击打开详情页签（catalog-list.tsx onRowDoubleClick）。
    await main.locator('.db-kafka-catalog-list').getByRole('row').filter({ hasText: 'orders' }).first().dblclick()
    // 详情默认落在「分区」：用工作台详情独有的「位点水位」表头确认已打开；列表列头不含它。
    await main.getByRole('columnheader', { name: '位点水位', exact: true }).waitFor()
  },
  redis: async () => {
    await main.getByLabel('Redis 工作区', { exact: true }).waitFor()
    // Key 含 ":" 时树按段折叠：先展开首段，完整 Key 才会作为叶子出现（data-title 仍是完整 Key）。
    const leaf = main.locator('button[data-title="sample:key"]:visible')
    if (!(await leaf.count())) await main.getByRole('button', { name: '展开 sample', exact: true }).click()
    await leaf.click()
    await main.getByLabel('String 值', { exact: true }).waitFor()
  },
  nacos: async () => {
    await main.getByLabel('Nacos 工作区', { exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Group', exact: true }).fill('G')
    await main.getByRole('textbox', { name: '资源名称', exact: true }).fill('app')
    await main.getByRole('button', { name: '搜索', exact: true }).click()
    await main.getByRole('cell', { name: 'app.yaml', exact: true }).waitFor()
    await main.getByRole('cell', { name: 'app.yaml', exact: true }).click()
  },
  // 数据页签不再顺带加载列元数据：先切到「字段」触发 loadMeta，再回「数据」测定表头同行注释。
  object: async () => {
    await main.getByRole('cell', { name: 'original', exact: true }).waitFor()
    await main.getByRole('button', { name: '字段', exact: true }).click()
    await main.getByRole('cell', { name: 'varchar(80)', exact: true }).waitFor()
    await main.getByRole('button', { name: '数据', exact: true }).click()
    await page.waitForFunction(() => [...document.querySelectorAll('.db-grid-column-comment')].some(element => element.getBoundingClientRect().width > 0))
  },
  connection: async () => { await main.getByRole('button', { name: '更多 fixture-long-connection 操作' }).waitFor() },

  'object-columns': async () => { await main.getByRole('cell', { name: 'bigint', exact: true }).waitFor() },
  'object-indexes': async () => { await main.getByRole('cell', { name: 'PRIMARY', exact: true }).waitFor() },
  'object-indexes-unavailable': async () => { await warnNote('索引信息不可用') },
  'object-home': async () => { await main.getByText('orders_archive', { exact: true }).first().waitFor() },
  templates: async () => {
    await openKnowledgeDrawer()
    await main.getByText('每日订单统计', { exact: true }).first().waitFor()
  },
  'oracle-value': async () => {
    await main.getByLabel('Oracle 字段类型操作', { exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Oracle 类型原值编辑', exact: true }).waitFor()
  },
  'connection-form': async () => {
    // 连接表单是 portal 到 body 的弹层，不在 [data-instance=main] 内；类型清单里 Oracle 有侧栏项与卡片两份。
    await page.getByRole('button', { name: 'Oracle', exact: true }).first().click()
    await page.getByRole('textbox').first().waitFor()
  },
  'schema-filter': async () => { await page.getByText('schema_0', { exact: true }).first().waitFor() },
  help: async () => {
    await main.getByRole('button', { name: '使用说明', exact: true }).click()
    await page.locator('.db-help-content').waitFor()
  },
  workbench: async () => { await main.locator('.db-shell').waitFor() },

  'kafka-overview': async () => {
    await main.getByLabel('Kafka 工作区', { exact: true }).waitFor()
    await main.locator('.db-kafka-catalog-list').getByRole('row').filter({ hasText: 'orders' }).first().dblclick()
    await main.getByRole('columnheader', { name: '位点水位', exact: true }).waitFor()
    await warnNote('详情达到大小上限')
  },
  // 内部 Topic 才渲染 .db-kafka-system-row；db-kafka-detail 容器的规则只在它下面命中，
  // 缺这条路由时运行时参与性断言无法覆盖该真实规则。
  'kafka-internal-topic': async () => {
    await main.getByLabel('Kafka 工作区', { exact: true }).waitFor()
    await main.locator('.db-kafka-catalog-list').getByRole('row').filter({ hasText: '__consumer_offsets' }).first().dblclick()
    await main.getByText('系统 Topic', { exact: true }).first().waitFor()
  },
  'kafka-groups': async () => {
    // 该路由直接以 category="groups" 挂载列表（fixture 不提供工作台 navigation，无法靠点页签切分类），
    // 因此也没有 SourceWorkspace 的「Kafka 工作区」标签，等列表行本身即可。
    await main.locator('.db-kafka-catalog-list').getByRole('row').filter({ hasText: 'orders-consumer' }).first().dblclick()
    // 消费概览默认折叠，折叠态下 .db-warning-note 虽在 DOM 但不可见；先展开再断言可见。
    const warn = main.getByText('消费组 Topic 汇总不完整', { exact: false })
    if (!(await warn.first().isVisible().catch(() => false))) {
      const toggle = main.getByRole('button', { name: '消费概览', exact: true })
      if (await toggle.count()) await toggle.first().click()
    }
    await warn.first().waitFor()
  },
  'kafka-query': async () => {
    await main.getByLabel('Kafka 工作区', { exact: true }).waitFor()
    // 当前壳层不再有「对象 / 查询」范围页签：新建入口收在页签条「新建任务」。
    await main.getByRole('button', { name: '新建任务', exact: true }).click()
    // 查询工作台打开后才有的执行按钮：用它证明手动入口确实打开了查询页签。
    await main.getByRole('button', { name: '执行', exact: true }).first().waitFor()
  },
  ai: async () => {
    // AI 查询是页面级组件（AiQueryFrame），不再是源工作区里的同级页签；夹具直接挂载。
    await main.locator('.db-ai-executions').waitFor()
    const history = main.getByRole('button', { name: '打开执行历史', exact: true })
    if (await history.count()) await history.first().click()
    await main.getByText('fixture AI 记录', { exact: false }).first().waitFor()
  },
  knowledge: async () => {
    await main.getByLabel('Kafka 工作区', { exact: true }).waitFor()
    // 经验库由 CommandQueriesPage 直接挂载取样（Kafka 对象页不再提供范围页签入口）。
    await main.getByText('查看 Topic 列表', { exact: false }).first().waitFor()
  },
  'redis-overview': async () => {
    await main.getByLabel('Redis 工作区', { exact: true }).waitFor()
    const leaf = main.locator('button[data-title="sample:key"]:visible')
    if (!(await leaf.count())) await main.getByRole('button', { name: '展开 sample', exact: true }).click()
    await leaf.waitFor()
  },
  'redis-hash': async () => {
    await main.getByLabel('Redis 工作区', { exact: true }).waitFor()
    const leaf = main.locator('button[data-title="profile:hash"]:visible')
    if (!(await leaf.count())) await main.getByRole('button', { name: '展开 profile', exact: true }).click()
    await leaf.click()
    await main.getByRole('cell', { name: 'Alice', exact: true }).waitFor()
  },
  'nacos-overview': async () => {
    await main.getByLabel('Nacos 工作区', { exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Group', exact: true }).waitFor()
  },
  'nacos-concurrency': async () => {
    await main.getByLabel('Nacos 工作区', { exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Group', exact: true }).fill('G')
    await main.getByRole('textbox', { name: '资源名称', exact: true }).fill('app')
    await main.getByRole('button', { name: '搜索', exact: true }).click()
    await main.getByRole('cell', { name: 'app.yaml', exact: true }).waitFor()
    await main.getByRole('button', { name: '编辑', exact: true }).first().click()
    await main.getByRole('button', { name: '预览发布', exact: true }).click()
    await warnNote('当前服务端不支持 CAS 校验')
  },
  'nacos-unknown': async () => {
    await main.getByLabel('Nacos 工作区', { exact: true }).waitFor()
    await main.getByRole('textbox', { name: 'Group', exact: true }).fill('G')
    await main.getByRole('textbox', { name: '资源名称', exact: true }).fill('app')
    await main.getByRole('button', { name: '搜索', exact: true }).click()
    await main.getByRole('cell', { name: 'app.yaml', exact: true }).waitFor()
    await main.getByRole('button', { name: '编辑', exact: true }).first().click()
    await main.getByRole('button', { name: '预览发布', exact: true }).click()
    // 发布确认弹层同样是 portal，须用页面级作用域。
    await page.getByRole('button', { name: '确认发布', exact: true }).click()
    await warnNote('结果需核对')
  },
  'kafka-peek-warning': async () => { await warnNote('读取未遍历完整范围') },
  'kafka-produce-warning': async () => { await warnNote('结果未知，请先核对') },
  'kafka-groups-warning': async () => { await warnNote('结果不完整') },
}

const results = []
// 宽视口补测：720/560/400 覆盖不到 @container 的 ≥1024 / ≥640 断点。
// 只补受影响的路由（结果头动作组只在 sql 路由出现；db-source ≥640 只在真实源工作区出现），不把全量路由再跑两遍。
const WIDE_WIDTHS = [1920, 1400]
const WIDE_ROUTES = ['sql', 'redis']
// 可选：STYLE_GATE_ROUTES=ai,knowledge 只跑指定路由，便于排查；默认全量。
const routeFilter = (process.env.STYLE_GATE_ROUTES || '').split(',').map(item => item.trim()).filter(Boolean)
const routes = Object.keys(setups).filter(route => !routeFilter.length || routeFilter.includes(route))
const wideRoutes = WIDE_ROUTES.filter(route => routes.includes(route))

// CSSOM 只包含“被解析器接受”的规则：真正被整条丢弃的 @container（如名称后直接跟 and）
// 在页面上根本不存在，单靠遍历 CSSOM 无法发现。因此回到源码统计条数并与 CSSOM 多重集对账，
// 同时交叉校验 @container 使用的名字都有对应的 container-name 声明。
// 合法写法包括匿名条件、多条件 and/or、scroll-state()/style()，这里不做形状限制。
const CONTAINER_SOURCES = ['src/client/style.css', 'src/client/theme.css']
// 容器查询函数（不带容器名）；未来新增的函数需补进这里，否则会被误当成“缺空格的具名查询”。
const CONTAINER_FUNCTIONS = /^(style|scroll-state)\s*\(/i

// 把 prelude 解析成“名 + 查询”：名称与条件之间缺空格时按具名解析，
// 与浏览器把它当匿名查询的结果对不上，从而由多重集对账报出缺失。
function parseContainerPrelude(prelude) {
  const clean = prelude.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim()
  const lower = clean.toLowerCase()
  let name = ''
  let query = lower
  if (!lower.startsWith('(') && !lower.startsWith('not (') && !CONTAINER_FUNCTIONS.test(lower)) {
    const named = /^([a-z_-][a-z0-9_-]*)\s+(.+)$/.exec(lower)
    if (named) {
      name = named[1]
      query = named[2]
    } else {
      const compact = /^([a-z_-][a-z0-9_-]*)\(/.exec(lower)
      if (compact) {
        name = compact[1]
        query = lower.slice(compact[1].length)
      }
    }
  }
  return { prelude: clean, name, query, key: `${name}|${normalizeContainerQuery(query)}` }
}

// 扫描源码中的 @container 起始偏移，再换算行号，跨行书写也能定位到 @container 所在行。
function scanContainerSources(text, file) {
  const offsets = [0]
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') offsets.push(index + 1)
  const lineOf = offset => {
    let low = 0, high = offsets.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (offsets[middle] <= offset) low = middle
      else high = middle - 1
    }
    return low + 1
  }
  const rules = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end < 0 ? text.length : end + 2
      continue
    }
    if (char === '"' || char === "'") {
      const quote = char
      index++
      while (index < text.length && text[index] !== quote) index += text[index] === '\\' ? 2 : 1
      index++
      continue
    }
    if (text.slice(index, index + '@container'.length).toLowerCase() !== '@container' || /[\w-]/.test(text[index + 10] || '')) { index++; continue }
    const start = index
    let cursor = index + '@container'.length
    let depth = 0, quote = '', end = text.length
    while (cursor < text.length) {
      const value = text[cursor]
      if (quote) {
        if (value === '\\') { cursor += 2; continue }
        if (value === quote) quote = ''
        cursor++
        continue
      }
      if (value === '"' || value === "'") { quote = value; cursor++; continue }
      if (value === '/' && text[cursor + 1] === '*') {
        const close = text.indexOf('*/', cursor + 2)
        cursor = close < 0 ? text.length : close + 2
        continue
      }
      if (value === '(') depth++
      else if (value === ')') depth--
      else if ((value === '{' || value === ';') && depth === 0) { end = cursor; break }
      cursor++
    }
    rules.push({ file, line: lineOf(start), ...parseContainerPrelude(text.slice(start + '@container'.length, end)) })
    index = end + 1
  }
  return rules
}

// container-name 声明（含 container 简写）用于交叉校验 @container 使用的名字。
function declaredContainerNames(text) {
  const names = new Set()
  const add = value => {
    for (const item of value.split(/[\s,]+/)) {
      const name = item.trim().toLowerCase()
      if (/^[a-z_-][a-z0-9_-]*$/.test(name) && name !== 'none') names.add(name)
    }
  }
  for (const match of text.matchAll(/container-name\s*:\s*([^;}]+)/gi)) add(match[1])
  for (const match of text.matchAll(/(?<![\w-])container\s*:\s*([^;}]+)/gi)) add(match[1].split('/')[0])
  return names
}

// Chrome 会把源码里的 `1` 序列化成 `1/1`（比值写法），这属于合法序列化差异；
// 归一化数值与比值后再比较，避免把合法写法当作者写错。源码扫描与 CSSOM 必须共用同一套归一化。
function normalizeContainerQuery(value) {
  const text = (value || '').toLowerCase().replace(/\s+/g, '')
  // 比值归一只对尺寸查询成立；style()/scroll-state() 的自定义属性值必须原样比较，
  // 否则 style(--x: 1/1) 与 style(--x: 1) 会被误判成同一条件。
  if (/^(style|scroll-state)\s*\(/.test(text)) return text
  return text.replace(/(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)/g, (_, numerator, denominator) => {
    const ratio = Number(numerator) / Number(denominator)
    return Number.isFinite(ratio) ? String(Number(ratio.toFixed(6))) : `${numerator}/${denominator}`
  })
}

// 多重集对账：同一 prelude 可能在源码里出现多次，逐条扣减才能算出真实缺失。
function reconcileContainers(sourceRules, cssomRules) {
  const remaining = new Map()
  for (const rule of cssomRules || []) {
    const key = `${(rule.name || '').toLowerCase()}|${normalizeContainerQuery(rule.query)}`
    remaining.set(key, (remaining.get(key) || 0) + 1)
  }
  const missing = []
  for (const rule of sourceRules) {
    const count = remaining.get(rule.key) || 0
    if (count > 0) remaining.set(rule.key, count - 1)
    else missing.push(rule)
  }
  const extra = [...remaining].flatMap(([key, count]) => Array.from({ length: count }, () => key))
  return { missing, extra, sourceCount: sourceRules.length, cssomCount: (cssomRules || []).length }
}

try {
  await page.goto(origin)
  await page.waitForFunction(() => !!window.fixture)
  for (const route of routes) {
    console.log(`[style-gate] ${route}: mount`)
    await page.evaluate(value => { location.hash = value; window.fixture.setRoute(value) }, route)
    await page.waitForFunction(value => document.querySelector('[data-instance=main]')?.dataset.stylePage === value, route, { timeout: 5000 })
      .catch(async error => { console.error(JSON.stringify(await page.evaluate(() => ({ dataset: document.querySelector('[data-instance=main]')?.dataset, html: document.body.innerHTML.slice(0, 400) })))); throw error })
    await setups[route]()
    console.log(`[style-gate] ${route}: measure light`)
    // 400px 是 479 断点的真实触发宽度：没有它，max-width:479px 的规则永远测不到成立的那一档。
    for (const width of [720, 560, 400]) {
      await page.setViewportSize({ width, height: 900 })
      await theme('light')
      await settle()
      results.push(await page.evaluate(collectStyleMetrics, { page: route, mode: 'light', limits: STYLE_GATE_LIMITS, exemptions: ICON_SIZE_EXEMPTIONS, heightExemptions: HEIGHT_EXEMPTIONS, fontExemptions: FONT_SIZE_EXEMPTIONS }))
      await page.screenshot({ animations: 'disabled', path: resolve(outdir, `${route}-${width}-light.png`) })
    }
    await page.setViewportSize({ width: 720, height: 900 })
    await theme('dark')
    await settle()
    results.push(await page.evaluate(collectStyleMetrics, { page: route, mode: 'dark', limits: STYLE_GATE_LIMITS, exemptions: ICON_SIZE_EXEMPTIONS, heightExemptions: HEIGHT_EXEMPTIONS, fontExemptions: FONT_SIZE_EXEMPTIONS }))
    await page.screenshot({ animations: 'disabled', path: resolve(outdir, `${route}-720-dark.png`) })
  }
  for (const route of wideRoutes) {
    console.log(`[style-gate] ${route}: measure wide ${WIDE_WIDTHS.join('/')}`)
    await page.evaluate(value => { location.hash = value; window.fixture.setRoute(value) }, route)
    await page.waitForFunction(value => document.querySelector('[data-instance=main]')?.dataset.stylePage === value, route, { timeout: 5000 })
    await setups[route]()
    for (const width of WIDE_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      await theme('light')
      await settle()
      results.push(await page.evaluate(collectStyleMetrics, { page: route, mode: 'light', limits: STYLE_GATE_LIMITS, exemptions: ICON_SIZE_EXEMPTIONS, heightExemptions: HEIGHT_EXEMPTIONS, fontExemptions: FONT_SIZE_EXEMPTIONS }))
      await page.screenshot({ animations: 'disabled', path: resolve(outdir, `${route}-${width}-light.png`) })
    }
  }
  assert.deepEqual(errors, [])

  // 源码对账与名字绑定：CSSOM 看不到被整条丢弃的规则，必须回到源码。
  const sourceTexts = await Promise.all(CONTAINER_SOURCES.map(async file => [file, await readFile(file, 'utf8')]))
  const sourceContainers = sourceTexts.flatMap(([file, text]) => scanContainerSources(text, file))
  const declaredNames = new Set(sourceTexts.flatMap(([, text]) => [...declaredContainerNames(text)]))
  const cssomContainerCounts = [...new Set(results.map(item => (item.containers || []).length))]
  console.log(`[style-gate] @container 对账：源码 ${sourceContainers.length} 条 / CSSOM ${cssomContainerCounts.join(',')} 条；container-name 声明 ${declaredNames.size} 个`)
  const sourceViolations = []
  // 无法判定的条件不能算绿灯：单列入运行摘要，供人工复核（只列不判失败）。
  const unverified = []
  // 名字绑定交叉校验：@container 用的名字若没有 container-name 声明，规则会静默失效。
  for (const rule of sourceContainers) {
    if (!rule.name || declaredNames.has(rule.name)) continue
    sourceViolations.push({ page: 'source', width: 0, mode: 'source', rule: 'container-name-binding', selector: `@container ${rule.name}`, measured: `源码 ${rule.file}:${rule.line}；名字 "${rule.name}" 无对应 container-name 声明`, limit: '@container 使用的名字必须有 container-name 声明' })
  }
  // 运行时参与性：源码里有声明 ≠ 页面里真的建立。按 CSSOM 规则身份（名 + 查询 + 内层选择器）
  // 逐条判定，不能用 name|query 聚合，否则同 prelude 的多条规则会共用选择器并集、掩盖单条死规则。
  const normalizeQuery = normalizeContainerQuery
  const ruleIdentity = rule => `${(rule.name || '').toLowerCase()}|${normalizeQuery(rule.query)}|${(rule.selectors || []).map(selector => selector.trim().toLowerCase()).sort().join('\u0001')}`
  // 尺寸查询按语法分类，不靠特性名词猜：以 style( / scroll-state( 开头的不是尺寸容器；
  // 其余（min/max 与 range 语法）一律要求 container-type≠normal。
  const isStyleQuery = query => /^\s*(style|scroll-state)\s*\(/i.test(query || '')
  const cssomRules = [], cssomById = new Map()
  for (const item of results) for (const rule of item.containers || []) {
    if (!rule.name || !(rule.selectors || []).length) continue
    const id = ruleIdentity(rule)
    const known = cssomById.get(id)
    if (known) { known.activeAny = known.activeAny || rule.contextActive !== false; continue }
    const entry = { ...rule, id, name: (rule.name || '').toLowerCase(), activeAny: rule.contextActive !== false }
    cssomById.set(id, entry)
    cssomRules.push(entry)
  }
  // 解析尺寸查询条件：min/max 与 range 都支持；无法判定的单位返回 null（不据此判失败）。
  const pxValue = (value, unit) => (!unit || unit.toLowerCase() === 'px') ? Number(value) : NaN
  const dimensionOf = (key, host) => /height|block-size/i.test(key) ? host.height : host.width
  const compareSize = (left, operator, right) => operator === '>' ? left > right : operator === '>=' ? left >= right : operator === '<' ? left < right : operator === '<=' ? left <= right : Math.abs(left - right) < 0.5
  // 比值等值不能用 0.5 绝对容差：在比值维度上它覆盖 0.3–0.7 整个区间，几乎任意两个比值都"相等"，
  // 等于把 `(aspect-ratio = …)` 判成恒真。改用相对 epsilon（1e-4 相对 + 1e-6 绝对下限）：
  // 可吸收亚像素布局误差（400px 宽元素 0.02px 误差约 5e-5 相对），又能区分 4/3 与 1.333（相对差 2.5e-4）。
  const ratioEqual = (left, right) => Math.abs(left - right) <= Math.max(1e-6, Math.abs(right) * 1e-4)
  const compareRatio = (left, operator, right) => operator === '>' ? left > right : operator === '>=' ? left >= right : operator === '<' ? left < right : operator === '<=' ? left <= right : ratioEqual(left, right)
  // container-type 决定哪些尺寸特性可判定：inline-size 只能查询内联方向，size 才允许 block 方向。
  // inline-size 上的 height/block-size/aspect-ratio/orientation 在浏览器里永不匹配，按死规则判失败。
  const featureOf = inner => {
    const named = inner.trim().match(/^(?:(?:min|max)-)?(width|height|inline-size|block-size)\b/i)
    if (named) return named[1].toLowerCase()
    // range/between 形式的特性名不在开头（如 `200px <= width <= 600px`），取括号内出现的尺寸关键字。
    const anySize = inner.match(/\b(width|height|inline-size|block-size)\b/i)
    if (anySize) return anySize[1].toLowerCase()
    const other = inner.trim().match(/^(aspect-ratio|orientation)\b/i)
    return other ? other[1].toLowerCase() : ''
  }
  const featureSupported = (feature, host) => {
    if (!feature) return true
    if (host.type === 'size') return true
    if (host.type !== 'inline-size') return false
    return feature !== 'height' && feature !== 'block-size' && feature !== 'aspect-ratio' && feature !== 'orientation'
  }
  const queryFeatures = query => [...(query || '').matchAll(/\(([^()]*)\)/g)].map(match => featureOf(match[1])).filter(Boolean)
  // 比值写法：`3`、`4/3` 等价于数值；分母为 0 视为无法判定。
  const ratioValue = value => {
    const text = (value || '').trim()
    const slash = text.match(/^([\d.]+)\s*\/\s*([\d.]+)$/)
    if (slash) return Number(slash[2]) === 0 ? NaN : Number(slash[1]) / Number(slash[2])
    return /^[\d.]+$/.test(text) ? Number(text) : NaN
  }
  const conditionHolds = (condition, host) => {
    const text = condition.trim()
    const feature = featureOf(text)
    if (feature && !featureSupported(feature, host)) return false
    // size 容器上 orientation / aspect-ratio 可以用实际宽高真判，不能再以 null 放行。
    const orientation = text.match(/^orientation\s*:\s*(landscape|portrait)$/i)
    if (orientation) {
      if (!(host.height > 0)) return null
      // 与 CSS 规范一致：宽 > 高才是 landscape，正方形归 portrait。
      const landscape = host.width > host.height
      return orientation[1].toLowerCase() === 'landscape' ? landscape : !landscape
    }
    const aspect = text.match(/^aspect-ratio\s*(>=|<=|>|<|=)\s*([\d.]+\s*\/\s*[\d.]+|[\d.]+)$/i)
    if (aspect) {
      if (!(host.height > 0)) return null
      const target = ratioValue(aspect[2])
      return Number.isFinite(target) ? compareRatio(host.width / host.height, aspect[1], target) : null
    }
    const prefix = text.match(/^(min|max)-(width|height|inline-size|block-size)\s*:\s*([\d.]+)([a-z%]*)$/i)
    if (prefix) {
      const target = pxValue(prefix[3], prefix[4])
      if (!Number.isFinite(target)) return null
      const actual = dimensionOf(prefix[2], host)
      return prefix[1].toLowerCase() === 'min' ? actual >= target : actual <= target
    }
    const exact = text.match(/^(width|height|inline-size|block-size)\s*:\s*([\d.]+)([a-z%]*)$/i)
    if (exact) {
      const target = pxValue(exact[2], exact[3])
      return Number.isFinite(target) ? Math.abs(dimensionOf(exact[1], host) - target) < 0.5 : null
    }
    const range = text.match(/^(width|height|inline-size|block-size)\s*(>=|<=|>|<|=)\s*([\d.]+)([a-z%]*)$/i)
    if (range) {
      const target = pxValue(range[3], range[4])
      return Number.isFinite(target) ? compareSize(dimensionOf(range[1], host), range[2], target) : null
    }
    const between = text.match(/^([\d.]+)([a-z%]*)\s*(<=|<)\s*(width|height|inline-size|block-size)\s*(<=|<)\s*([\d.]+)([a-z%]*)$/i)
    if (between) {
      const low = pxValue(between[1], between[2]), high = pxValue(between[6], between[7])
      if (!Number.isFinite(low) || !Number.isFinite(high)) return null
      const actual = dimensionOf(between[4], host)
      // 下界是“下界 ≤ 宿宽”，比较方向必须与字面相反：`200px <= width` → width >= 200px。
      return compareSize(actual, between[3] === '<=' ? '>=' : '>', low) && compareSize(actual, between[5], high)
    }
    return null
  }
  const queryHolds = (query, host) => {
    const text = (query || '').trim()
    const negative = /^not\s+/i.test(text)
    const body = negative ? text.replace(/^not\s+/i, '') : text
    const groups = [...body.matchAll(/\(([^()]*)\)/g)].map(match => match[1].trim()).filter(inner => !/^(style|scroll-state)\b/i.test(inner))
    if (!groups.length) return null
    const outcomes = groups.map(inner => conditionHolds(inner, host))
    const isOr = /\)\s+or\s+\(/i.test(body)
    const result = isOr
      ? (outcomes.some(value => value === true) ? true : outcomes.every(value => value === false) ? false : null)
      : (outcomes.some(value => value === false) ? false : outcomes.every(value => value === true) ? true : null)
    return negative && result !== null ? !result : result
  }
  // 源码行号按 name|query 分组、与 CSSOM 的出现顺序一一配对（条数不一致由上面的对账负责）。
  const sourceByPrelude = new Map()
  for (const rule of sourceContainers) {
    const list = sourceByPrelude.get(rule.key) || []
    list.push(rule)
    sourceByPrelude.set(rule.key, list)
  }
  const sourceCursor = new Map()
  const hostsByMode = new Map()
  for (const item of results) {
    const list = hostsByMode.get(item.mode) || []
    for (const host of item.containerHosts || []) list.push({ ...host, page: item.page, width: item.viewport.width })
    hostsByMode.set(item.mode, list)
  }
  // 子集运行（STYLE_GATE_ROUTES）天然缺少部分容器覆盖，参与性断言只在全量运行时强制。
  if (routeFilter.length) {
    console.log('[style-gate] STYLE_GATE_ROUTES 生效：跳过运行时参与性断言（全量运行才强制）；本次结果只算 PARTIAL')
  } else {
    for (const rule of cssomRules) {
      const preludeKey = `${rule.name}|${normalizeQuery(rule.query)}`
      const sourceList = sourceByPrelude.get(preludeKey) || []
      const cursor = sourceCursor.get(preludeKey) || 0
      sourceCursor.set(preludeKey, cursor + 1)
      const sourceRule = sourceList[cursor] || sourceList[sourceList.length - 1]
      const where = sourceRule ? `源码 ${sourceRule.file}:${sourceRule.line}` : '源码位置未知'
      const selectorText = rule.selectors.join(' / ')
      // 规则挂在不会生效的 @media/@supports 下：算出“存在”也只是摆设，按失败处理。
      // 注意这类规则仍保留在 CSSOM 里参与条数对账，上下文只影响参与性判定。
      if (!rule.activeAny) {
        sourceViolations.push({ page: 'source', width: 0, mode: 'context', rule: 'container-inactive-context', selector: `@container ${rule.name} ${rule.query}`, measured: `${where}；规则位于不匹配的 @media/@supports 下，在所有测量上下文均未生效；规则选择器 ${selectorText}`, limit: '源码中的 @container 必须在至少一个测量上下文生效' })
        continue
      }
      const size = !isStyleQuery(rule.query)
      // 跨视口/主题聚合：某条规则只要在任一已测量上下文参与即算参与；
      // 只有“所有已测量视口/主题下都不成立”才判失败，避免把只在窄宽生效的断点误判成死规则。
      const observations = results.flatMap(item => (item.containerHosts || [])
        .filter(host => (host.name || '').toLowerCase() === rule.name)
        .map(host => ({ ...host, page: item.page, mode: item.mode, viewport: item.viewport.width })))
      if (!size) {
        if (observations.length) continue
        sourceViolations.push({ page: 'source', width: 0, mode: 'any', rule: 'container-runtime-participation', selector: `@container ${rule.name} ${rule.query}`, measured: `${where}；所有已测量视口/主题下没有任何元素的计算 container-name 含 "${rule.name}"（style()/scroll-state() 只要求名字存在）；规则选择器 ${selectorText}；请把容器挂到 main 或 popover 层`, limit: '每条具名 style()/scroll-state() @container 至少在一个路由/主题存在同名容器' })
        continue
      }
      const matched = observations.filter(host => host.established && host.matchedSelectors.some(selector => rule.selectors.includes(selector)))
      const verdicts = matched.map(host => ({ host, verdict: (host.width > 0 || host.height > 0) ? queryHolds(rule.query, host) : false }))
      if (verdicts.some(entry => entry.verdict === true)) continue
      // 条件无法判定（null）时既不能算通过，也不能判失败：单列“未验证条件”供人工复核。
      const undecided = verdicts.filter(entry => entry.verdict === null)
      if (undecided.length) {
        for (const { host } of undecided) unverified.push({ page: host.page, width: host.viewport, mode: host.mode, selector: `@container ${rule.name} ${rule.query}`, query: rule.query, target: selectorText, where, reason: '条件含无法判定的语法（非 px 单位、未知特性等），浏览器结果未经验证' })
        continue
      }
      const unsupported = matched.find(host => queryFeatures(rule.query).some(feature => !featureSupported(feature, host)))
      const dimensions = [...new Set(matched.map(host => `${host.mode}@${host.viewport} ${host.element}（container-type=${host.type}，内容盒 ${Math.round(host.width)}×${Math.round(host.height)}px）`))].slice(0, 4).join('；')
      const detail = !observations.length
        ? `所有已测量视口/主题下没有任何元素的计算 container-name 含 "${rule.name}"；请把容器挂到 main 或 popover 层`
        : !matched.length
          ? '所有已测量视口/主题下没有同时满足「容器已建立（container-type≠normal）+ 后代命中该规则」的容器；请把容器挂到 main 或 popover 层'
          : unsupported
            ? `查询 ${rule.query} 含 container-type=${unsupported.type} 不支持的特性（inline-size 只能查询 width/min-width/max-width/inline-size；block 方向与 aspect-ratio/orientation 需 container-type:size），浏览器在该宿主上永不匹配；命中宿主：${dimensions}`
            : `查询条件 ${rule.query} 在所有已测量视口/主题下都不成立（${dimensions}）`
      sourceViolations.push({ page: 'source', width: 0, mode: 'any', rule: 'container-runtime-participation', selector: `@container ${rule.name} ${rule.query}`, measured: `${where}；${detail}；规则选择器 ${selectorText}`, limit: '每条具名尺寸 @container 至少在一个路由/主题/视口后代命中且条件成立' })
    }
  }
  // 名字挂了却没建立尺寸容器（container-type:normal）：仅尺寸类规则要求 type≠normal。
  const sizeNames = new Set(cssomRules.filter(rule => !isStyleQuery(rule.query)).map(rule => rule.name))
  for (const [mode, list] of hostsByMode) for (const host of list) {
    if (host.established) continue
    if (!sizeNames.has((host.name || '').toLowerCase())) continue
    sourceViolations.push({ page: host.page, width: host.width, mode, rule: 'container-name-without-type', selector: `@container ${host.name}`, measured: `${host.element} 命中容器名 "${host.name}" 但 container-type=${host.type}；请把容器挂到 main 或 popover 层`, limit: '尺寸容器名必须与 container-type 一起声明' })
  }
  const mismatch = results.map(item => ({ item, diff: reconcileContainers(sourceContainers, item.containers) }))
    .find(({ diff }) => diff.missing.length || diff.extra.length || diff.sourceCount !== diff.cssomCount)
  if (mismatch) {
    const { item, diff } = mismatch
    const details = []
    if (diff.sourceCount !== diff.cssomCount) details.push(`源码 ${diff.sourceCount} 条 / CSSOM ${diff.cssomCount} 条`)
    if (diff.missing.length) details.push('CSSOM 缺少 ' + diff.missing.map(rule => `${rule.prelude.replace(/\s+/g, ' ')}（${rule.file}:${rule.line}）`).join('、'))
    if (diff.extra.length) details.push('CSSOM 多出 ' + diff.extra.join('、'))
    sourceViolations.push({ page: item.page, width: item.viewport.width, mode: item.mode, rule: 'container-source-reconcile', selector: 'source/@container', measured: details.join('；'), limit: '源码与 CSSOM 的 @container 1:1 对应' })
  }

  const seen = new Set()
  const violations = results.flatMap(item => item.violations.map(violation => ({ ...violation, page: item.page, width: item.viewport.width, mode: item.mode })))
    .concat(sourceViolations)
    .filter(violation => { const key = [violation.page, violation.width, violation.mode, violation.rule, violation.selector, violation.measured].join('|'); if (seen.has(key)) return false; seen.add(key); return true })
  const grouped = new Map()
  for (const violation of violations) grouped.set(violation.rule, [...(grouped.get(violation.rule) || []), violation])
  const byPage = new Map()
  for (const violation of violations) byPage.set(violation.page, [...(byPage.get(violation.page) || []), violation])

  const partial = routeFilter.length > 0
  // CI 里强制忽略逃生门：子集结果无论如何都不能当作通过；本地排查才允许显式放行。
  const allowPartial = process.env.STYLE_GATE_ALLOW_PARTIAL === '1' && !process.env.CI
  // 两行提示豁免必须留痕：逐条进入运行摘要与 result.json，避免“豁免”变成静默放行。
  const hintWraps = results.flatMap(item => (item.hintWraps || []).map(entry => ({ page: item.page, width: item.viewport.width, mode: item.mode, ...entry })))
  // 未验证条件同样必须留痕：只列不判失败，但不得静默算作已验证。
  const unverifiedConditions = [...new Map(unverified.map(entry => [[entry.page, entry.width, entry.mode, entry.selector].join('|'), entry])).values()]
  const report = {
    status: violations.length ? 'FAIL' : partial ? 'PARTIAL' : 'PASS',
    partial,
    limits: STYLE_GATE_LIMITS,
    pages: routes,
    widths: [720, 560, 400],
    // 宽视口只补受影响路由，单独记账，避免被误读成“全量都测了 1920/1400”。
    wide: { routes: wideRoutes, widths: WIDE_WIDTHS },
    wideContainers: results.filter(item => item.viewport.width >= Math.min(...WIDE_WIDTHS))
      .flatMap(item => (item.containerHosts || []).filter(host => host.name === 'db-result')
        .map(host => ({ page: item.page, viewport: item.viewport.width, width: Math.round(host.width), height: Math.round(host.height), type: host.type }))),
    counts: results.reduce((sum, item) => { for (const [key, value] of Object.entries(item.counts)) sum[key] = (sum[key] || 0) + value; return sum }, {}),
    containers: { source: sourceContainers.length, cssom: cssomContainerCounts },
    accent: results.filter(item => item.mode === 'light').map(item => ({ page: item.page, width: item.viewport.width, ...item.accent })),
    overflow: results.map(item => ({ page: item.page, width: item.viewport.width, mode: item.mode, ...item.overflow })),
    hintWraps,
    unverifiedConditions,
    // 具名豁免的命中台账：验证命令据此逐条做反证；无命中记录的豁免视为死豁免。
    exemptionMatches: [...new Map(results.flatMap(item => item.exemptionsSeen || [])
      .map(entry => [[entry.kind, entry.key || entry.scope, entry.page, entry.width, entry.mode, entry.size].join('|'), entry])).values()],
    violations,
  }
  await writeFile(resolve(outdir, 'result.json'), JSON.stringify(report, null, 2))
  console.log(`[style-gate] ≤480px 两行提示豁免：${hintWraps.length} 条（只列不判失败）`)
  for (const entry of hintWraps) console.log(`  HINT-WRAP ${entry.page}@${entry.width} ${entry.mode} ${entry.selector} 实测 ${entry.measured}，上限 ${entry.limit}（${entry.lines} 行）`)
  console.log(`[style-gate] 未验证条件：${unverifiedConditions.length === 0 ? '空' : unverifiedConditions.length + ' 条（只列不判失败，不得算作已验证）'}`)
  for (const entry of unverifiedConditions) console.log(`  UNVERIFIED ${entry.page}@${entry.width} ${entry.mode} ${entry.selector} 条件 ${entry.query}，目标 ${entry.target}；${entry.reason}`)
  console.log(`[style-gate] 按页面归组的不达标清单：${violations.length} 项`)
  for (const [page, list] of byPage) console.log(`FAIL ${page}: ${list.length}\n` + list.slice(0, 12).map(v => `  ${v.page}@${v.width} ${v.selector} 实测 ${v.measured}，要求 ${v.limit}`).join('\n'))
  for (const [rule, list] of grouped) console.log(`FAIL ${rule}: ${list.length}\n` + list.slice(0, 10).map(v => `  ${v.page}@${v.width} ${v.selector} 实测 ${v.measured}，要求 ${v.limit}`).join('\n'))
  if (violations.length) {
    const first = violations.slice(0, 5).map(v => `${v.page}@${v.width} ${v.rule} ${v.selector} 实测 ${v.measured}，要求 ${v.limit}` + (process.env.STYLE_GATE_DEBUG_HTML ? `\n  HTML ${v.debugHtml || ''}` : ''))
    throw new Error(`style gate failed: ${violations.length} 项不达标\n` + first.join('\n'))
  }
  // 具名豁免可复跑验证（STYLE_GATE_EXEMPTION_CHECK=1）：
  // 每条豁免做两次反证——A 去掉豁免后原设计值必须重新判红；B 把实现改坏到非设计值后必须判红。
  // 无命中元素的豁免直接判失败，避免“看起来已处理”的死豁免。
  if (process.env.STYLE_GATE_EXEMPTION_CHECK === '1') {
    const matches = report.exemptionMatches
    const passed = [], failures = []
    const measureAt = async (hit, overrides = {}, mutation = '') => {
      await page.setViewportSize({ width: hit.width, height: 900 })
      // 整页重载确保每条反证都从干净状态重新挂载：同一路由连续测量时，仅 setRoute 不会重建 shell，
      // 前一次已打开详情的页面会找不到列表行（例如 Kafka 的 Topic 列表）。
      await page.goto(origin)
      await page.waitForFunction(() => !!window.fixture)
      await page.evaluate(value => { location.hash = value; window.fixture.setRoute(value) }, hit.page)
      await page.waitForFunction(value => document.querySelector('[data-instance=main]')?.dataset.stylePage === value, hit.page, { timeout: 5000 })
      await setups[hit.page]()
      await theme(hit.mode)
      await settle()
      const tag = mutation ? await page.addStyleTag({ content: mutation }) : null
      const measured = await page.evaluate(collectStyleMetrics, {
        page: hit.page, mode: hit.mode, limits: STYLE_GATE_LIMITS,
        exemptions: ICON_SIZE_EXEMPTIONS, heightExemptions: HEIGHT_EXEMPTIONS, fontExemptions: FONT_SIZE_EXEMPTIONS,
        ...overrides,
      })
      if (tag) await tag.evaluate(el => el.remove())
      return measured
    }
    const sameSelector = (selector, key) => selector === key || selector.startsWith(key + ' ')
    const hasViolation = (measured, rule, predicate) => (measured.violations || []).some(item => item.rule === rule && predicate(item))
    const verify = async (label, hit, run) => {
      if (!hit) {
        failures.push(`${label}: 无命中元素（冻结值未在任何路由/主题实测到）`)
        console.log(`FAIL EXEMPT ${label}: 无命中元素`)
        return
      }
      try {
        const [withoutExemption, mutated] = await run()
        const reasons = []
        if (!withoutExemption) reasons.push('去掉豁免后违规未重现')
        if (!mutated) reasons.push('改坏到非设计值后违规未重现')
        if (reasons.length) {
          failures.push(`${label}: ${reasons.join('；')}`)
          console.log(`FAIL EXEMPT ${label}: ${reasons.join('；')}`)
        } else {
          passed.push(label)
          console.log(`PASS EXEMPT ${label}（${hit.page}@${hit.width} ${hit.mode}）`)
        }
      } catch (error) {
        failures.push(`${label}: ${error.message}`)
        console.log(`FAIL EXEMPT ${label}: ${error.message}`)
      }
    }
    for (const [key, def] of Object.entries(ICON_SIZE_EXEMPTIONS)) {
      const hit = matches.find(item => item.kind === 'icon' && item.key === key && item.matched)
      await verify(`icon ${key} @${def.size}`, hit, async () => {
        const without = Object.fromEntries(Object.entries(ICON_SIZE_EXEMPTIONS).filter(([name]) => name !== key))
        const a = hasViolation(await measureAt(hit, { exemptions: without }), 'interactive-min-height', item => sameSelector(item.selector, key))
        // 侧栏按钮的尺寸由 min-width/min-height 兜底，改坏时必须连 min-* 一起压下去，否则高度仍是设计值。
        const b = hasViolation(await measureAt(hit, {}, `${key}{width:${def.size - 1}px!important;height:${def.size - 1}px!important;min-width:${def.size - 1}px!important;min-height:${def.size - 1}px!important}`), 'interactive-min-height', item => sameSelector(item.selector, key))
        return [a, b]
      })
    }
    for (const def of HEIGHT_EXEMPTIONS) {
      const hit = matches.find(item => item.kind === 'height' && item.scope === def.scope && item.matched)
      await verify(`height ${def.scope} @${def.size}`, hit, async () => {
        const without = HEIGHT_EXEMPTIONS.filter(item => item.scope !== def.scope)
        const a = hasViolation(await measureAt(hit, { heightExemptions: without }), 'interactive-min-height', item => parseFloat(item.measured) === def.size)
        const b = hasViolation(await measureAt(hit, {}, `${def.scope}{height:${def.size - 1}px!important;min-height:${def.size - 1}px!important}`), 'interactive-min-height', item => parseFloat(item.measured) === def.size - 1)
        return [a, b]
      })
    }
    for (const def of FONT_SIZE_EXEMPTIONS) {
      const hit = matches.find(item => item.kind === 'font' && item.scope === def.scope && item.matched)
      await verify(`font ${def.scope} @${def.size}`, hit, async () => {
        const without = FONT_SIZE_EXEMPTIONS.filter(item => !(item.scope === def.scope && item.size === def.size && item.maxWidth === def.maxWidth))
        const a = hasViolation(await measureAt(hit, { fontExemptions: without }), 'font-min-size', item => parseFloat(item.measured) === def.size)
        const b = hasViolation(await measureAt(hit, {}, `${def.scope}, ${def.scope} *{font-size:${def.size - 0.5}px!important}`), 'font-min-size', item => parseFloat(item.measured) === def.size - 0.5)
        return [a, b]
      })
    }
    await writeFile(resolve(outdir, 'exemptions.json'), JSON.stringify({ status: failures.length ? 'FAIL' : 'PASS', passed, failures }, null, 2))
    console.log(`[style-gate] 具名豁免验证：${passed.length} 通过 / ${failures.length} 失败`)
    if (failures.length) throw new Error('exemption check failed: ' + failures.join(' | '))
  }
  console.log(JSON.stringify({ status: report.status, pages: report.pages, widths: report.widths, counts: report.counts, hintWraps: hintWraps.length }))
  // 子集运行只用于定位问题，不能伪装成通过：status 固定 PARTIAL，并以非零退出码交付。
  if (partial && !allowPartial) {
    console.error('[style-gate] 子集运行不构成通过：结果为 PARTIAL；人工调试放行请设置 STYLE_GATE_ALLOW_PARTIAL=1')
    process.exitCode = 2
  }
  if (partial && allowPartial) {
    console.warn('[style-gate] ⚠️ 子集运行已被 STYLE_GATE_ALLOW_PARTIAL=1 放行，结果仅用于本地排查；CI 下该开关会被强制忽略')
  }
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
