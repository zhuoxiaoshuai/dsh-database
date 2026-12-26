import test from 'node:test'
import assert from 'node:assert/strict'
import { indexRowsFromCatalog } from '../../../src/client/catalog-indexes.ts'
import { CONNECTION_FOLDER_DEPTH_LIMIT, CONNECTION_FOLDER_LIMIT, CONNECTION_FOLDER_NAME_LIMIT, connectionFolderDepth, folderAncestorIds, readConnectionFolders, validateConnectionFolders } from '../../../src/shared/connection-folders.ts'
import { arrangementForDrop, arrangementForDropMany, buildConnectionOutline, createConnectionFolder, folderChoices, nextFolderName, removeConnectionFolder, renameConnectionFolder, DRAG_THRESHOLD, EDGE_SCROLL, RowDragHold, dropTargetAt, edgeScrollDirection, insertionPlacement, outlineDraftIndex, arrangementForFolderDrop, folderDropAllowed } from '../../../src/client/workspace/shell/connection-tree-model.ts'
import { estimatedRowsTitle, formatEstimatedRows } from '../../../src/client/workspace/tree/estimated-rows.ts'
import { selectionTargets, partitionBulkTargets } from '../../../src/client/grid-bulk-fill.ts'

// ---- catalog-indexes.test.mjs ----
{
test('索引摘要保留列数组供树判断单列并兼容字符串列清单', () => {
  const rows = indexRowsFromCatalog({
    indexes: {
      values: [
        { name: 'PRIMARY', type: 'BTREE', unique: true, columns: ['id'] },
        { name: 'idx_orders_user', type: 'BTREE', unique: false, columns: ['user_id', 'created_at'] },
      ],
    },
  })
  assert.deepEqual(rows, [
    { name: 'PRIMARY', type: 'BTREE', unique: 'YES', columns: 'id', columnNames: ['id'] },
    { name: 'idx_orders_user', type: 'BTREE', unique: 'NO', columns: 'user_id, created_at', columnNames: ['user_id', 'created_at'] },
  ])
})

test('索引摘要对缺失或空目录返回空数组', () => {
  assert.deepEqual(indexRowsFromCatalog(undefined), [])
  assert.deepEqual(indexRowsFromCatalog({}), [])
})
}

