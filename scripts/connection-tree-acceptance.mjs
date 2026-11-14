import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'

import { resolve } from 'node:path'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'

const outdir = resolve('artifacts/ui/connection-tree')
await mkdir(outdir, { recursive: true })

await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'connection-tree-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { ConnectionTreeList } from './src/client/workspace/shell/connection-tree-list.tsx'
      import { ConnectionTreeBranch } from './src/client/workspace/shell/connection-tree-branch.tsx'
      import './src/client/style.css'

      const conn = (id, name, folderId) => ({
        id, name, dialect: 'mysql', environment: 'sit', database: 'app', live: false,
        ...(folderId ? { folderId } : {}),
      })
      const initialFolders = [
        { id: 'f1', name: '生产库' },
        { id: 'f2', name: '子文件夹', parentId: 'f1' },
        { id: 'f3', name: '测试库' },
      ]
      const initialConnections = [
        conn('c0', '概览'),
        conn('c1', '订单查询'),
        conn('c2', '报表', 'f1'),
        conn('c3', '日志', 'f1'),
        conn('c4', '备份', 'f2'),
        conn('c5', '临时', 'f3'),
      ]
      function Fixture() {
        const [connections, setConnections] = useState(initialConnections)
        const [folders, setFolders] = useState(initialFolders)
        return <div className="db-workbench" style={{ height: '100%' }}>
          <div style={{ width: 320, height: '100%', overflow: 'auto', borderRight: '1px solid #ddd' }}>
            <ConnectionTreeList
              connections={connections}
              folders={folders}
              activeId="c1"
              search=""
              onAddConnection={() => undefined}
              onArrange={(nextConnections, nextFolders) => {
                setConnections(nextConnections)
                setFolders(nextFolders)
                return true
              }}
              renderConnection={(item, drag, depth) => <ConnectionTreeBranch
                key={item.id}
                item={item}
                depth={depth}
                drag={drag}
                selected={item.id === 'c1'}
                connecting={false}
                treeBusy={false}
                search=""
                catalogRoot=""
                expanded={false}
                onPick={() => undefined}
                onConnect={() => undefined}
                onEdit={() => undefined}
                onToggleExpanded={() => undefined}
                onRefresh={() => undefined}
                onFilter={() => undefined}
                onActivateRoot={() => undefined}
                onOpenOverflow={() => undefined}
                onCloseOverflow={() => undefined}
              />}
            />
          </div>
          <output id="state" hidden>{JSON.stringify({
            folders: folders.map(folder => ({ id: folder.id, name: folder.name, parentId: folder.parentId || '' })),
            connections: connections.map(connection => ({ id: connection.id, folderId: connection.folderId || '' })),
          })}</output>
        </div>
      }
      createRoot(document.getElementById('app')).render(<Fixture />)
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
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
const errors = []
const checks = []
page.on('pageerror', error => errors.push(error.message))

