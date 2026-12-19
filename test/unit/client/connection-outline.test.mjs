import test from 'node:test'
import assert from 'node:assert/strict'
import {
  arrangementForDrop,
  arrangementForDropMany,
  buildConnectionOutline,
  createConnectionFolder,
  folderChoices,
  nextFolderName,
  removeConnectionFolder,
  renameConnectionFolder,
} from '../../../src/client/workspace/shell/connection-tree-model.ts'

const conn = (id, name, folderId) => ({ id, name, dialect: 'mysql', environment: 'sit', database: 'app', live: false, ...(folderId ? { folderId } : {}) })

const folders = [
  { id: 'f1', name: '生产库' },
  { id: 'f2', name: '子文件夹', parentId: 'f1' },
  { id: 'f3', name: '测试库' },
]

const connections = [
  conn('c1', '订单查询'),
  conn('c2', '报表', 'f1'),
  conn('c3', '日志', 'f1'),
  conn('c4', '备份', 'f2'),
  conn('c5', '临时', 'f3'),
]

const flatten = (nodes, depth = 0) => nodes.flatMap(node => node.kind === 'folder'
  ? [{ id: node.folder.id, depth, count: node.count }, ...flatten(node.children, depth + 1)]
  : [{ id: node.connection.id, depth, count: 0 }])

