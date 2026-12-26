import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dismissClickInside, isRendered } from '../../src/client/workspace/parts/overlay/pointer-scope.ts'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const css = read('../../src/client/style.css')
const dialogFrame = read('../../src/client/workspace/parts/overlay/dialog-frame.tsx')
const dialogTs = read('../../src/client/workspace/parts/overlay/dialog.ts')
const overlayEvents = read('../../src/client/workspace/parts/overlay/overlay-events.ts')
const floating = read('../../src/client/workspace/parts/overlay/floating-surface.tsx')

/** 极简 Element 替身：只实现 contains / getClientRects / checkVisibility。 */
function fakeElement({ rects = 1, visible, children = [] } = {}) {
  const node = {
    children,
    contains(target) { return target === node || children.some(child => child.contains(target)) },
    getClientRects() { return Array.from({ length: rects }, () => ({})) },
  }
  if (visible !== undefined) node.checkVisibility = () => visible
  return node
}

test('H3 关闭浮层只拦插件内的那次点击，宿主区域一律放行', () => {
  const child = fakeElement()
  const owner = fakeElement({ children: [child] })
  const host = fakeElement()
  assert.equal(dismissClickInside(owner, owner), true, '插件根自身也算插件内')
  assert.equal(dismissClickInside(owner, child), true, '插件子元素要拦')
  assert.equal(dismissClickInside(owner, host), false, '宿主元素不能拦——那次点击必须落到宿主上')
  assert.equal(dismissClickInside(null, host), false, '没有归属时不拦')
  assert.equal(dismissClickInside(owner, null), false)
  assert.match(overlayEvents, /if\(swallowClick&&inside\)swallowDismissClick\(\)/,
    'swallow 必须由「点击是否在插件内」决定，不能无条件拦截')
})

test('H4 可见性判据覆盖 visibility:hidden（只看 getClientRects 会误判）', () => {
  assert.equal(isRendered(null), false)
  assert.equal(isRendered(fakeElement({ rects: 1 })), true, '有矩形且无 checkVisibility 时按可见处理')
  assert.equal(isRendered(fakeElement({ rects: 0 })), false, 'display:none')
  assert.equal(isRendered(fakeElement({ rects: 1, visible: false })), false,
    '宿主用 visibility:hidden 隐藏面板时仍有矩形，必须判为不可见')
  assert.equal(isRendered(fakeElement({ rects: 0, visible: true })), true, '以 checkVisibility 为准')
  assert.match(dialogTs, /stack\.filter\(item=>isRendered\(item\)\)/, '模态栈的栈顶判定必须用可见性判据')
})

test('H4 焦点落到宿主时插件不再抢回', () => {
  assert.match(dialogTs, /if\(owner&&!owner\.contains\(target\)\)return/, 'focusin 目标在工作台之外时放行')
  assert.match(dialogTs, /if\(!holdsFocus\(\)&&!\(owner&&owner\.contains\(document\.activeElement\)\)\)return/,
    '焦点在宿主里时不接管 Esc/Tab')
  assert.match(dialogTs, /db-workbench:not\(\.db-dialog-layer\)/, '作用域要越过 portal 出去的弹框层')
})

test('H1/H2 遮罩只覆盖工作台，面板不可见时不渲染弹框', () => {
  assert.match(dialogFrame, /className="db-modal-backdrop" style=\{scope\?\?undefined\}/, '遮罩矩形由工作台矩形驱动')
  assert.match(dialogFrame, /useDialog\(ref,dismiss,shown,undefined,owner\)/, '面板不可见时键盘栈要让位，并把真实 owner 显式传给 useDialog')
  assert.match(dialogFrame, /shown&&host\?createPortal\(overlay,host\):null/, '面板不可见时不渲染弹框（portal 不会跟着面板隐藏）')
  assert.match(dialogFrame, /if\(!isRendered\(node\)\)\{setShown\(false\);return\}/, '面板隐藏要立刻收起')
  assert.match(css, /\.db-modal-backdrop\{position:fixed;inset:0;background:var\(--db-backdrop\);pointer-events:auto\}/,
    '遮罩自己才吃指针')
  const overlay = css.match(/\.db-overlay\{[^}]*\}/)?.[0] ?? ''
  assert.match(overlay, /pointer-events:none/, '容器不吃指针')
  assert.doesNotMatch(overlay, /background:var\(--db-backdrop\)/, '遮罩底色不能再铺满整页')
  assert.match(css, /\.db-dialog\{[^}]*pointer-events:auto/, '弹框本体恢复可点')
  assert.match(css, /\.db-workbench\.db-dialog-layer\{[^}]*overflow:visible/, '弹框允许超出面板，不被层裁掉')
})

test('H2 body 级浮层在锚点不可见时收起', () => {
  const matches = floating.match(/isRendered\(/g) ?? []
  assert.equal(matches.length, 2, '定位与 MutationObserver 两条路径都要判可见性')
})