const wait = async (label, fn) => { await fn(); checks.push(label) }
const rowOf = id => page.locator(`[data-connection-id="${id}"] > .db-tree-conn > .db-tree-row`)
const rowBox = async id => {
  const box = await rowOf(id).boundingBox()
  assert.ok(box, `row ${id} should be visible`)
  return box
}
// 只认文件夹自身行的标签，避免祖先文件夹因子树里含同名 label 而被误匹配。
const folderRow = label => page.locator('[data-tree-kind="folder"]').filter({
  has: page.locator(':scope > .db-tree-folder > .db-tree-row > .db-tree-label', { hasText: new RegExp(`^${label}$`) }),
})
const folderBox = async label => {
  const box = await folderRow(label).locator(':scope > .db-tree-folder > .db-tree-row').boundingBox()
  assert.ok(box, `folder ${label} should be visible`)
  return box
}
const state = async () => JSON.parse(await page.locator('#state').textContent())
const press = async (box, offset = 6) => {
  await page.mouse.move(box.x + 40, box.y + offset)
  await page.mouse.down()
}
const lift = async (box, offset = 6, distance = 8) => {
  await page.mouse.move(box.x + 40, box.y + offset + 3)
  assert.equal(await page.locator('[data-drag-card]').count(), 0, '3px 位移不得拿起')
  await page.mouse.move(box.x + 40, box.y + offset + distance)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await page.locator('[data-drag-card]').count(), 1, '4px 后必须立即拿起（禁止长按等待）')
}
const reset = async () => {
  await page.reload()
  await page.locator('.db-conn-tree').waitFor()
}

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.locator('.db-conn-tree').waitFor()

  // 1. 根级就地新建：草稿位置 = 落盘位置，保存前后不跳
  await wait('根级草稿出现在第一个连接之前', async () => {
    await page.getByLabel('新建文件夹').click()
    const draft = page.locator('[data-inline-edit]')
    await draft.waitFor()
    assert.equal(await draft.getByRole('button').count(), 0, '草稿行不应有保存按钮')
    const draftBox = await draft.boundingBox()
    const first = await rowBox('c0')
    assert.ok(Math.abs((draftBox.y + draftBox.height) - first.y) <= 1, `草稿应紧贴第一个连接上方（草稿底 ${draftBox.y + draftBox.height} vs 连接顶 ${first.y}）`)
    await page.getByLabel('文件夹名称').fill('归档')
    await page.getByLabel('文件夹名称').press('Enter')
    const created = folderRow('归档').locator(':scope > .db-tree-folder > .db-tree-row')
    await created.waitFor()
    const createdBox = await created.boundingBox()
    assert.ok(Math.abs(createdBox.y - draftBox.y) <= 1, `保存后文件夹应原位落盘（草稿 ${draftBox.y} -> 文件夹 ${createdBox.y}）`)
    assert.ok(Math.abs(createdBox.x - (await folderBox('测试库')).x) <= 1, '新文件夹应与同级文件夹左对齐')
  })

  // 2. 文件夹内就地新建：缩进 + Esc 取消
  await wait('子文件夹草稿缩进与取消', async () => {
    await folderRow('生产库').hover()
    await page.getByLabel('生产库 文件夹操作').click()
    await page.getByRole('menuitem', { name: '新建子文件夹' }).click()
    const draft = page.locator('[data-inline-edit]')
    await draft.waitFor()
    const draftBox = await draft.boundingBox()
    const parent = await folderBox('生产库')
    assert.ok(Math.abs((draftBox.x - parent.x) - 14) <= 1, `子级草稿缩进应为 14px（实际 ${draftBox.x - parent.x}）`)
    const first = await rowBox('c2')
    assert.ok(Math.abs((draftBox.y + draftBox.height) - first.y) <= 1, '子级草稿应紧贴第一个连接上方')
    await page.getByLabel('文件夹名称').press('Escape')
    await draft.waitFor({ state: 'detached' })
    const current = await state()
    assert.equal(current.folders.filter(folder => folder.parentId === 'f1').length, 1, 'Esc 后不得留下草稿或文件夹')
  })

  // 3. 失焦提交
  await wait('失焦提交草稿', async () => {
    await page.getByLabel('新建文件夹').click()
    await page.getByLabel('文件夹名称').fill('临时归档')
    await page.keyboard.press('Tab')
    await folderRow('临时归档').locator(':scope > .db-tree-folder > .db-tree-row').waitFor()
  })

  // 4. 4px 拿起、源行隐藏、扁插线、按拿起后布局命中、落位
  await reset()
  await wait('4px 拿起并按拿起后布局落位', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    assert.equal(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none', '被拖行必须从布局中隐藏')
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none', '拖拽期间必须禁用文本选中')
    const line = page.locator('[data-tree-drop-line]')
    await line.waitFor()
    const lineBox = await line.boundingBox()
    assert.equal(Math.round(lineBox.height), 10, '插线外框固定 10px')
    assert.equal(Math.round((await line.locator('.db-tree-insert-line').boundingBox()).height), 2, '插线内层 2px')
    assert.equal(await line.evaluate(node => getComputedStyle(node).position), 'absolute', '插线必须是覆盖层，不参与布局')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'connection')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'c1')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-position'), 'after')
    const root = await page.locator('.db-conn-tree').boundingBox()
    assert.ok(Math.abs((lineBox.x - root.x) - 4) <= 1, `根级插线缩进应为 4px（实际 ${lineBox.x - root.x}）`)
    await page.mouse.up()
    await page.waitForFunction(() => JSON.parse(document.getElementById('state').textContent).connections.map(row => row.id).join(',') === 'c1,c0,c2,c3,c4,c5')
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'auto', '结束后必须恢复文本选中')
  })

  // 5. Esc 取消
  await reset()
  await wait('Esc 取消拖拽后复原', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    await page.keyboard.press('Escape')
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    assert.equal(await page.locator('[data-drag-card]').count(), 0, 'Esc 后必须立即取消拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none', 'Esc 后源行必须复原')
    const current = await state()
    assert.deepEqual(current.connections.map(row => row.id), ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'])
  })

  // 6. pointercancel 取消
  await wait('pointercancel 取消拖拽后复原', async () => {
    const source = await rowBox('c0')
    await press(source)
    await lift(source)
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
    await page.locator('[data-drag-card]').waitFor({ state: 'detached' })
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up()
  })

  // 7. 右键不启拖
  await wait('右键不启拖只弹菜单', async () => {
    const source = await rowBox('c0')
    await page.mouse.move(source.x + 40, source.y + 8)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(source.x + 60, source.y + 30)
    assert.equal(await page.locator('[data-drag-card]').count(), 0, '右键不得进入拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up({ button: 'right' })
    await page.keyboard.press('Escape')
  })

  // 8. 行内操作按钮不启拖
  await wait('行内操作按钮不启拖', async () => {
    await page.locator('[data-connection-id="c0"]').hover()
    const menu = page.getByLabel('更多 概览 操作')
    await menu.hover()
    const box = await menu.boundingBox()
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 30, box.y + 30)
    assert.equal(await page.locator('[data-drag-card]').count(), 0, '操作按钮不得进入拖拽')
    assert.notEqual(await page.locator('[data-connection-id="c0"]').evaluate(node => getComputedStyle(node).display), 'none')
    await page.mouse.up()
    await page.keyboard.press('Escape')
  })

  // 9. 拖入文件夹：自动展开、插线落在最后一个后代之后、落位到文件夹末尾
  await reset()
  await wait('拖入文件夹按真实落位插线', async () => {
    await page.getByLabel('折叠 生产库').click()
    const source = await rowBox('c1')
    await press(source)
    await lift(source)
    const folder = await folderBox('生产库')
    await page.mouse.move(folder.x + 40, folder.y + folder.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('.db-tree-folder-row.is-drop-into').count(), 1, '目标文件夹必须高亮')
    await rowOf('c3').waitFor()
    await page.waitForFunction(() => {
      const line = document.querySelector('[data-tree-drop-line]')
      const row = document.querySelector('[data-connection-id="c3"] > .db-tree-conn > .db-tree-row')
      if (!line || !row) return false
      const lineBox = line.getBoundingClientRect(), rowBox = row.getBoundingClientRect()
      return Math.abs((lineBox.top + lineBox.height / 2) - rowBox.bottom) <= 1
    })
    const line = await page.locator('[data-tree-drop-line]').boundingBox()
    const root = await page.locator('.db-conn-tree').boundingBox()
    assert.ok(Math.abs((line.x - root.x) - 18) <= 1, `子级插线缩进应为 18px（实际 ${line.x - root.x}）`)
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.connections.map(row => `${row.id}:${row.folderId}`).join(',') === 'c0:,c2:f1,c3:f1,c1:f1,c4:f2,c5:f3'
    })
  })

  // 10. 拖到根级末尾
  await wait('拖到根级末尾', async () => {
    const source = await rowBox('c5')
    await press(source)
    await lift(source)
    const drop = page.locator('[data-tree-root-drop]')
    await drop.waitFor()
    const box = await drop.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'root')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.connections.map(row => `${row.id}:${row.folderId}`).join(',') === 'c0:,c5:,c2:f1,c3:f1,c1:f1,c4:f2'
    })
  })

  // 11. 文件夹拖进文件夹：整棵子树跟随，parentId 落盘
  await reset()
  await wait('文件夹拖进文件夹', async () => {
    const source = await folderBox('测试库')
    await press(source)
    await lift(source)
    assert.equal(
      await page.locator('[data-tree-kind="folder"][data-tree-id="f3"]').evaluate(node => getComputedStyle(node).display),
      'none',
      '被拖文件夹必须连同子树从布局中隐藏',
    )
    const target = await folderBox('生产库')
    await page.mouse.move(target.x + 40, target.y + target.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('[data-tree-kind="folder"][data-tree-id="f1"].is-drop-into').count(), 1, '文件夹中段应判为移入')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f1:,f2:f1,f3:f1'
    })
  })

  // 12. 文件夹拖出到根级
  await reset()
  await wait('文件夹拖出到根级', async () => {
    const source = await folderBox('子文件夹')
    await press(source)
    await lift(source)
    const drop = page.locator('[data-tree-root-drop]')
    await drop.waitFor()
    const box = await drop.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'root')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f1:,f3:,f2:'
    })
  })

  // 13. 文件夹之间排序：上沿 = 排到目标之前
  await reset()
  await wait('文件夹之间排序', async () => {
    const source = await folderBox('测试库')
    await press(source)
    await lift(source)
    const target = await folderBox('生产库')
    await page.mouse.move(target.x + 40, target.y + 3)
    await page.locator('[data-tree-drop-line]').waitFor()
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-kind'), 'folder')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-id'), 'f1')
    assert.equal(await page.locator('.db-conn-tree').getAttribute('data-drop-position'), 'before')
    assert.equal(await page.locator('.db-tree-folder-row.is-drop-into').count(), 0, '排序区不得误判为移入')
    await page.mouse.up()
    await page.waitForFunction(() => {
      const current = JSON.parse(document.getElementById('state').textContent)
      return current.folders.map(folder => `${folder.id}:${folder.parentId}`).join(',') === 'f3:,f1:,f2:f1'
    })
  })

  assert.deepEqual(errors, [])
  const report = { status: 'PASS', checks, pageErrors: errors }
  await writeFile(resolve(outdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