// ---- connection-folders.test.mjs ----
{
const chain = (length) => Array.from({ length }, (_, index) => ({
  id: `f${index + 1}`,
  name: `层级 ${index + 1}`,
  ...(index > 0 ? { parentId: `f${index}` } : {}),
}))

test('should 返回空数组 when 磁盘数据不是数组', () => {
  assert.deepEqual(readConnectionFolders(undefined), [])
  assert.deepEqual(readConnectionFolders(null), [])
  assert.deepEqual(readConnectionFolders({ id: 'f1' }), [])
  assert.deepEqual(readConnectionFolders('f1'), [])
})

test('should 丢弃非法项 when 读取磁盘文件夹数据', () => {
  const folders = readConnectionFolders([
    'not-a-folder',
    null,
    { id: '', name: '空标识' },
    { id: 'f1', name: '  正常  ' },
    { id: 'f1', name: '重复标识' },
    { id: 'f2', name: '   ' },
    { id: 'f3', name: '长'.repeat(CONNECTION_FOLDER_NAME_LIMIT + 5) },
  ])
  assert.deepEqual(folders.map(folder => folder.id), ['f1', 'f3'])
  assert.equal(folders[0].name, '正常')
  assert.equal(folders[1].name.length, CONNECTION_FOLDER_NAME_LIMIT)
})

test('should 提升为根级 when 文件夹上级不存在或指向自身', () => {
  const folders = readConnectionFolders([
    { id: 'f1', name: '悬挂', parentId: 'missing' },
    { id: 'f2', name: '自引用', parentId: 'f2' },
    { id: 'f3', name: '子级', parentId: 'f1' },
  ])
  assert.equal(Object.hasOwn(folders[0], 'parentId'), false)
  assert.equal(Object.hasOwn(folders[1], 'parentId'), false)
  assert.equal(folders[2].parentId, 'f1')
})

test('should 打断循环引用 when 磁盘数据存在互指父级', () => {
  const folders = readConnectionFolders([
    { id: 'f1', name: 'A', parentId: 'f2' },
    { id: 'f2', name: 'B', parentId: 'f1' },
  ])
  assert.equal(folders.length, 2)
  assert.ok(folders.some(folder => !folder.parentId))
  for (const folder of folders) assert.ok(connectionFolderDepth(folders, folder.id) <= CONNECTION_FOLDER_DEPTH_LIMIT)
})

test('should 截断到上限 when 磁盘文件夹数量超过限制', () => {
  const folders = readConnectionFolders(Array.from({ length: CONNECTION_FOLDER_LIMIT + 10 }, (_, index) => ({ id: `f${index}`, name: `文件夹 ${index}` })))
  assert.equal(folders.length, CONNECTION_FOLDER_LIMIT)
})

test('should 提升超深节点为根级 when 磁盘层级超过限制', () => {
  const folders = readConnectionFolders(chain(CONNECTION_FOLDER_DEPTH_LIMIT + 2))
  assert.equal(folders.length, CONNECTION_FOLDER_DEPTH_LIMIT + 2)
  for (const folder of folders) assert.ok(connectionFolderDepth(folders, folder.id) <= CONNECTION_FOLDER_DEPTH_LIMIT)
  assert.equal(Object.hasOwn(folders[CONNECTION_FOLDER_DEPTH_LIMIT], 'parentId'), false)
})

test('should 返回规整结果 when 文件夹数据合法', () => {
  const folders = validateConnectionFolders([
    { id: ' f1 ', name: ' 生产库 ' },
    { id: 'f2', name: '只读', parentId: 'f1' },
  ])
  assert.deepEqual(folders, [{ id: 'f1', name: '生产库' }, { id: 'f2', name: '只读', parentId: 'f1' }])
})

test('should 拒绝 when 文件夹数据不合法', () => {
  const cases = [
    [undefined, '格式不正确'],
    [{}, '格式不正确'],
    [Array.from({ length: CONNECTION_FOLDER_LIMIT + 1 }, (_, index) => ({ id: `f${index}`, name: `n${index}` })), '数量不能超过'],
    [[null], '项格式不正确'],
    [[{ id: '  ', name: '空' }], 'id 不能为空'],
    [[{ id: 'x'.repeat(161), name: '超长' }], 'id 过长'],
    [[{ id: 'f1', name: 'A' }, { id: 'f1', name: 'B' }], 'id 重复'],
    [[{ id: 'f1', name: '   ' }], '名称不能为空'],
    [[{ id: 'f1', name: '长'.repeat(CONNECTION_FOLDER_NAME_LIMIT + 1) }], '名称不能超过'],
    [[{ id: 'f1', name: 'A', parentId: 12 }], '上级格式不正确'],
    [[{ id: 'f1', name: 'A', parentId: '   ' }], '上级不能为空'],
    [[{ id: 'f1', name: 'A', parentId: 'f1' }], '不能以自身为上级'],
    [[{ id: 'f1', name: 'A', parentId: 'f2' }], '上级不存在'],
    [[{ id: 'f1', name: 'A', parentId: 'f2' }, { id: 'f2', name: 'B', parentId: 'f1' }], '循环引用'],
    [chain(CONNECTION_FOLDER_DEPTH_LIMIT + 1), '层级不能超过'],
  ]
  for (const [value, message] of cases) {
    assert.throws(() => validateConnectionFolders(value), error => error instanceof Error && error.message.includes(message), `未按预期拒绝：${message}`)
  }
})

test('should 返回由外到内的祖先链 when 查询文件夹路径', () => {
  const folders = validateConnectionFolders([
    { id: 'f1', name: '一级' },
    { id: 'f2', name: '二级', parentId: 'f1' },
    { id: 'f3', name: '三级', parentId: 'f2' },
  ])
  assert.deepEqual(folderAncestorIds(folders, 'f3'), ['f1', 'f2'])
  assert.deepEqual(folderAncestorIds(folders, 'f1'), [])
  assert.deepEqual(folderAncestorIds(folders, 'missing'), [])
  assert.equal(connectionFolderDepth(folders, 'f3'), 3)
  assert.equal(connectionFolderDepth(folders, 'f1'), 1)
  assert.equal(connectionFolderDepth(folders), 0)
})
}

// ---- connection-outline.test.mjs ----
{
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
}

