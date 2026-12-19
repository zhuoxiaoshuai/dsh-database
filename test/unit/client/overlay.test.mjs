import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldDismissBackdrop } from '../../../src/client/workspace/parts/overlay/dialog.ts'
import { defaultThemeCss } from '../../../src/client/workspace/parts/theme/theme-tokens.ts'

test('backdrop click closes only when the press started on the dimmed area', () => {
  const overlay = { id: 'overlay' }
  const input = { id: 'input' }
  assert.equal(shouldDismissBackdrop(true, overlay, overlay), true)
  assert.equal(shouldDismissBackdrop(false, overlay, overlay), false)
  assert.equal(shouldDismissBackdrop(true, input, overlay), false)
  assert.equal(shouldDismissBackdrop(false, input, overlay), false)
})

test('isolated previews retain shared light and legacy host-dark defaults', () => {
  const defaults = defaultThemeCss()
  assert.match(defaults, /body\[data-ds-dark-theme\] \.db-workbench/)
  assert.match(defaults, /body\[data-ds-dark-theme\] \.db-search-select-menu/)
  assert.match(defaults, /body\[data-ds-dark-theme\] \.cm-tooltip\.cm-tooltip-autocomplete/)
})
