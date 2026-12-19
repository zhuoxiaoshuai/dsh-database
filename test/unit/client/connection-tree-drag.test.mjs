import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DRAG_THRESHOLD,
  EDGE_SCROLL,
  RowDragHold,
  buildConnectionOutline,
  createConnectionFolder,
  dropTargetAt,
  edgeScrollDirection,
  insertionPlacement,
  outlineDraftIndex,
  arrangementForFolderDrop,
  folderDropAllowed,
} from '../../../src/client/workspace/shell/connection-tree-model.ts'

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
