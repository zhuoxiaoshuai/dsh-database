/**
 * 连接树的只读查询：文件夹层级 + 连接名分开两个参数。
 *
 * 口径：
 * - `folder` 只匹配文件夹路径（逐段连续、大小写不敏感）；
 * - `query` 只匹配连接名/ID（模糊）；
 * - 结果是扁平连接列表，每条带 folderPath，不单独返回文件夹节点；
 * - 只有 includeFolders 才回整棵树；全程零登录、零派发。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'

const FOLDERS = [
  { id: 'dev', name: 'dev' },
  { id: 'a', name: 'a', parentId: 'dev' },
  { id: 'b', name: 'b', parentId: 'dev' },
  { id: 'ba', name: 'a', parentId: 'b' },
  { id: 'prod', name: 'prod' },
  { id: 'c', name: 'c', parentId: 'prod' },
]

function connectionsOf() {
  return [
    connectionOf({ id: 'conn-a-1', name: '1', folderId: 'a' }),
    connectionOf({ id: 'conn-a-2', name: '2', folderId: 'a' }),
    connectionOf({ id: 'conn-b-1', name: '1', folderId: 'b' }),
    connectionOf({ id: 'conn-ba-1', name: '1', folderId: 'ba' }),
    connectionOf({ id: 'conn-p-1', name: '1', folderId: 'c' }),
    connectionOf({ id: 'conn-root', name: 'root' }),
  ]
}

function v2Surface({ plans } = {}) {
  const control = createControlledService({ connections: connectionsOf(), folders: FOLDERS })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(plans === undefined ? {} : { plans }),
  })
  return { control, surface }
}

const ids = receipt => receipt.targets.map(item => item.connectionId)
const paths = receipt => receipt.targets.map(item => item.folderPath)

test('should return connections in every child folder when only the parent folder is given', async () => {
  const { control, surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev', query: '1' })

  assert.equal(receipt.targetCount, 3, JSON.stringify(receipt))
  assert.deepEqual(ids(receipt), ['conn-a-1', 'conn-b-1', 'conn-ba-1'])
  assert.deepEqual(paths(receipt), ['dev/a', 'dev/b', 'dev/b/a'], '每条连接自带完整层级，不单独返回文件夹条目')
  assert.equal('folders' in receipt, false, '默认不返回文件夹树')
  assert.equal(control.state.logins, 0)
  assert.deepEqual(control.dispatch, [])
})

test('should narrow to one child folder when the folder path is deeper', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev/a', query: '1' })

  assert.equal(receipt.targetCount, 1)
  assert.deepEqual(ids(receipt), ['conn-a-1'])
  assert.deepEqual(paths(receipt), ['dev/a'])
})

test('should require folder segments to be contiguous', async () => {
  const { surface } = v2Surface()

  // dev/b/a 里虽然有 dev 和 a，但中间隔着 b：不能被 dev/a 命中。
  const deep = await surface.invoke('db_status', { folder: 'dev/a', query: '1' })
  assert.deepEqual(ids(deep), ['conn-a-1'])

  // 只给末段 a 时，两个层级的 a 都应命中。
  const leaf = await surface.invoke('db_status', { folder: 'a', query: '1' })
  assert.deepEqual(ids(leaf).sort(), ['conn-a-1', 'conn-ba-1'])
})

test('should match every level when only the connection name is given', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { query: '1' })

  assert.equal(receipt.targetCount, 4)
  assert.deepEqual(ids(receipt).sort(), ['conn-a-1', 'conn-b-1', 'conn-ba-1', 'conn-p-1'])
  assert.deepEqual(paths(receipt).sort(), ['dev/a', 'dev/b', 'dev/b/a', 'prod/c'])
})

test('should list all connections under a folder when no name is given', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'dev' })

  assert.equal(receipt.targetCount, 4)
  assert.deepEqual(ids(receipt).sort(), ['conn-a-1', 'conn-a-2', 'conn-b-1', 'conn-ba-1'])
  assert.equal(paths(receipt).every(path => path.startsWith('dev/')), true)
})

test('should ignore case and keep root-level connections without a folder path', async () => {
  const { surface } = v2Surface()

  const upper = await surface.invoke('db_status', { folder: 'DEV', query: '1' })
  assert.equal(upper.targetCount, 3)

  const root = await surface.invoke('db_status', { query: 'root' })
  assert.equal(root.targetCount, 1)
  assert.equal(root.targets[0].connectionId, 'conn-root')
  assert.equal('folderPath' in root.targets[0], false, '根级连接不返回空路径')
})

test('should return folder hints instead of the whole tree when nothing matches', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { folder: 'uat' })

  assert.equal(receipt.targetCount, 0)
  assert.deepEqual(receipt.targets, [])
  assert.deepEqual(receipt.folderHint.slice(0, 3), ['dev', 'dev/a', 'dev/b'])
  assert.equal(receipt.folderHint.length <= 10, true)
})

test('should return the folder tree only when includeFolders is explicit', async () => {
  const { surface } = v2Surface()

  const receipt = await surface.invoke('db_status', { includeFolders: true, folder: 'dev' })

  assert.equal(receipt.folders.length, 6)
  const risk = receipt.folders.find(item => item.id === 'a')
  assert.deepEqual(risk, { id: 'a', name: 'a', parentId: 'dev', path: 'dev/a' })
})

test('should apply the folder filter regardless of the workset plan', async () => {
  // 方案只带 fields：不再限定连接，状态清单必须是本地全部命中项。
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 50 } }
  const { control, surface } = v2Surface({ plans: { [OWNER]: plan } })

  const receipt = await surface.invoke('db_status', { folder: 'dev', query: '1' })

  assert.equal(receipt.workset, 'active')
  assert.equal(receipt.targetCount, 3, JSON.stringify(receipt))
  assert.deepEqual(ids(receipt), ['conn-a-1', 'conn-b-1', 'conn-ba-1'])
  assert.equal(control.state.logins, 0)
  assert.deepEqual(control.dispatch, [])
})

test('should expose folder paths on the v1 status connection list', async () => {
  const control = createControlledService({ connections: connectionsOf(), folders: FOLDERS })
  const surface = createSurface({ service: control.service, v1: true })

  const receipt = await surface.invoke('database_status', {})

  const byId = new Map(receipt.connections.map(item => [item.connectionId, item]))
  assert.equal(byId.get('conn-a-1').folderPath, 'dev/a')
  assert.equal(byId.get('conn-p-1').folderPath, 'prod/c')
  assert.equal('folderPath' in byId.get('conn-root'), false)
  assert.equal(control.state.logins, 0)
  assert.deepEqual(control.dispatch, [])
})