// ---- connection-tree-drag.test.mjs ----
{
const conn = (id, name, folderId) => ({ id, name, dialect: 'mysql', environment: 'sit', database: 'app', live: false, ...(folderId ? { folderId } : {}) })
const row = (kind, id, depth, top, height = 28) => ({ kind, id, depth, top, height })
const folder = (id, name, parentId) => ({ id, name, ...(parentId ? { parentId } : {}) })

test('should 位移达到 4px 立即拿起 when 按下后拖动', () => {
  const hold = new RowDragHold()
  assert.equal(hold.begin({ button: 0, clientX: 100, clientY: 100 }), true)
  assert.equal(hold.moved(100, 100 + DRAG_THRESHOLD - 1), 'pending')
  assert.equal(hold.moved(100, 100 + DRAG_THRESHOLD), 'dragging')
  assert.equal(hold.moved(100, 100 + DRAG_THRESHOLD + 200), 'dragging')
})

test('should 拒绝非主键按下 when 右键或中键', () => {
  assert.equal(new RowDragHold().begin({ button: 2, clientX: 0, clientY: 0 }), false)
  assert.equal(new RowDragHold().begin({ button: 1, clientX: 0, clientY: 0 }), false)
})

test('should 回到 idle when 结束拖拽后再次移动', () => {
  const hold = new RowDragHold()
  hold.begin({ button: 0, clientX: 0, clientY: 0 })
  assert.equal(hold.moved(0, 10), 'dragging')
  hold.end()
  assert.equal(hold.moved(0, 20), 'idle')
})

test('should 向上滚动 when 指针进入顶部感应区', () => {
  assert.equal(edgeScrollDirection(100, 500, 100), -1)
  assert.equal(edgeScrollDirection(100, 500, 100 + EDGE_SCROLL - 1), -1)
  assert.equal(edgeScrollDirection(100, 500, 100 - 40), -1)
})

test('should 向下滚动 when 指针进入底部感应区', () => {
  assert.equal(edgeScrollDirection(100, 500, 500 - EDGE_SCROLL + 1), 1)
  assert.equal(edgeScrollDirection(100, 500, 500), 1)
  assert.equal(edgeScrollDirection(100, 500, 620), 1)
})

test('should 不滚动 when 指针位于容器中部', () => {
  assert.equal(edgeScrollDirection(100, 500, 100 + EDGE_SCROLL), 0)
  assert.equal(edgeScrollDirection(100, 500, 300), 0)
  assert.equal(edgeScrollDirection(100, 500, 500 - EDGE_SCROLL), 0)
})

const rows = [
  row('folder', 'f1', 0, 0),
  row('connection', 'c2', 1, 28),
  row('connection', 'c3', 1, 56),
  row('folder', 'f3', 0, 84),
  row('connection', 'c1', 0, 112),
]

test('should 按上下半区判定 before/after when 命中连接行', () => {
  assert.deepEqual(dropTargetAt(rows, 'c2', 118), { kind: 'connection', id: 'c1', position: 'before', depth: 0 })
  assert.deepEqual(dropTargetAt(rows, 'c2', 134), { kind: 'connection', id: 'c1', position: 'after', depth: 0 })
})

test('should 文件夹行整行判为移入并下钻一层 when 命中文件夹', () => {
  assert.deepEqual(dropTargetAt(rows, 'c1', 10), { kind: 'folder', id: 'f1', depth: 1 })
  assert.deepEqual(dropTargetAt(rows, 'c1', 90), { kind: 'folder', id: 'f3', depth: 1 })
})

test('should 跳过被拖行 when 指针落在自身位置', () => {
  // 源行已被 CSS 隐藏时不会出现在 rows 里；这里验证即使残留也不会命中自己。
  assert.deepEqual(dropTargetAt([row('connection', 'c1', 0, 0)], 'c1', 10), { kind: 'root', depth: 0 })
})

test('should 返回根级末尾 when 低于最后一行', () => {
  assert.deepEqual(dropTargetAt(rows, 'c1', 200), { kind: 'root', depth: 0 })
  assert.equal(dropTargetAt(rows, 'c1', -4), undefined)
})

test('should 插入线贴行边界 when 连接前/后', () => {
  assert.deepEqual(insertionPlacement(rows, { kind: 'connection', id: 'c3', position: 'before', depth: 1 }), { top: 56, depth: 1 })
  assert.deepEqual(insertionPlacement(rows, { kind: 'connection', id: 'c3', position: 'after', depth: 1 }), { top: 84, depth: 1 })
})

test('should 插线落在最后一个可见后代之后 when 移入文件夹', () => {
  assert.deepEqual(insertionPlacement(rows, { kind: 'folder', id: 'f1', depth: 1 }), { top: 84, depth: 1 })
  assert.deepEqual(insertionPlacement(rows, { kind: 'folder', id: 'f3', depth: 1 }), { top: 112, depth: 1 })
})

test('should 插线贴文件夹行底部 when 文件夹折叠无可见后代', () => {
  assert.deepEqual(insertionPlacement([row('folder', 'f1', 0, 0)], { kind: 'folder', id: 'f1', depth: 1 }), { top: 28, depth: 1 })
})

test('should 插线落在整棵树末尾 when 根级末尾', () => {
  assert.deepEqual(insertionPlacement(rows, { kind: 'root', depth: 0 }), { top: 140, depth: 0 })
})

test('should 草稿插在第一个连接之前 when 同级已有文件夹', () => {
  const outline = buildConnectionOutline([conn('c1', '订单')], [{ id: 'f1', name: '生产库' }, { id: 'f3', name: '测试库' }])
  assert.equal(outlineDraftIndex(outline), 2)
  assert.equal(outlineDraftIndex([]), 0)
  assert.equal(outlineDraftIndex([{ kind: 'connection', connection: conn('c1', '订单') }]), 0)
})

test('should 草稿位置与保存后落盘位置一致 when 根级新建', () => {
  const before = [{ id: 'f1', name: '生产库' }, { id: 'f3', name: '测试库' }]
  const connections = [conn('c1', '订单')]
  const outlineBefore = buildConnectionOutline(connections, before)
  const index = outlineDraftIndex(outlineBefore)
  const created = createConnectionFolder(before, undefined, '归档')
  const outlineAfter = buildConnectionOutline(connections, created.folders)
  const ids = outlineAfter.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id)
  assert.equal(ids[index], created.folder.id)
})