test('should 同层文件夹在前并按数组顺序 when 组装连接树', () => {
  const outline = buildConnectionOutline(connections, folders)
  assert.deepEqual(outline.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f1', 'f3', 'c1'])
  const first = outline[0]
  assert.equal(first.count, 3)
  assert.deepEqual(first.children.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f2', 'c2', 'c3'])
  assert.deepEqual(flatten(outline).filter(node => node.id === 'c4'), [{ id: 'c4', depth: 2, count: 0 }])
})

test('should 只保留命中连接的祖先链 when 搜索连接名', () => {
  const outline = buildConnectionOutline(connections, folders, { search: '报表' })
  assert.deepEqual(outline.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f1'])
  assert.deepEqual(outline[0].children.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['c2'])
  assert.equal(outline[0].count, 3)
})

test('should 保留整棵子树 when 搜索命中文件夹名', () => {
  const outline = buildConnectionOutline(connections, folders, { search: '生产' })
  assert.deepEqual(outline.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f1'])
  assert.deepEqual(flatten(outline).map(node => node.id), ['f1', 'f2', 'c4', 'c2', 'c3'])
})

test('should 补齐祖先文件夹 when 命中层级较深的文件夹名', () => {
  const outline = buildConnectionOutline(connections, folders, { search: '子文件' })
  assert.deepEqual(outline.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f1'])
  assert.deepEqual(flatten(outline).map(node => node.id), ['f1', 'f2', 'c4'])
})

test('should 保留指定连接 when 搜索时传入 keepId', () => {
  const outline = buildConnectionOutline(connections, folders, { search: '报表', keepId: 'c1' })
  assert.deepEqual(outline.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id), ['f1', 'c1'])
})

test('should 仅列出连接 when 没有任何文件夹', () => {
  const outline = buildConnectionOutline([conn('c1', 'A'), conn('c2', 'B')], [])
  assert.deepEqual(outline.map(node => node.kind === 'connection' && node.connection.id), ['c1', 'c2'])
})

test('should 插入到锚点前后并继承所属文件夹 when 拖到连接上', () => {
  const before = arrangementForDrop(connections, folders, 'c1', { kind: 'connection', id: 'c3', position: 'before' })
  assert.deepEqual(before.connections.map(row => [row.id, row.folderId || '']), [['c2', 'f1'], ['c1', 'f1'], ['c3', 'f1'], ['c4', 'f2'], ['c5', 'f3']])
  const after = arrangementForDrop(connections, folders, 'c1', { kind: 'connection', id: 'c3', position: 'after' })
  assert.deepEqual(after.connections.map(row => row.id), ['c2', 'c3', 'c1', 'c4', 'c5'])
})

test('should 追加到文件夹末尾并设置归属 when 拖到文件夹上', () => {
  const next = arrangementForDrop(connections, folders, 'c1', { kind: 'folder', id: 'f2' })
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c2', 'f1'], ['c3', 'f1'], ['c4', 'f2'], ['c1', 'f2'], ['c5', 'f3']])
  const empty = arrangementForDrop(connections, [...folders, { id: 'f4', name: '空文件夹' }], 'c1', { kind: 'folder', id: 'f4' })
  assert.equal(empty.connections.at(-1).folderId, 'f4')
})

test('should 清除归属并排到根级连接之后 when 拖到根级放置区', () => {
  const next = arrangementForDrop(connections, folders, 'c2', { kind: 'root' })
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c1', ''], ['c2', ''], ['c3', 'f1'], ['c4', 'f2'], ['c5', 'f3']])
})

test('should 整组按原顺序插入锚点之后 when 多选拖到连接上', () => {
  const next = arrangementForDropMany(connections, folders, ['c1', 'c5'], { kind: 'connection', id: 'c3', position: 'after' })
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c2', 'f1'], ['c3', 'f1'], ['c1', 'f1'], ['c5', 'f1'], ['c4', 'f2']])
})

test('should 整组归入并追加到文件夹末尾 when 多选拖到文件夹', () => {
  const next = arrangementForDropMany(connections, folders, ['c1', 'c5'], { kind: 'folder', id: 'f2' })
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c2', 'f1'], ['c3', 'f1'], ['c4', 'f2'], ['c1', 'f2'], ['c5', 'f2']])
})

test('should 整组清除归属并排到根级连接之后 when 多选拖到根级', () => {
  const next = arrangementForDropMany(connections, folders, ['c2', 'c4'], { kind: 'root' })
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c1', ''], ['c2', ''], ['c4', ''], ['c3', 'f1'], ['c5', 'f3']])
})

test('should 返回 undefined when 多选拖放无变化或目标被选中', () => {
  assert.equal(arrangementForDropMany(connections, folders, ['c2', 'c3'], { kind: 'connection', id: 'c2', position: 'before' }), undefined)
  assert.equal(arrangementForDropMany(connections, folders, ['c2', 'c3'], { kind: 'connection', id: 'c3', position: 'after' }), undefined)
  assert.equal(arrangementForDropMany(connections, folders, [], { kind: 'root' }), undefined)
  assert.equal(arrangementForDropMany(connections, folders, ['unknown'], { kind: 'root' }), undefined)
  assert.equal(arrangementForDropMany(connections, folders, ['c1'], { kind: 'folder', id: 'unknown' }), undefined)
})


test('should 返回 undefined when 单条拖放不产生变化或目标无效', () => {
  assert.equal(arrangementForDrop(connections, folders, 'c2', { kind: 'connection', id: 'c2', position: 'before' }), undefined)
  assert.equal(arrangementForDrop(connections, folders, 'c2', { kind: 'connection', id: 'c3', position: 'before' }), undefined)
  assert.equal(arrangementForDrop(connections, folders, 'c2', { kind: 'connection', id: 'unknown', position: 'after' }), undefined)
  assert.equal(arrangementForDrop(connections, folders, 'c2', { kind: 'folder', id: 'unknown' }), undefined)
  assert.equal(arrangementForDrop(connections, folders, 'missing', { kind: 'root' }), undefined)
})

test('should 返回同层未占用的名称 when 生成默认文件夹名', () => {
  assert.equal(nextFolderName([], undefined), '新建文件夹')
  assert.equal(nextFolderName([{ id: 'f1', name: '新建文件夹' }]), '新建文件夹 2')
  assert.equal(nextFolderName([{ id: 'f1', name: '新建文件夹' }, { id: 'f2', name: '新建文件夹 2' }]), '新建文件夹 3')
  assert.equal(nextFolderName([{ id: 'f1', name: '新建文件夹', parentId: 'p' }]), '新建文件夹')
})

test('should 追加子文件夹 when 创建文件夹', () => {
  const created = createConnectionFolder(folders, 'f1', '  归档  ')
  assert.equal(created.folders.length, folders.length + 1)
  assert.equal(created.folder.name, '归档')
  assert.equal(created.folder.parentId, 'f1')
  assert.equal(created.folders.at(-1), created.folder)
})

test('should 拒绝创建 when 名称非法或超过上限', () => {
  assert.throws(() => createConnectionFolder(folders, undefined, '   '), /名称不能为空/)
  assert.throws(() => createConnectionFolder(folders, undefined, '长'.repeat(41)), /名称不能超过/)
  const deep = Array.from({ length: 5 }, (_, index) => ({ id: `d${index}`, name: `深 ${index}`, ...(index ? { parentId: `d${index - 1}` } : {}) }))
  assert.throws(() => createConnectionFolder(deep, 'd4', '再深一层'), /层级不能超过/)
  const many = Array.from({ length: 50 }, (_, index) => ({ id: `m${index}`, name: `多 ${index}` }))
  assert.throws(() => createConnectionFolder(many, undefined, '再来一个'), /数量不能超过/)
})

test('should 重命名目标文件夹 when 名称合法', () => {
  assert.deepEqual(renameConnectionFolder(folders, 'f1', ' 线上库 ').find(folder => folder.id === 'f1'), { id: 'f1', name: '线上库' })
  assert.throws(() => renameConnectionFolder(folders, 'missing', 'x'), /文件夹不存在/)
  assert.throws(() => renameConnectionFolder(folders, 'f1', ' '), /名称不能为空/)
})

test('should 上移子文件夹与连接 when 删除文件夹', () => {
  const next = removeConnectionFolder(connections, folders, 'f1')
  assert.deepEqual(next.folders.map(folder => [folder.id, folder.parentId || '']), [['f2', ''], ['f3', '']])
  assert.deepEqual(next.connections.map(row => [row.id, row.folderId || '']), [['c1', ''], ['c2', ''], ['c3', ''], ['c4', 'f2'], ['c5', 'f3']])
  const nested = removeConnectionFolder(connections, folders, 'f2')
  assert.deepEqual(nested.folders.map(folder => folder.id), ['f1', 'f3'])
  assert.equal(nested.connections.find(row => row.id === 'c4').folderId, 'f1')
})

test('should 原样返回 when 删除不存在的文件夹', () => {
  const next = removeConnectionFolder(connections, folders, 'missing')
  assert.equal(next.connections, connections)
  assert.equal(next.folders, folders)
})

test('should 按前序展开候选 when 列出移动目标', () => {
  assert.deepEqual(folderChoices(folders), [
    { name: '根目录', depth: 0 },
    { id: 'f1', name: '生产库', depth: 1 },
    { id: 'f2', name: '子文件夹', depth: 2 },
    { id: 'f3', name: '测试库', depth: 1 },
  ])
})
