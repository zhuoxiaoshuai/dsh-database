import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { initialPickDirectory, pickSqliteFile, WINDOWS_PICKER_SCRIPT } from '../../../src/host/sqlite-picker.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
test('Windows picker script offers open and save dialogs with SQLite filters', () => {
  assert.match(WINDOWS_PICKER_SCRIPT, /System\.Windows\.Forms/)
  assert.match(WINDOWS_PICKER_SCRIPT, /OpenFileDialog/)
  assert.match(WINDOWS_PICKER_SCRIPT, /SaveFileDialog/)
  assert.match(WINDOWS_PICKER_SCRIPT, /\*\.db;\*\.sqlite;\*\.sqlite3/)
  // 选择参数走 stdin，脚本里不许出现命令行拼接的请求变量。
  assert.match(WINDOWS_PICKER_SCRIPT, /\[Console\]::In\.ReadToEnd\(\)/)
  assert.doesNotMatch(WINDOWS_PICKER_SCRIPT, /\$env:DSH_PICK_REQUEST/)
})

test('initial directory falls back to the first existing root', () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-init-')
  try {
    assert.equal(initialPickDirectory(undefined, [directory]), directory)
    assert.equal(initialPickDirectory(join(directory, 'nested', 'app.db'), [directory]), directory)
    assert.equal(initialPickDirectory(undefined, [join(directory, 'missing')]), '')
  } finally { cleanup() }
})

test('pick opens the dialog without any preconfigured roots', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-no-roots-')
  try {
    const target = join(directory, 'app.db')
    writeFileSync(target, '')
    const result = await pickSqliteFile({ mode: 'open', roots: [], platform: 'win32', run: async () => target })
    assert.deepEqual(result, { path: target })
  } finally { cleanup() }
})

test('pick treats empty stdout as cancel', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-cancel-')
  try {
    const result = await pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => '' })
    assert.deepEqual(result, { cancelled: true })
  } finally { cleanup() }
})

test('pick enforces extension and allow-list on the selected path', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-guard-')
  const outside = temporaryDirectory('sqlite-pick-outside-')
  try {
    const txt = join(directory, 'notes.txt')
    writeFileSync(txt, 'x')
    await assert.rejects(pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => txt }), /只支持 \.db/)
    const outsideFile = join(outside.directory, 'app.db')
    writeFileSync(outsideFile, 'x')
    await assert.rejects(pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => outsideFile }), /不在允许目录内/)
  } finally { cleanup(); outside.cleanup() }
})

test('pick creates an empty database file for new mode and refuses to overwrite data', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-new-')
  try {
    const created = join(directory, 'created.db')
    const result = await pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => created })
    assert.deepEqual(result, { path: created })
    assert.equal(existsSync(created), true)
    assert.equal(statSync(created).size, 0)

    // 0 字节文件是刚建的空库，允许继续选中。
    const again = await pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => created })
    assert.deepEqual(again, { path: created })

    const filled = join(directory, 'filled.db')
    writeFileSync(filled, 'data')
    await assert.rejects(pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => filled }), /文件已存在/)
  } finally { cleanup() }
})

test('picked path is returned as typed, not lower-cased by the allow-list check', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-case-')
  try {
    const target = resolve(directory, 'MyData.db')
    writeFileSync(target, '')
    const result = await pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => target })
    assert.deepEqual(result, { path: target })
  } finally { cleanup() }
})
