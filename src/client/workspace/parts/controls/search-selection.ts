/** 查找/替换界面的选中文本与快捷键公共逻辑。 */

export type SearchShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented'>
export type SearchShortcutCommand = 'find' | 'replace'

/** 标准查找/替换快捷键：Ctrl/Cmd+F 查找，Ctrl/Cmd+R 替换；不占用 Alt/Shift。 */
export function searchShortcutCommand(event: SearchShortcutEvent): SearchShortcutCommand | null {
  if (event.defaultPrevented || event.isComposing) return null
  if (event.altKey || event.shiftKey) return null
  if (!event.ctrlKey && !event.metaKey) return null
  const key = event.key.toLowerCase()
  if (key === 'f') return 'find'
  if (key === 'r') return 'replace'
  return null
}

/** 去掉选区首尾空白；全是空白视为没有选中文本。 */
export function normalizeSearchSelection(text: string): string {
  return text.trim()
}

/** 读取 input / textarea 内部选区；光标折叠或控件不支持选区时返回空串。 */
export function selectedTextFromInput(input: HTMLInputElement | HTMLTextAreaElement | null): string {
  if (!input) return ''
  const start = input.selectionStart
  const end = input.selectionEnd
  if (start === null || end === null || end <= start) return ''
  return normalizeSearchSelection(input.value.slice(start, end))
}

/**
 * 读取当前选中文本：优先当前聚焦的 input/textarea 内部选区，其次 window 选区。
 * scope 限定选区必须位于该节点内部；excludeSelector 用于跳过搜索框自身、字段详情或编辑器等归属其它查找界面的选区。
 */
export function selectedTextForSearch(scope?: Node | null, excludeSelector?: string): string {
  if (typeof document === 'undefined') return ''
  const active = document.activeElement
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    if ((!scope || scope.contains(active)) && !(excludeSelector && active.closest(excludeSelector))) {
      const text = selectedTextFromInput(active)
      if (text) return text
    }
  }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const element = container instanceof Element ? container : container.parentElement
  if (!element || (scope && !scope.contains(element))) return ''
  if (excludeSelector && element.closest(excludeSelector)) return ''
  return normalizeSearchSelection(selection.toString())
}