test('should 草稿位置与保存后落盘位置一致 when 文件夹内新建', () => {
  const folders = [{ id: 'f1', name: '生产库' }, { id: 'f2', name: '子文件夹', parentId: 'f1' }]
  const connections = [conn('c2', '报表', 'f1'), conn('c3', '日志', 'f1')]
  const outline = buildConnectionOutline(connections, folders)
  const parent = outline[0]
  const index = outlineDraftIndex(parent.children)
  const created = createConnectionFolder(folders, 'f1', '归档')
  const after = buildConnectionOutline(connections, created.folders)
  const ids = after[0].children.map(node => node.kind === 'folder' ? node.folder.id : node.connection.id)
  assert.equal(ids[index], created.folder.id)
})

const folderRows = [
  row('folder', 'f1', 0, 0),
  row('folder', 'f2', 1, 28),
  row('connection', 'c2', 1, 56),
  row('folder', 'f3', 0, 84),
  row('connection', 'c1', 0, 112),
]

test('should 按上中下三区判定 when 拖动文件夹命中另一文件夹', () => {
  assert.deepEqual(dropTargetAt(folderRows, { kind: 'folder', id: 'f3' }, 2), { kind: 'folder', id: 'f1', position: 'before', depth: 0 })
  assert.deepEqual(dropTargetAt(folderRows, { kind: 'folder', id: 'f3' }, 14), { kind: 'folder', id: 'f1', position: 'into', depth: 1 })
  assert.deepEqual(dropTargetAt(folderRows, { kind: 'folder', id: 'f3' }, 26), { kind: 'folder', id: 'f1', position: 'after', depth: 0 })
})

test('should 整行移入 when 连接拖到文件夹', () => {
  assert.deepEqual(dropTargetAt(folderRows, { kind: 'connection', id: 'c2' }, 10), { kind: 'folder', id: 'f1', depth: 1 })
})

