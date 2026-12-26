/**
 * CSS 颜色解析与 WCAG 对比度的**唯一实现**。
 *
 * 背景：m14 的对比度量具曾把 `color(srgb 0.949 …)` 里的 0–1 浮点当成 0–255 解析，
 * 四条徽标断言同时产出「假红」；同样的写法若偏向另一次测量就会产出「假绿」，
 * 而假绿没人能发现。因此解析/亮度/比值只允许在这里写一次：
 *   - 各 verify-modules 脚本、style-gate-metrics 通过 import 引用；
 *   - 需要在 Playwright 页面里执行的，用 `colorEvaluator()` / `contrastEvaluator()`
 *     生成函数——它们由本文件的源码字符串拼装，不依赖闭包，序列化后仍然只有一份实现。
 *
 * 支持写法：`#RGB/#RRGGBB/#RRGGBBAA`、`rgb()/rgba()`、`color(srgb r g b [/ a])`、
 * `oklch(L C H [/ a])`、`oklab(L a b [/ a])`、`transparent`。
 * 其余写法（如 `color-mix()`）在浏览器里先用探针归一化，Node 侧解析不到就返回 null，绝不猜。
 */

const NAMED = Object.freeze({ transparent: [0, 0, 0, 0] })

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function srgbToLinear(value) {
  const v = value / 255
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

function oklabToSrgbRgb(l, a, b) {
  const lPrime = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const mPrime = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const sPrime = (l - 0.0894841775 * a - 1.2914855480 * b) ** 3
  const linear = [
    4.0767416621 * lPrime - 3.3077115913 * mPrime + 0.2309699292 * sPrime,
    -1.2684380046 * lPrime + 2.6097574011 * mPrime - 0.3413193965 * sPrime,
    -0.0041960863 * lPrime - 0.7034186147 * mPrime + 1.7076147010 * sPrime,
  ]
  const encode = (value) => {
    const v = clamp(value, 0, 1)
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  }
  return linear.map(encode)
}

/** 把任意受支持的 CSS 颜色写法解析成 `{ r, g, b, a }`（r/g/b 0–255，a 0–1）；解析不到返回 null。 */
export function parseCssColor(input) {
  if (input && typeof input === 'object') {
    const { r, g, b, a } = input
    return [r, g, b].every(Number.isFinite) ? { r, g, b, a: Number.isFinite(a) ? a : 1 } : null
  }
  if (!input) return null
  const text = String(input).trim().toLowerCase()
  if (NAMED[text]) {
    const [r, g, b, a] = NAMED[text]
    return { r, g, b, a }
  }
  const hex = text.match(/^#([0-9a-f]{3,8})$/)
  if (hex) {
    const raw = hex[1]
    const full = raw.length <= 4 ? raw.split('').map((item) => item + item).join('') : raw
    if (full.length !== 6 && full.length !== 8) return null
    const value = Number.parseInt(full.slice(0, 6), 16)
    return {
      r: (value >> 16) & 255,
      g: (value >> 8) & 255,
      b: value & 255,
      a: full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1,
    }
  }
  const srgb = text.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/)
  if (srgb) {
    const alpha = srgb[4] === undefined ? 1 : srgb[4].endsWith('%') ? Number(srgb[4].slice(0, -1)) / 100 : Number(srgb[4])
    return { r: Number(srgb[1]) * 255, g: Number(srgb[2]) * 255, b: Number(srgb[3]) * 255, a: alpha }
  }
  const rgb = text.match(/^rgba?\(([^)]+)\)$/)
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const channel = (raw) => (raw.endsWith('%') ? (Number(raw.slice(0, -1)) / 100) * 255 : Number(raw))
    const values = [channel(parts[0]), channel(parts[1]), channel(parts[2])]
    if (!values.every(Number.isFinite)) return null
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3])
    return { r: values[0], g: values[1], b: values[2], a: Number.isFinite(alpha) ? alpha : 1 }
  }
  const oklch = text.match(/^oklch\(\s*([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)$/)
  if (oklch) {
    const lightness = oklch[1].endsWith('%') ? Number(oklch[1].slice(0, -1)) / 100 : Number(oklch[1])
    const chroma = oklch[2].endsWith('%') ? (Number(oklch[2].slice(0, -1)) / 100) * 0.4 : Number(oklch[2])
    const hue = (Number(oklch[3]) * Math.PI) / 180
    const alpha = oklch[4] === undefined ? 1 : oklch[4].endsWith('%') ? Number(oklch[4].slice(0, -1)) / 100 : Number(oklch[4])
    const [r, g, b] = oklabToSrgbRgb(lightness, chroma * Math.cos(hue), chroma * Math.sin(hue))
    return { r, g, b, a: Number.isFinite(alpha) ? alpha : 1 }
  }
  const oklab = text.match(/^oklab\(\s*([\d.]+%?)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/)
  if (oklab) {
    const lightness = oklab[1].endsWith('%') ? Number(oklab[1].slice(0, -1)) / 100 : Number(oklab[1])
    const alpha = oklab[4] === undefined ? 1 : oklab[4].endsWith('%') ? Number(oklab[4].slice(0, -1)) / 100 : Number(oklab[4])
    const [r, g, b] = oklabToSrgbRgb(lightness, Number(oklab[2]), Number(oklab[3]))
    return { r, g, b, a: Number.isFinite(alpha) ? alpha : 1 }
  }
  return null
}

/** WCAG 相对亮度：0–1。 */
export function relativeLuminance(color) {
  const rgb = parseCssColor(color)
  if (!rgb) return null
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b)
}

/** WCAG 对比度：(较亮 + 0.05) / (较暗 + 0.05)。 */
export function contrastRatio(foreground, background) {
  const left = relativeLuminance(foreground)
  const right = relativeLuminance(background)
  if (left === null || right === null) return null
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

/** 统一成 `r,g,b,a` 字符串，供相等比较/日志输出。 */
export function rgbaString(color) {
  const parsed = parseCssColor(color)
  if (!parsed) return ''
  return `${Math.round(parsed.r)},${Math.round(parsed.g)},${Math.round(parsed.b)},${Math.round(parsed.a * 255)}`
}

/** 单通道合成：半透明前景压在实底上。 */
export function compositeOver(foreground, background) {
  const top = parseCssColor(foreground)
  const bottom = parseCssColor(background)
  if (!top || !bottom) return null
  const a = top.a
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  }
}

/**
 * 供 Playwright 序列化执行的源码片段：把本文件的解析/亮度/比值函数原文拼进去。
 * 这样浏览器侧与 Node 侧跑的是同一份实现，不存在第二份拷贝。
 */
const PAGE_HELPERS = [
  `const parseCssColor = ${parseCssColor.toString()}`,
  `const srgbToLinear = ${srgbToLinear.toString()}`,
  `const relativeLuminance = ${relativeLuminance.toString()}`,
  `const contrastRatio = ${contrastRatio.toString()}`,
  `const compositeOver = ${compositeOver.toString()}`,
  `const clamp = ${clamp.toString()}`,
  `const oklabToSrgbRgb = ${oklabToSrgbRgb.toString()}`,
  `const NAMED = ${JSON.stringify(NAMED)}`,
].join('\n')

/**
 * 生成页面内可执行的「读元素某属性的颜色 → r,g,b,a 字符串」函数。
 * 只认受支持的写法；解析不到时用探针让浏览器归一化一次，绝不静默返回空串。
 */
export function colorEvaluator() {
  return new Function(
    'selector',
    'property',
    `${PAGE_HELPERS}
    const el = [...document.querySelectorAll(selector)].find((node) => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    if (!el) return null
    const resolve = (value) => {
      const parsed = parseCssColor(value)
      if (parsed) return parsed
      const probe = document.createElement('span')
      probe.style.color = value
      document.body.appendChild(probe)
      const normalized = getComputedStyle(probe).color
      probe.remove()
      return normalized && normalized !== value ? parseCssColor(normalized) : null
    }
    const parsed = resolve(getComputedStyle(el).getPropertyValue(property).trim())
    if (!parsed) return null
    return [parsed.r, parsed.g, parsed.b, parsed.a * 255].map((value) => Math.round(value)).join(',')`
  )
}

/**
 * 生成页面内可执行的「元素文字色 vs 最近实底 → WCAG 比值」函数。
 * 背景逐级向上找第一个不透明底色，找不到按白色兜底（与浏览器默认画布一致）。
 */
export function contrastEvaluator() {
  return new Function(
    'selector',
    `${PAGE_HELPERS}
    const el = [...document.querySelectorAll(selector)].find((node) => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    if (!el) return null
    const resolve = (value) => {
      const parsed = parseCssColor(value)
      if (parsed) return parsed
      const probe = document.createElement('span')
      probe.style.color = value
      document.body.appendChild(probe)
      const normalized = getComputedStyle(probe).color
      probe.remove()
      return normalized && normalized !== value ? parseCssColor(normalized) : null
    }
    const foreground = resolve(getComputedStyle(el).color)
    if (!foreground) return null
    let background = { r: 255, g: 255, b: 255, a: 1 }
    let current = el
    while (current) {
      const layer = resolve(getComputedStyle(current).backgroundColor)
      if (layer && layer.a > 0.05) {
        background = compositeOver(layer, { r: 255, g: 255, b: 255, a: 1 })
        break
      }
      current = current.parentElement
    }
    const front = foreground.a < 1 ? compositeOver(foreground, background) : foreground
    return {
      ratio: contrastRatio(front, background),
      foreground: [front.r, front.g, front.b].map((value) => Math.round(value)).join(','),
      background: [background.r, background.g, background.b].map((value) => Math.round(value)).join(','),
    }`
  )
}

/* ------------------------------------------------------------------ */
/* 自检：node scripts/lib/color.mjs                                    */
/* 只有两条都过，其他模块的对比度数字才算数。                          */
/* ------------------------------------------------------------------ */
async function selfTest() {
  const { pathToFileURL } = await import('node:url')
  if (import.meta.url !== pathToFileURL(process.argv[1] ?? '').href) return

  const failures = []
  const check = (name, condition, detail) => {
    console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`)
    if (!condition) failures.push(name)
  }
  const near = (left, right, tolerance = 0.005) => Math.abs(left - right) <= tolerance

  // ① 同一组色对，rgb() 与 color(srgb …) 两种写法必须得到同一个比值。
  const pairs = [
    ['#2563EB', '#FFFFFF', 'rgb(37, 99, 235)', 'color(srgb 0.1450980392 0.3882352941 0.9215686275)', 'rgb(255, 255, 255)', 'color(srgb 1 1 1)'],
    ['#1F7A45', '#E4EBE7', 'rgb(31, 122, 69)', 'color(srgb 0.1215686275 0.4784313725 0.2705882353)', 'rgb(228, 235, 231)', 'color(srgb 0.8941176471 0.9215686275 0.9058823529)'],
  ]
  for (const [hexFg, hexBg, rgbFg, srgbFg, rgbBg, srgbBg] of pairs) {
    const baseline = contrastRatio(hexFg, hexBg)
    const viaRgb = contrastRatio(rgbFg, rgbBg)
    const viaSrgb = contrastRatio(srgbFg, srgbBg)
    check(`① ${hexFg}/${hexBg} hex=${baseline.toFixed(4)}`, near(baseline, viaRgb) && near(baseline, viaSrgb),
      `rgb()=${viaRgb.toFixed(4)} color(srgb)=${viaSrgb.toFixed(4)}`)
  }

  // ② 手工算一遍相对亮度：逐通道列出线性化结果，和函数结果对齐。
  const manual = (hex) => {
    const parsed = parseCssColor(hex)
    const channels = [parsed.r, parsed.g, parsed.b].map((value) => srgbToLinear(value))
    const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
    return { channels, luminance, parsed }
  }
  const accent = manual('#2563EB')
  const white = manual('#FFFFFF')
  const manualRatio = (white.luminance + 0.05) / (accent.luminance + 0.05)
  const computedRatio = contrastRatio('#2563EB', '#FFFFFF')
  console.log(
    `   手算 #2563EB: R=${accent.channels[0].toFixed(6)} G=${accent.channels[1].toFixed(6)} B=${accent.channels[2].toFixed(6)}`
    + ` → L=0.2126*${accent.channels[0].toFixed(6)}+0.7152*${accent.channels[1].toFixed(6)}+0.0722*${accent.channels[2].toFixed(6)}=${accent.luminance.toFixed(6)}`
  )
  console.log(`   手算 #FFFFFF: L=${white.luminance.toFixed(6)} → ratio=(1.05)/(${accent.luminance.toFixed(6)}+0.05)=${manualRatio.toFixed(4)}`)
  check('② 手算与函数一致', near(manualRatio, computedRatio), `手算=${manualRatio.toFixed(4)} 函数=${computedRatio.toFixed(4)}`)

  // ③ oklch 必须能解析，且不能落回 null。
  const oklch = parseCssColor('oklch(0.588 0.0685 160)')
  check('③ oklch 可解析', !!oklch && [oklch.r, oklch.g, oklch.b].every(Number.isFinite),
    oklch ? `rgb(${oklch.r.toFixed(1)} ${oklch.g.toFixed(1)} ${oklch.b.toFixed(1)})` : 'null')

  if (failures.length) {
    console.error(`\n${failures.length} 项自检失败：${failures.join(' / ')}`)
    process.exitCode = 1
  }
}

await selfTest()
