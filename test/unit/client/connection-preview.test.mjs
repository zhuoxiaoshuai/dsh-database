import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionEnvironmentTag, connectionTypeTag } from '../../../src/client/workspace/shell/connection-meta.ts'
import { shortVersion } from '../../../src/shared/connection-test-text.ts'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'

const runtime = createHookRuntime()
const { connectionPreviewRows } = await loadTsxModule(
  new URL('../../../src/client/workspace/parts/controls/connection-preview.tsx', import.meta.url),
  runtime,
  {
    overrides: {
      '../../shell/connection-meta.ts': { connectionEnvironmentTag, connectionTypeTag },
      '../../../../shared/connection-test-text.ts': { shortVersion },
      '../theme/use-workbench-theme.ts': { useWorkbenchTheme: () => ({ attributes: {}, style: {} }) },
      'react-dom': { createPortal: () => null },
    },
  },
)

test('kafka brokers render as one address row and suppress host/port rows', () => {
  const rows = connectionPreviewRows({
    dialect: 'kafka',
    name: 'events',
    settings: { brokers: ['b1.example:9092', '', 'b2.example:9092'], host: 'ignored', port: 9092 },
  })
  assert.deepEqual(rows, [{ label: '地址', value: 'b1.example:9092, b2.example:9092' }])
})

test('oracle database field is labelled service name and other fields keep order', () => {
  const rows = connectionPreviewRows({
    dialect: 'oceanbase-oracle',
    name: 'oracle',
    version: '19.21.0.0.0',
    settings: { host: 'ora.example', port: 1521, username: 'scott', database: 'ORCLPDB1', tenant: 'acme', cluster: 'c1', instanceName: 'inst', namespace: 'ns' },
  })
  assert.deepEqual(rows, [
    { label: '地址', value: 'ora.example' },
    { label: '端口', value: '1521' },
    { label: '用户名', value: 'scott' },
    { label: '服务名', value: 'ORCLPDB1' },
    { label: '租户', value: 'acme' },
    { label: '集群', value: 'c1' },
    { label: '实例', value: 'inst' },
    { label: '命名空间', value: 'ns' },
    { label: '版本', value: '19.21.0.0.0' },
  ])
})

test('empty values are omitted and credentials never enter preview rows', () => {
  const rows = connectionPreviewRows({
    dialect: 'mysql',
    name: 'main',
    settings: {
      host: 'db.example',
      port: 3306,
      username: 'reader',
      database: 'app',
      password: 'plain-secret',
      protectedPassword: 'encrypted-secret',
      certificate: 'certificate-secret',
      ca: 'ca-secret',
    },
  })
  const text = JSON.stringify(rows)
  assert.deepEqual(rows.map(row => row.label), ['地址', '端口', '用户名', '数据库'])
  assert.doesNotMatch(text, /secret/)
})