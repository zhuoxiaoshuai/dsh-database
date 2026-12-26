/**
 * 工作集「建议连接（仅提示）」字段：插件自己的普通字段，现枚举全部连接与文件夹。
 *
 * 口径：
 * - 它只是把「这次优先用哪些连接」提示给 AI，值进提示词；没有方案范围、没有任何 preferredIds；
 * - 三层：文件夹（`folder:` 前缀）→ 连接（连接 id）→ 库/逻辑库/主题/命名空间（`连接id/子项`）；
 * - label 给人看（带计数/状态），promptLabel 给提示词用（纯名称，不带计数/状态）；
 * - 工作集只保留实时字段：没有连接树就不声明任何字段，不再兜底静态业务字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { worksetFieldsFor } from '../../../../src/index.ts'
import { assembleWorksetTree } from '../../../../src/host/workset-tree.ts'

const connection = (overrides = {}) => ({
  id: 'conn-1',
  name: '主库',
  dialect: 'mysql',
  environment: 'sit',
  live: true,
  generation: 'gen-1',
  folderId: undefined,
  databases: [],
  ...overrides,
})

const noChildren = () => Promise.resolve({ children: [], truncated: false })

test('should declare nothing when the tree is unavailable', () => {
  assert.deepEqual(worksetFieldsFor(), [])
})

test('should declare only the live scope field', async () => {
  const fields = worksetFieldsFor(async () => [
    {
      value: 'folder:f1',
      label: 'dev · 1 个连接',
      promptLabel: 'dev',
      children: [{
        value: 'conn-1',
        label: '主库 · SIT · 已连接 · 2 个数据库',
        promptLabel: '主库',
        dialect: 'mysql',
        status: 'online',
        childLabel: '数据库',
        children: [
          { value: 'order_db', label: 'order_db', children: [] },
          { value: 'user_db', label: 'user_db', children: [] },
        ],
      }],
    },
  ])

  assert.deepEqual(fields.map(field => field.key), ['scope'])
  const scope = fields[0]
  assert.equal(scope.type, 'tree-multi-select')
  assert.equal(scope.label, '建议连接（仅提示）')
  assert.match(scope.description, /方案不限定连接/)
  assert.equal(scope.expose, 'prompt')
  assert.equal(typeof scope.options, 'function', '连接树必须现枚举')

  const options = await scope.options({ plugin: 'dsh-db-suite', field: 'scope' })
  assert.deepEqual(options, [{
    value: 'folder:f1',
    label: 'dev · 1 个连接',
    promptLabel: 'dev',
    selectable: false, // 文件夹只是分组：值里放文件夹 id 没有意义
    children: [{
      value: 'conn-1',
      label: '主库 · SIT · 已连接 · 2 个数据库',
      promptLabel: '主库',
      children: [
        { value: 'conn-1/order_db', label: 'order_db' },
        { value: 'conn-1/user_db', label: 'user_db' },
      ],
    }],
  }], '文件夹不可选；promptLabel 用纯名；连接节点的子项 value 必须全树唯一（连接 id/子项）')
})

test('should enumerate folders, connections and the ungrouped bucket', async () => {
  const tree = await assembleWorksetTree(
    [
      connection({ id: 'a', name: 'A', folderId: 'dev' }),
      connection({ id: 'b', name: 'B', folderId: 'dev/ci' }),
      connection({ id: 'c', name: 'C' }),
      connection({ id: 'd', name: 'D', folderId: 'gone' }),
    ],
    [
      { id: 'dev', name: 'dev' },
      { id: 'dev/ci', name: 'ci', parentId: 'dev' },
    ],
    noChildren,
  )

  assert.deepEqual(tree.map(node => node.value), ['folder:dev', 'folder:__ungrouped__'])
  assert.equal(tree[0].label, 'dev · 2 个连接')
  assert.equal(tree[0].promptLabel, 'dev', '提示词路径不带目录计数')
  // 目录习惯：先子文件夹、后直属连接。
  assert.deepEqual(tree[0].children.map(node => node.value), ['folder:dev/ci', 'a'])
  assert.equal(tree[0].children[0].label, 'ci · 1 个连接')
  assert.equal(tree[0].children[0].promptLabel, 'ci')
  // 孤立文件夹（父不存在）与无文件夹的连接一起降级到「未分组」。
  assert.deepEqual(tree[1].children.map(node => node.value), ['c', 'd'])
  assert.equal(tree[1].label, '未分组 · 2 个连接')
  assert.equal(tree[1].promptLabel, '未分组')
})

test('should show connection status and only expand live connections', async () => {
  const reads = []
  const tree = await assembleWorksetTree(
    [
      connection({ id: 'live', name: '在线库', databases: ['order_db'] }),
      connection({ id: 'idle', name: '离线库', live: false, generation: undefined, databases: ['order_db'] }),
    ],
    [],
    async item => {
      reads.push(item.id)
      return { children: [{ value: 'order_db', label: 'order_db', children: [] }], truncated: false }
    },
  )

  const byValue = new Map(tree[0].children.map(node => [node.value, node]))
  assert.deepEqual(reads, ['live'], '未连接连接不取下一级')
  assert.equal(byValue.get('live').label, '在线库 · SIT · 已连接 · 1 个数据库')
  assert.equal(byValue.get('live').promptLabel, '在线库', '提示词路径不带状态与计数')
  assert.deepEqual(byValue.get('live').children.map(node => node.value), ['order_db'])
  assert.equal(byValue.get('idle').label, '离线库 · SIT · 未连接')
  assert.equal(byValue.get('idle').promptLabel, '离线库')
  assert.deepEqual(byValue.get('idle').children, [])
})

test('should mark truncation instead of silently dropping children', async () => {
  // 节点预算 100：没有文件夹时「未分组」占 1，连接占 1，其余 98 全给子项，故意返回超量子项。
  const many = Array.from({ length: 200 }, (_, index) => ({ value: `db-${index}`, label: `db-${index}`, children: [] }))
  const tree = await assembleWorksetTree([connection({ id: 'live', name: '在线库' })], [], () => Promise.resolve({ children: many, truncated: false }))

  const node = tree[0].children[0]
  assert.equal(node.truncated, true)
  assert.equal(node.children.length, 98, '节点预算内先占位文件夹与连接，子项只分到剩余额度')
  assert.match(node.label, /前 98 个数据库/)
})