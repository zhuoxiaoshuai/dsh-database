import {EditorState, Prec, type Extension} from '@codemirror/state'
import {EditorView, ViewPlugin, keymap} from '@codemirror/view'
import {closeSearchPanel, getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen, setSearchQuery, SearchQuery} from '@codemirror/search'
import {compensateSuppressedDelete} from '../../../text-input-delete.ts'
import {normalizeSearchSelection} from './search-selection.ts'

/** 查找面板文案：CodeMirror 默认英文，这里换成与界面一致的简体中文。 */
const searchPhrases = {
  'Find': '查找', 'Replace': '替换', 'next': '下一个', 'previous': '上一个', 'all': '全部',
  'match case': '区分大小写', 'regexp': '正则', 'by word': '全词', 'close': '关闭',
  'replace': '替换', 'replace all': '全部替换', 'current match': '当前命中', 'on line': '第 $ 行',
  'replaced $ matches': '已替换 $ 处', 'replaced match on line $': '已替换第 $ 行',
} satisfies Record<string, string>

/** 替换区默认收起，只有选中「替换」开关后才展开；开关状态挂在面板 DOM 上，关面板即复位。 */
function setReplaceMode(editor: EditorView, on: boolean) {
  const panel = editor.dom.querySelector<HTMLElement>('.cm-search')
  if (!panel) return
  panel.classList.toggle('db-replace-on', on)
  panel.querySelector<HTMLButtonElement>(':scope > button.db-cm-replace-toggle')?.setAttribute('aria-pressed', String(on))
  panel.querySelector<HTMLInputElement>(on ? 'input[name="replace"]' : 'input[name="search"]')?.focus()
}

/** 编辑器正文当前选中的文本；焦点在查找面板内时返回空串，避免覆盖正在编辑的关键词。 */
function selectedEditorText(editor: EditorView): string {
  const active = editor.dom.ownerDocument.activeElement
  const panel = editor.dom.querySelector('.cm-search')
  if (panel && active instanceof Node && panel.contains(active)) return ''
  const main = editor.state.selection.main
  if (main.to <= main.from) return ''
  return normalizeSearchSelection(editor.state.sliceDoc(main.from, main.to))
}

/** 把选中文本写入查找框，保留用户已切换的大小写 / 正则 / 全词选项与替换词。 */
function applySelectionQuery(editor: EditorView, text: string) {
  const current = getSearchQuery(editor.state)
  editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({
    search: current.literal ? text : text.replace(/\n/g, '\\n'),
    caseSensitive: current.caseSensitive,
    literal: current.literal,
    regexp: current.regexp,
    wholeWord: current.wholeWord,
    replace: current.replace,
  })) })
}

function focusFindInput(editor: EditorView): boolean {
  const input = editor.dom.querySelector<HTMLInputElement>('.cm-search input[name="search"]')
  if (!input) return false
  input.focus()
  input.select()
  return true
}

/** 打开查找面板并选中页面/正文选区：Ctrl+F（Mod-f）、右键与工具栏查找都走这里。
 *  replace=true（右键「替换…」/ Ctrl+R / Ctrl+Alt+R / 工具栏按钮）时展开替换区并把焦点落到替换输入框。
 *  面板 DOM 要到下一帧才挂上，找不到就再等一帧——否则按钮路径会停在单行，看起来「替换区是空的」。 */
export function openEditorSearch(editor: EditorView, replace = false) {
  const selected = selectedEditorText(editor)
  if (!searchPanelOpen(editor.state)) openSearchPanel(editor)
  if (selected) applySelectionQuery(editor, selected)
  if (!replace) {
    if (!focusFindInput(editor)) requestAnimationFrame(() => { focusFindInput(editor) })
    return
  }
  let tries = 0
  const apply = () => {
    if (editor.dom.querySelector('.cm-search')) { setReplaceMode(editor, true); return }
    if (tries++ < 10) requestAnimationFrame(apply)
  }
  requestAnimationFrame(apply)
}

