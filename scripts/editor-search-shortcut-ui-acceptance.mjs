import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { launchBrowser } from './lib/browser.mjs'

const initial = "SELECT alpha, beta FROM users WHERE note = 'beta gamma'"
const fixture = `
  import React, { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import { EditorView } from '@codemirror/view'
  import { SqlEditor } from './src/client/editor.tsx'
  const initial = ${JSON.stringify(initial)}
  function App() {
    const [text, setText] = useState(initial)
    return <div className="db-workbench" style={{ height: '100vh', padding: 16 }}>
      <SqlEditor value={text} onChange={setText} dialect="mysql" schema="app" onRun={() => {}} />
    </div>
  }
  window.editor = () => EditorView.findFromDOM(document.querySelector('.cm-editor'))
  createRoot(document.getElementById('app')).render(<App />)
`
const built = await build({
  stdin: { contents: fixture, resolveDir: resolve('.'), loader: 'tsx' },
  bundle: true, format: 'esm', platform: 'browser', write: false,
})
const css = await readFile('src/client/style.css', 'utf8')
let browser
try {
  browser = await launchBrowser()
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>')
  await page.addStyleTag({ content: css + '\nhtml,body,#app{height:100%;margin:0}' })
  await page.addScriptTag({ type: 'module', content: built.outputFiles[0].text })

  const editor = page.locator('[aria-label="SQL 编辑器"]').first()
  const panel = page.locator('.cm-search')
  const searchInput = page.locator('.cm-search input[name="search"]')
  const replaceInput = page.locator('.cm-search input[name="replace"]')
  await editor.waitFor()
  await editor.click()

  const selectWord = async word => {
    const range = await page.evaluate(target => {
      const view = window.editor()
      const start = view.state.doc.toString().indexOf(target)
      if (start < 0) throw new Error('missing word: ' + target)
      view.dispatch({ selection: { anchor: start, head: start + target.length } })
      return { start, end: start + target.length }
    }, word)
    await page.waitForFunction(({ start, end }) => {
      const main = window.editor().state.selection.main
      return main.from === start && main.to === end
    }, range)
  }

  // Ctrl+F：选中的正文文本直接带入编辑器查找框，并聚焦/全选查找输入框。
  await selectWord('beta')
  await page.keyboard.press('Control+f')
  await panel.waitFor({ timeout: 3000 })
  assert.equal(await searchInput.inputValue(), 'beta')
  await page.waitForFunction(() => document.activeElement === document.querySelector('.cm-search input[name="search"]'))
  await page.waitForFunction(() => document.querySelector('.db-cm-search-count')?.textContent?.trim() === '1 / 2')
  // 焦点已在查找框时 Ctrl+R：保持关键词，展开替换区并聚焦替换输入框。
  await page.keyboard.press('Control+r')
  await replaceInput.waitFor({ timeout: 3000 })
  assert.equal(await searchInput.inputValue(), 'beta')
  assert.equal(await page.locator('.db-cm-replace-toggle').getAttribute('aria-pressed'), 'true')
  await page.waitForFunction(() => document.activeElement === document.querySelector('.cm-search input[name="replace"]'))
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached', timeout: 3000 })
  await page.waitForFunction(() => Boolean(document.activeElement?.closest?.('.cm-content')))

  // Ctrl+R：展开替换区、定位替换输入框，同时把选中文本带入查找框。
  await editor.click()
  await selectWord('gamma')
  await page.keyboard.press('Control+r')
  await panel.waitFor({ timeout: 3000 })
  await replaceInput.waitFor({ timeout: 3000 })
  assert.equal(await searchInput.inputValue(), 'gamma')
  assert.equal(await page.locator('.db-cm-replace-toggle').getAttribute('aria-pressed'), 'true')
  await page.waitForFunction(() => document.activeElement === document.querySelector('.cm-search input[name="replace"]'))
  await page.waitForFunction(() => document.querySelector('.db-cm-search-count')?.textContent?.trim() === '1 / 1')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached', timeout: 3000 })
  await page.waitForFunction(() => Boolean(document.activeElement?.closest?.('.cm-content')))
  assert.deepEqual(errors, [])
  console.log('PASS editor-search-shortcut-ui-acceptance')
} finally {
  await browser?.close()
}