import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONNECTION_FOLDER_DEPTH_LIMIT,
  CONNECTION_FOLDER_LIMIT,
  CONNECTION_FOLDER_NAME_LIMIT,
  connectionFolderDepth,
  folderAncestorIds,
  readConnectionFolders,
  validateConnectionFolders,
} from '../../../src/shared/connection-folders.ts'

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
