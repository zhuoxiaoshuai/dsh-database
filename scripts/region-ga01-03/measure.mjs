/**
 * 区域验收测量原语：只读取真实 DOM/CSSOM 的几何与颜色，不做任何产品侧写入。
 */
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

/** 取首个匹配元素的布局盒；缺失返回 null。 */
export function getBox(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
  }, selector)
}

/** 取全部匹配元素的布局盒与文本，按文档顺序。 */
export function getBoxes(page, selector) {
  return page.evaluate(sel => Array.from(document.querySelectorAll(sel)).map(el => {
    const r = el.getBoundingClientRect()
    return { text: (el.textContent || '').trim(), x: r.x, y: r.y, width: r.width, height: r.height }
  }), selector)
}

/** 读取计算样式（可指定伪元素）。 */
export function getStyles(page, selector, props, pseudo = '') {
  return page.evaluate(({ sel, props, pseudo }) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const style = getComputedStyle(el, pseudo || undefined)
    const out = {}
    for (const prop of props) out[prop] = style.getPropertyValue(prop)
    return out
  }, { sel: selector, props, pseudo })
}

/** 用 canvas 真实取像素把任意颜色函数归一化成 RGBA，避免 color-mix/oklch 直接比较失败。 */
export function normalizeColors(page, values) {
  return page.evaluate(list => {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    return list.map(value => {
      if (!value) return null
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000000'
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return [r, g, b, a]
    })
  }, values)
}

/** 设计稿 token 是十六进制；统一转成 RGBA 再比较。 */
export function hexToRgba(hex) {
  const clean = hex.replace('#', '').trim()
  const full = clean.length === 3 ? clean.split('').map(ch => ch + ch).join('') : clean
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16), 255]
}

/** 颜色比较：NaN 表示无法解析；通道容差默认 1（抗舍入）。 */
export function colorDiff(actual, expected, tolerance = 1) {
  if (!actual || !expected) return Number.NaN
  return Math.max(...actual.map((value, index) => Math.abs(value - expected[index])))
}

/** 取 box-shadow 里的颜色片段（inset 指示条等）。 */
export function firstColor(value) {
  const match = String(value || '').match(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)|#[0-9a-fA-F]{3,8}/)
  return match ? match[0] : ''
}

/** 从 box-shadow 里读指示条厚度：Chrome 序列化为「颜色 2px 0px 0px 0px inset」，取首个长度。 */
export function shadowSpread(value) {
  const lengths = String(value || '').match(/[\d.]+px/g)
  return lengths && lengths.length >= 2 ? parseFloat(lengths[0]) : Number.NaN
}

/** 等待字体与布局稳定；同时把源样式重新压到 head 末尾。 */
export async function waitStable(page, rootSelector = '.db-workbench') {
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    await document.fonts.ready
    window.fixture.installSourceCss()
  })
  await page.waitForFunction(sel => {
    const root = document.querySelector(sel)
    if (!root) return false
    const r = root.getBoundingClientRect()
    const signature = [document.querySelectorAll('*').length, Math.round(r.width), Math.round(r.height), document.body.scrollHeight].join('|')
    if (window.__regionStable?.signature !== signature) { window.__regionStable = { signature, stable: 0 }; return false }
    window.__regionStable.stable += 1
    return window.__regionStable.stable >= 2
  }, rootSelector, { timeout: 8000 })
}

/** 区域截图：clip 到目标元素，避免整页噪声。 */
export async function shotElement(page, file, selector) {
  const box = await getBox(page, selector)
  if (!box) throw new Error(`截图目标不存在：${selector}`)
  await mkdir(resolve(file, '..'), { recursive: true })
  await page.screenshot({ path: file, animations: 'disabled', clip: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) } })
  return file
}

/** 整页截图。 */
export async function shotPage(page, file) {
  await mkdir(resolve(file, '..'), { recursive: true })
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

/** 数值比较，返回绝对差；非数值返回 NaN。 */
export function diffOf(measured, design) {
  return Math.abs(Number(measured) - Number(design))
}

/** 统一保留两位小数；非数值落 0。 */
export function round(value) {
  return typeof value === 'number' ? Math.round(value * 100) / 100 : 0
}