test('should 跳过自身整棵子树 when 拖动文件夹经过其后代', () => {
  const nestedRows = [
    row('folder', 'f1', 0, 0),
    row('folder', 'f2', 1, 28),
    row('connection', 'c2', 1, 56),
    row('folder', 'f3', 0, 84),
  ]
  const target = dropTargetAt(nestedRows, { kind: 'folder', id: 'f1' }, 60)
  assert.deepEqual(target, { kind: 'folder', id: 'f3', position: 'before', depth: 0 })
})

test('should 移入文件夹并排在同级末尾 when 文件夹拖进文件夹', () => {
  const connections = [conn('c1', '订单')]
  const folders = [folder('f1', '生产库'), folder('f3', '测试库')]
  const next = arrangementForFolderDrop(connections, folders, 'f3', { kind: 'folder', id: 'f1', position: 'into', depth: 1 })
  assert.deepEqual(next.folders.map(item => item.id), ['f1', 'f3'])
  assert.equal(next.folders[1].parentId, 'f1')
  assert.equal(next.connections, connections)
})

test('should 去掉 parentId when 文件夹拖出到根级', () => {
  const folders = [folder('f1', '生产库'), folder('f2', '子文件夹', 'f1'), folder('f3', '测试库')]
  const next = arrangementForFolderDrop([], folders, 'f2', { kind: 'root', depth: 0 })
  assert.deepEqual(next.folders.map(item => item.id), ['f1', 'f3', 'f2'])
  assert.equal('parentId' in next.folders[2], false)
})

test('should 调整同级顺序 when 文件夹拖到文件夹上沿或下沿', () => {
  const folders = [folder('f1', '生产库'), folder('f3', '测试库')]
  assert.deepEqual(
    arrangementForFolderDrop([], folders, 'f3', { kind: 'folder', id: 'f1', position: 'before', depth: 0 }).folders.map(item => item.id),
    ['f3', 'f1'],
  )
  assert.deepEqual(
    arrangementForFolderDrop([], folders, 'f1', { kind: 'folder', id: 'f3', position: 'after', depth: 0 }).folders.map(item => item.id),
    ['f3', 'f1'],
  )
})

test('should 搬到另一父级并保留子树 when 文件夹拖到其它层级的文件夹旁', () => {
  const folders = [folder('f1', '生产库'), folder('f2', '子文件夹', 'f1'), folder('f3', '测试库')]
  const next = arrangementForFolderDrop([], folders, 'f2', { kind: 'folder', id: 'f3', position: 'before', depth: 0 })
  assert.deepEqual(next.folders.map(item => item.id), ['f1', 'f2', 'f3'])
  assert.equal('parentId' in next.folders[1], false)
})

test('should 拒绝成环 when 文件夹拖进自身或后代', () => {
  const folders = [folder('f1', '生产库'), folder('f2', '子文件夹', 'f1')]
  assert.equal(folderDropAllowed(folders, 'f1', { kind: 'folder', id: 'f1', position: 'into', depth: 1 }), false)
  assert.equal(folderDropAllowed(folders, 'f1', { kind: 'folder', id: 'f2', position: 'into', depth: 2 }), false)
  assert.equal(arrangementForFolderDrop([], folders, 'f1', { kind: 'folder', id: 'f2', position: 'into', depth: 2 }), undefined)
})

test('should 拒绝超过 5 层 when 嵌套后子树超限', () => {
  const chain = [folder('f1', 'L1'), folder('f2', 'L2', 'f1'), folder('f3', 'L3', 'f2'), folder('f4', 'L4', 'f3'), folder('f5', 'L5', 'f4')]
  const leaf = [folder('g1', '归档')]
  assert.equal(folderDropAllowed([...chain, ...leaf], 'g1', { kind: 'folder', id: 'f5', position: 'into', depth: 6 }), false)
  assert.equal(folderDropAllowed([...chain, ...leaf], 'g1', { kind: 'folder', id: 'f4', position: 'into', depth: 5 }), true)
  const subtree = [folder('g1', '归档'), folder('g2', '归档子级', 'g1')]
  assert.equal(folderDropAllowed([...chain, ...subtree], 'g1', { kind: 'folder', id: 'f4', position: 'into', depth: 5 }), false)
  assert.equal(folderDropAllowed([...chain, ...subtree], 'g1', { kind: 'folder', id: 'f3', position: 'into', depth: 4 }), true)
})

