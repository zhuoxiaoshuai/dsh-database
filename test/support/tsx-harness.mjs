/**
 * 唯一允许的 TSX 加载器：esbuild 转译 + 受控 hook 运行时 + 模块映射。
 *
 * 只在必须进程内渲染客户端 TSX 时使用。真实浏览器行为归 scripts/ui-behavior.mjs。
 * 任何测试文件不得再内嵌自己的 esbuild/hook 运行时副本，统一调用本模块。
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { build, transform } from 'esbuild'

const transformCache = new Map()

/** 受控替身模块：任何属性访问都返回可继续访问的替身函数。 */
export function createStub() {
  const stub = new Proxy(function Stub() {}, {
    get: (target, key) => (key === '__esModule' ? true : target[key] || (target[key] = new Proxy(function Stub() {}, { get: () => stub }))),
  })
  return stub
}

export const JSX_RUNTIME = Object.freeze({
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: Symbol('Fragment'),
})

function depsEqual(a, b) {
  return Boolean(a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index])))
}

/**
 * 创建一个轻量 hook 运行时（非 React 完整实现，只覆盖受控组件渲染所需的最小集合）。
 * @param {object} [options]
 * @param {boolean} [options.strictEffects=false] 为 true 时每次 render 后重跑全部 effect
 */
export function createHookRuntime({ strictEffects = false } = {}) {
  const stub = createStub()
  let cursor = 0
  let ids = 0
  let states = []
  let refs = []
  let effects = []
  let memos = []

  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
    },
    useRef(initial) {
      const index = cursor++
      return (refs[index] ||= { current: initial })
    },
    useEffect(run, deps) {
      const index = cursor++
      const old = effects[index]
      if (!strictEffects && old && depsEqual(old.deps, deps)) return
      if (old?.cleanup) old.cleanup()
      effects[index] = { run, deps, done: false }
    },
    useLayoutEffect(run, deps) {
      return react.useEffect(run, deps)
    },
    useMemo(run, deps) {
      const index = cursor++
      const old = memos[index]
      if (old && depsEqual(old.deps, deps)) return old.value
      const value = run()
      memos[index] = { deps, value }
      return value
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps)
    },
    useReducer(reducer, initial) {
      const [value, set] = react.useState(initial)
      return [value, action => set(old => reducer(old, action))]
    },
    useContext() { return undefined },
    useId() { return `id-${ids++}` },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
    useImperativeHandle() {},
    createContext(defaultValue) {
      return { Provider: stub, Consumer: stub, _currentValue: defaultValue }
    },
    forwardRef: fn => fn,
    memo: fn => fn,
    Component: class Component {
      constructor(props) {
        this.props = props
        this.state = {}
      }
      setState() {}
    },
  }
  react.default = react
  react.__esModule = true

  const runtime = {
    react,
    render(fn, ...args) {
      cursor = 0
      const value = fn(...args)
      runtime.flush()
      return value
    },
    flush() {
      for (const effect of effects) {
        if (!effect || effect.done !== false) continue
        effect.done = true
        effect.cleanup = effect.run()
      }
    },
    unmount() {
      for (const effect of effects) effect?.cleanup?.()
    },
    reset() {
      cursor = 0
      states = []
      refs = []
      effects = []
      memos = []
      ids = 0
    },
  }
  return runtime
}

function loaderFor(url) {
  const path = url.pathname
  if (path.endsWith('.tsx')) return 'tsx'
  if (path.endsWith('.ts')) return 'ts'
  if (path.endsWith('.jsx')) return 'jsx'
  return 'js'
}

/**
 * 用 esbuild 转译为 CJS 后以受控 require 运行，返回模块 exports。
 *
 * @param {URL|string} moduleUrl 目标模块的绝对 file URL（或绝对路径）
 * @param {ReturnType<typeof createHookRuntime>} runtime
 * @param {object} [options]
 * @param {Record<string, unknown>} [options.overrides] 精确匹配 require 标识符的替身
 * @param {(id: string) => unknown} [options.fallback] 未命中 overrides 时的兜底（默认返回 stub）
 * @param {boolean} [options.fallbackEmpty=false] 未命中时返回 {} 而不是 stub
 * @param {object} [options.transformOptions] 追加给 esbuild transform 的选项
 */
export async function loadTsxModule(moduleUrl, runtime, { overrides = {}, fallback, fallbackEmpty = false, transformOptions = {} } = {}) {
  const url = moduleUrl instanceof URL ? moduleUrl : pathToFileURL(moduleUrl)
  const source = readFileSync(url, 'utf8')
  const loader = loaderFor(url)
  const contentHash = createHash('sha256').update(source).digest('hex')
  const cacheKey = `${url.href}\0${loader}\0${JSON.stringify(transformOptions)}\0${contentHash}`
  let code = transformCache.get(cacheKey)
  if (code === undefined) {
    code = (await transform(source, { loader, format: 'cjs', jsx: 'automatic', ...transformOptions })).code
    transformCache.set(cacheKey, code)
  }
  const stub = createStub()
  const module = { exports: {} }
  const require = id => {
    if (id === 'react') return runtime.react ?? runtime
    if (id === 'react/jsx-runtime' || id === 'react/jsx-dev-runtime') return JSX_RUNTIME
    if (id in overrides) return overrides[id]
    if (typeof fallback === 'function') {
      const resolved = fallback(id)
      if (resolved !== undefined) return resolved
    }
    return fallbackEmpty ? {} : stub
  }
  new Function('require', 'module', 'exports', code)(require, module, module.exports)
  return module.exports
}

/**
 * 唯一允许的 esbuild bundle/metafile 入口：用于依赖闭包与产物边界守卫。
 * 调用方不得直接 import esbuild。
 * @param {import('esbuild').BuildOptions} options
 */
export function bundleWithMetafile(options) {
  return build(options)
}

/** 深度遍历渲染树（数组、children），对每个对象节点调用 visit。 */
export function walkNodes(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walkNodes(item, visit)
    return
  }
  if (!node || typeof node !== 'object') return
  visit(node)
  walkNodes(node.props?.children, visit)
}

/** 返回渲染树中满足 predicate 的全部节点。 */
export function findNodes(tree, predicate) {
  const hits = []
  walkNodes(tree, node => { if (predicate(node)) hits.push(node) })
  return hits
}