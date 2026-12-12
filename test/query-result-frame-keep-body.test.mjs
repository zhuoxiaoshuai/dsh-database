import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transform } from 'esbuild'

/**
 * 结果主体保活（keepBody）的结构回归。
 * 用小而可控的 hook 运行时直接渲染 QueryResultFrame，只断言 DOM 结构，不引入浏览器。
 */
function hookRuntime() {
  let cursor = 0
  const states = [], refs = [], memos = []
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useRef(initial) { const index = cursor++; return refs[index] ||= { current: initial } },
    useEffect() {},
    useMemo(run, deps) {
      const index = cursor++, old = memos[index]
      if (old && same(old.deps, deps)) return old.value
      const value = run()
      memos[index] = { deps, value }
      return value
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps) },
    useContext() { return undefined },
    createContext: () => ({ Provider: stub }),
    forwardRef: fn => fn,
    memo: fn => fn,
  }
  react.default = react
  return {
    react,
    render(fn, props) { cursor = 0; return fn(props) },
  }
}

const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') }
const stub = new Proxy(function Stub() {}, { get: (target, key) => key === '__esModule' ? true : target[key] || (target[key] = new Proxy(function Stub() {}, { get: () => stub })) })

async function loadModule(path, runtime, overrides = {}) {
  const code = await transform(readFileSync(new URL(path, import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' })
  const module = { exports: {} }
  const require = id => {
    if (id === 'react') return runtime.react
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id in overrides) return overrides[id]
    return stub
  }
  new Function('require', 'module', 'exports', code.code)(require, module, module.exports)
  return module.exports
}

const overrides = {
  '../../../dock-split-context.ts': { useDockSplit: () => ({}) },
  '../../../result-head-context.ts': { ResultCopyContext: { Provider: stub }, ResultRowDeleteContext: { Provider: stub }, moveResultTabFocus() {} },
  '../feedback/empty-state.tsx': { EmptyState: stub },
  'lucide-react': { ChevronRight: stub, Copy: stub, X: stub },
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (!node || typeof node !== 'object') return
  visit(node)
  walk(node.props?.children, visit)
}

function find(tree, predicate) {
  const hits = []
  walk(tree, node => { if (predicate(node)) hits.push(node) })
  return hits
}

const frame = async runtime => (await loadModule('../src/client/workspace/parts/layout/query-result-frame.tsx', runtime, overrides)).QueryResultFrame

test('should keep the result body mounted but hidden when the message pane is active', async () => {
  // Arrange
  const runtime = hookRuntime()
  const QueryResultFrame = await frame(runtime)
  const children = { type: 'span', props: { id: 'grid' } }
  // Act
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children })
  // Assert
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep, 'keepBody 必须渲染常驻容器')
  assert.equal(keep.props.hidden, true, '消息页签下结果主体只隐藏')
  assert.deepEqual(find(keep, node => !!node.props?.id).map(node => node.props.id), ['grid'], '结果主体不能被卸载')
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1, '消息内容仍要渲染')
})

test('should show the same result body when the result pane is active', async () => {
  const runtime = hookRuntime()
  const QueryResultFrame = await frame(runtime)
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'result', onPaneChange() {}, children: { type: 'span', props: { id: 'grid' } } })
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep)
  assert.notEqual(keep.props.hidden, true, '结果页签下常驻容器必须可见')
  assert.equal(find(keep, node => node.props?.id === 'grid').length, 1)
})

test('should keep unmounting the body for callers that do not opt in', async () => {
  // 默认行为不变：其他结果区（对象页/系统页）仍按页签二选一渲染，避免多挂一份重内容。
  const runtime = hookRuntime()
  const QueryResultFrame = await frame(runtime)
  const tree = runtime.render(QueryResultFrame, { pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children: { type: 'span', props: { id: 'grid' } } })
  assert.equal(find(tree, node => node.props?.className === 'db-query-result-keep').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'grid').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1)
})