test('should 拒绝文件夹拖到连接行 when 目标既非文件夹也非根级', () => {
  const folders = [folder('f1', '生产库'), folder('f3', '测试库')]
  assert.equal(folderDropAllowed(folders, 'f3', { kind: 'connection', id: 'c1', position: 'before', depth: 0 }), false)
  assert.equal(arrangementForFolderDrop([], folders, 'f3', { kind: 'connection', id: 'c1', position: 'before', depth: 0 }), undefined)
})
}

// ---- estimated-rows.test.mjs ----
{
test('表估算行数按 k/m 紧凑展示并去掉多余小数', () => {
  const cases = [
    [0, '0'], [820, '820'], [999, '999'], [999.4, '999'], [1000, '1k'], [1200, '1.2k'],
    [1234, '1.2k'], [3400, '3.4k'], [12345, '12.3k'], [999_499, '999.5k'],
    [1_000_000, '1m'], [1_200_000, '1.2m'],
  ]
  for (const [input, expected] of cases) assert.equal(formatEstimatedRows(input), expected, `输入 ${input}`)
})

test('表估算行数对未知与非法输入返回空，不冒充 0', () => {
  for (const input of [null, undefined, '', NaN, Infinity, -1, 'abc']) {
    assert.equal(formatEstimatedRows(input), null, `输入 ${String(input)}`)
  }
})

test('表估算行数标题保留完整数值与估算声明', () => {
  const title = estimatedRowsTitle(1234)
  assert.match(title, /1,234/)
  assert.match(title, /非精确/)
  assert.match(title, /COUNT\(\*\)/)
  assert.doesNotMatch(estimatedRowsTitle(undefined), /NaN|undefined/)
})
}

// ---- grid-bulk-fill.test.mjs ----
{
test('selectionTargets 按可见行序枚举框选：草稿行在前、数据行在后', () => {
  const targets = selectionTargets({
    selection: { kind: 'range', r1: -1, c1: 0, r2: 0, c2: 1 },
    selected: undefined,
    draftCount: 1,
    dataCount: 2,
    columnCount: 3,
    order: [0, 1, 2],
  })
  assert.deepEqual(targets, [
    { row: -1, col: 0 }, { row: -1, col: 1 },
    { row: 0, col: 0 }, { row: 0, col: 1 },
  ])
})

test('selectionTargets 没有显式选区时退回当前焦点格', () => {
  const targets = selectionTargets({
    selection: undefined,
    selected: { row: 1, col: 2 },
    draftCount: 0,
    dataCount: 2,
    columnCount: 3,
    order: [0, 1, 2],
  })
  assert.deepEqual(targets, [{ row: 1, col: 2 }])
})

test('selectionTargets 按置顶显示列序遍历，覆盖所有已载入行', () => {
  const targets = selectionTargets({
    selection: { kind: 'columns', columns: [0, 2] },
    selected: undefined,
    draftCount: 0,
    dataCount: 2,
    columnCount: 3,
    order: [2, 0, 1],
  })
  assert.deepEqual(targets, [
    { row: 0, col: 2 }, { row: 0, col: 0 },
    { row: 1, col: 2 }, { row: 1, col: 0 },
  ])
})

test('selectionTargets 空白选区/零列/越界行返回空数组', () => {
  const base = { selected: undefined, draftCount: 0, dataCount: 1, columnCount: 2, order: [0, 1] }
  assert.deepEqual(selectionTargets({ ...base, selection: { kind: 'columns', columns: [] } }), [])
  assert.deepEqual(selectionTargets({ ...base, selection: undefined }), [])
  assert.deepEqual(selectionTargets({ ...base, columnCount: 0, selection: { kind: 'columns', columns: [0] } }), [])
  assert.deepEqual(selectionTargets({ ...base, selection: { kind: 'range', r1: -2, c1: 0, r2: -2, c2: 1 } }), [])
})

test('partitionBulkTargets 拆出可写格并统计跳过数，保留原始附加字段', () => {
  const targets = [
    { row: 0, col: 0, value: 'a' },
    { row: 0, col: 1, value: 'b' },
    { row: 1, col: 0, value: 'c' },
  ]
  const result = partitionBulkTargets(targets, target => target.col === 0)
  assert.deepEqual(result.writable, [{ row: 0, col: 0, value: 'a' }, { row: 1, col: 0, value: 'c' }])
  assert.equal(result.skipped, 1)
})
}