/** 关闭钮 / Esc：清空关键词与替换词、关掉面板、焦点交回编辑器正文，保证下次打开状态干净。 */
function closeEditorSearch(editor: EditorView): boolean {
  const query = getSearchQuery(editor.state)
  if (query.search || query.replace) {
    editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '', replace: '' })) })
  }
  closeSearchPanel(editor)
  editor.focus()
  return true
}

const SEARCH_LABEL_TITLES = [searchPhrases['match case'], searchPhrases.regexp, searchPhrases['by word']]

/**
 * CodeMirror 原生查找面板不提供命中计数。
 * 面板挂载后补上只读的计数元素，并把「清空关键词」按钮移到最前面（用户 2026-11-15 裁决），
 * 同时去掉条尾的键位提示文字。
 * allowReplace=false（只读正文）时不生成「替换」开关，面板里也就没有替换落点。
 */
function syncSearchPanel(editor: EditorView, allowReplace: boolean) {
  const panel = editor.dom.querySelector<HTMLElement>('.cm-search')
  if (!panel) return
  let count = panel.querySelector<HTMLElement>(':scope > .db-cm-search-count')
  if (!count) {
    count = document.createElement('span')
    count.className = 'db-cm-search-count'
    count.setAttribute('aria-live', 'polite')
    panel.append(count)
  }
  const closeButton = panel.querySelector<HTMLElement>(':scope > button[name=close]')
  if (closeButton && panel.firstElementChild !== closeButton) panel.insertBefore(closeButton, panel.firstElementChild)
  // 旧版在这里插入 .db-cm-search-foot 键位提示，用户已明确要求去掉，元素不再生成。
  // 「替换」开关：默认收起替换区，点击后才展开（用户 2026-11-15 裁决），
  // 不再按编辑区宽度隐藏替换控件——窄档下用户同样需要替换入口。
  if (allowReplace) {
    let replaceToggle = panel.querySelector<HTMLButtonElement>(':scope > button.db-cm-replace-toggle')
    if (!replaceToggle) {
      replaceToggle = document.createElement('button')
      replaceToggle.type = 'button'
      replaceToggle.className = 'db-cm-replace-toggle'
      replaceToggle.textContent = '替换'
      replaceToggle.title = '替换'
      replaceToggle.setAttribute('aria-pressed', 'false')
      const replaceInput = panel.querySelector<HTMLElement>(':scope > input[name=replace]')
      panel.insertBefore(replaceToggle, replaceInput ?? panel.querySelector(':scope > button[name=close]'))
    }
    if (panel.dataset.dbReplaceBound !== '1') {
      panel.dataset.dbReplaceBound = '1'
      panel.addEventListener('click', event => {
        if (!(event.target as Element | null)?.closest('button.db-cm-replace-toggle')) return
        event.preventDefault()
        setReplaceMode(editor, !panel.classList.contains('db-replace-on'))
      }, true)
    }
  }
  // 原生 × 现在就是「关闭」：清空关键词/替换词并收起面板，不再拦截成只清空不关。
  if (panel.dataset.dbCloseBound !== '1') {
    panel.dataset.dbCloseBound = '1'
    const close = panel.querySelector(':scope > button[name=close]')
    close?.setAttribute('title', '关闭查找')
    close?.setAttribute('aria-label', '关闭查找')
    panel.addEventListener('click', event => {
      if (!(event.target as Element | null)?.closest('button[name=close]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeEditorSearch(editor)
    }, true)
  }
  // 退格/删除的防御式兜底（未找到上游拦截证据，仅 defaultPrevented 为真时代删）：
  // 查找/替换两个原生输入框共用 text-input-delete.ts 那一份实现，不另写一套。
  if (panel.dataset.dbDeleteCompensated !== '1') {
    panel.dataset.dbDeleteCompensated = '1'
    panel.addEventListener('keydown', event => {
      const input = event.target
      if (!(input instanceof HTMLInputElement)) return
      const fixed = compensateSuppressedDelete(
        event,
        input.value,
        input.selectionStart ?? input.value.length,
        input.selectionEnd ?? input.value.length,
      )
      if (!fixed) return
      event.preventDefault()
      input.value = fixed.next
      input.setSelectionRange(fixed.caret, fixed.caret)
      // CM 搜索框在 keyup/change 时提交查询，这里补发事件让命中计数立即跟上。
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  // 窄档用 CSS 把标签文案换成缩写，补 title 保留完整语义。
  panel.querySelectorAll('label').forEach((label, index) => {
    const title = SEARCH_LABEL_TITLES[index]
    if (title) label.setAttribute('title', title)
  })
  const query = getSearchQuery(editor.state)
  let total = 0
  let current = 0
  if (query.valid && query.search) {
    const cursor = query.getCursor(editor.state)
    const anchor = editor.state.selection.main.from
    let matched = false
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      total += 1
      if (!matched && next.value.from >= anchor) { current = total; matched = true }
    }
    if (!matched && total) current = total
  }
  count.textContent = `${current} / ${total}`
}

/** 面板 DOM 由 CodeMirror 生成，等一帧再补，避免在渲染周期内改动节点。 */
function searchPanelExtras(allowReplace: boolean) {
  return ViewPlugin.fromClass(class {
    private frame = 0
    constructor(private readonly editor: EditorView) { this.schedule() }
    update() { this.schedule() }
    private schedule() {
      if (this.frame) return
      this.frame = requestAnimationFrame(() => { this.frame = 0; syncSearchPanel(this.editor, allowReplace) })
    }
    destroy() { if (this.frame) cancelAnimationFrame(this.frame) }
  })
}

/**
 * 查找/替换这一套编辑器能力：面板（贴底部）、中文文案、命中计数、Ctrl+F 聚焦、Esc 关闭。
 * 查找键位与 searchKeymap 同属普通优先级，调用方应把它排在自带 keymap 之前，
 * 否则 defaultKeymap 里同键位的绑定会先命中。
 * replace=false 用于只读正文：只保留查找，不注册替换入口与 Ctrl+R / Ctrl+Alt+R。
 */
export function editorSearchExtensions({replace = true}: {replace?: boolean} = {}): Extension[] {
  return [
    // top:false → 面板挂在 .cm-editor 底部，与代码区零相交；版式全部交给 m05-03.css。
    search({top: false}),
    searchPanelExtras(replace),
    EditorState.phrases.of(searchPhrases),
    // 条默认收起：Ctrl+F 打开面板并把正文选中文本带入查找框，已打开时聚焦输入框；
    // Ctrl+R 打开面板并展开替换区；Esc 关闭面板（与 × 同一路径），不再只清空不关。
    Prec.highest(keymap.of([
      {key: 'Mod-f', scope: 'editor search-panel', run: editor => { openEditorSearch(editor); return true }},
      ...(replace ? [{key: 'Mod-r', scope: 'editor search-panel', run: (editor: EditorView) => { openEditorSearch(editor, true); return true }}] : []),
      {key: 'Escape', scope: 'search-panel', run: editor => closeEditorSearch(editor)},
    ])),
    keymap.of([
      {key: 'Mod-Alt-f', run: editor => { openEditorSearch(editor); return true }},
      ...(replace ? [{key: 'Mod-Alt-r', run: (editor: EditorView) => { openEditorSearch(editor, true); return true }}] : []),
      // search() 只注册面板与高亮，不带键位；官方 searchKeymap 才提供 Mod-f 打开、
      // Mod-g / F3 上下一个、Esc 关闭（作用域同时覆盖编辑器与查找面板输入框）。
      ...searchKeymap,
    ]),
  ]
}
