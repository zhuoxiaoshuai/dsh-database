import test from 'node:test'
import assert from 'node:assert/strict'
import { buildKeyTree } from '../src/client/redis/key-tree.ts'
import { defaultExpandedFolders, folderKeys, keyFolderPaths } from '../src/client/redis/key-tree.ts'

test('accumulated Redis keys are deduped before colon grouping and folders count loaded keys', () => {
  const names = ['solo', 'solo', 'a:b', 'a:b', 'a:c:d']
  const tree = buildKeyTree(names)
  assert.deepEqual(tree.leaves, ['solo'])
  assert.equal(tree.folders[0].label, 'a')
  assert.equal(tree.folders[0].count, 2)
  assert.deepEqual(tree.folders[0].children.map(child => child.label), ['b', 'c'])
  assert.equal(tree.folders[0].children[0].count, 1)
  assert.equal(tree.folders[0].children[0].key, 'a:b')
  assert.equal(tree.folders[0].children[1].count, 1)
  assert.equal(tree.folders[0].children[1].children[0].count, 1)
  assert.equal(tree.folders[0].children[1].children[0].key, 'a:c:d')
})

test('defaultExpandedFolders expands to the key layer within budget and only top level beyond it', () => {
  const tree = buildKeyTree(['a:b', 'a:c:d', 'solo'])
  // 预算内：a 与 a:c 都展开，直接露出 a:b 与 a:c:d。
  assert.deepEqual([...defaultExpandedFolders(tree.folders)].sort(), ['a', 'a:c'])
  // 超预算（整树 4 行 > 3）：只展开顶层 a。
  assert.deepEqual([...defaultExpandedFolders(tree.folders, 3)], ['a'])
  // 展开结果不含末端 Key 目录（a:b 直接渲染为 Key 行）。
  assert.equal(defaultExpandedFolders(tree.folders).has('a:b'), false)
})

test('keyFolderPaths returns the folder chain of a key and empty for top-level keys', () => {
  const tree = buildKeyTree(['a:b', 'a:c:d', 'solo'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'a:c:d'), ['a', 'a:c'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'a:b'), ['a'])
  assert.deepEqual(keyFolderPaths(tree.folders, 'solo'), [])
  assert.deepEqual(keyFolderPaths(tree.folders, 'missing'), [])
})

test('folderKeys collects the folder key and all descendant keys for batch selection', () => {
  const tree = buildKeyTree(['a:b', 'a:c', 'a:c:d', 'a:c:e', 'solo'])
  const folderA = tree.folders.find(folder => folder.label === 'a')
  assert.deepEqual(folderKeys(folderA).sort(), ['a:b', 'a:c', 'a:c:d', 'a:c:e'])
  const folderC = folderA.children.find(folder => folder.label === 'c')
  assert.deepEqual(folderKeys(folderC).sort(), ['a:c', 'a:c:d', 'a:c:e'])
  assert.deepEqual(folderKeys({ label: 'empty', path: 'empty', children: [], count: 0 }), [])
})
