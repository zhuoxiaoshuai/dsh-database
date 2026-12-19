/**
 * 侧边栏页签与浏览器窗口页共用的运行时兼容层。
 *
 * 浏览器产物按 `target: chrome80` 构建（内网仍有旧版 Chromium），但 esbuild 只降语法、
 * 不补运行时 API。下面这些比 chrome80 新的内置方法在旧环境里会直接抛 TypeError：
 * 轻则单个功能报错，重则整页白屏（顶层求值就炸）。所以补在这里，并在两个浏览器入口的
 * 第一行导入，保证早于任何业务模块求值。
 *
 * 只补缺失的方法，绝不覆盖已有实现；重复安装无副作用。
 */
import { anySignalFallback } from '../shared/abort-signal.ts'

function define(target: object, name: string, value: unknown): void {
  if (typeof (target as Record<string, unknown>)[name] === 'function') return
  Object.defineProperty(target, name, { value, writable: true, configurable: true })
}

/** 只补运行时缺的能力；有原生实现时什么都不做。 */
export function installRuntimeCompat(): void {
  // Array.prototype.at / findLast / findLastIndex（Chrome 92 / 97 / 97）
  define(Array.prototype, 'at', function at(this: unknown[], index: number) {
    const length = this.length
    let position = Math.trunc(index) || 0
    if (position < 0) position += length
    return position < 0 || position >= length ? undefined : this[position]
  })
  define(Array.prototype, 'findLast', function findLast(this: unknown[], predicate: (value: unknown, index: number, list: unknown[]) => unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) if (predicate(this[index], index, this)) return this[index]
    return undefined
  })
  define(Array.prototype, 'findLastIndex', function findLastIndex(this: unknown[], predicate: (value: unknown, index: number, list: unknown[]) => unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) if (predicate(this[index], index, this)) return index
    return -1
  })
  // String.prototype.at / replaceAll（Chrome 92 / 85）
  define(String.prototype, 'at', function at(this: string, index: number) {
    let position = Math.trunc(index) || 0
    if (position < 0) position += this.length
    return position < 0 || position >= this.length ? undefined : this.charAt(position)
  })
  define(String.prototype, 'replaceAll', function replaceAll(this: string, search: string | RegExp, replacement: string) {
    // 旧浏览器里业务只按字符串替换；正则分支退化为单次替换，够兜底不抛错。
    if (search instanceof RegExp) return this.replace(search, replacement)
    return this.split(String(search)).join(replacement)
  })
  // Object.hasOwn（Chrome 93）
  define(Object, 'hasOwn', function hasOwn(target: object, key: PropertyKey) {
    return Object.prototype.hasOwnProperty.call(target, key)
  })
  // Promise.withResolvers（Chrome 119）
  define(Promise, 'withResolvers', function withResolvers<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  })
  // AbortSignal.any / timeout（Chrome 116 / 103）：连接树与目录读取都依赖它们。
  if (typeof AbortSignal !== 'undefined') {
    define(AbortSignal, 'any', (signals: (AbortSignal | undefined | null)[]) => anySignalFallback(signals))
    define(AbortSignal, 'timeout', (milliseconds: number) => {
      const controller = new AbortController()
      const timer = setTimeout(() => {
        const reason = typeof DOMException === 'function'
          ? new DOMException('signal timed out', 'TimeoutError')
          : Object.assign(new Error('signal timed out'), { name: 'TimeoutError' })
        controller.abort(reason)
      }, milliseconds)
      // Node 侧（SSR/测试）不让定时器吊住进程；浏览器没有 unref，跳过即可。
      if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') (timer as unknown as { unref(): void }).unref()
      return controller.signal
    })
  }
  // crypto.randomUUID（Chrome 92，且仅安全上下文）：非 https/非 localhost 访问时缺失。
  const cryptoApi = globalThis.crypto as (Crypto & { randomUUID?: () => string }) | undefined
  if (cryptoApi && typeof cryptoApi.randomUUID !== 'function' && typeof cryptoApi.getRandomValues === 'function') {
    Object.defineProperty(cryptoApi, 'randomUUID', {
      configurable: true,
      value: (): string => {
        const bytes = cryptoApi.getRandomValues(new Uint8Array(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
      },
    })
  }
}

// 浏览器里导入即安装；Node 侧（单测）显式调用 installRuntimeCompat()，不污染宿主全局。
if (typeof window !== 'undefined') installRuntimeCompat()
