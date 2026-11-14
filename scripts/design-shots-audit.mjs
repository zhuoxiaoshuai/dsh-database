import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { launchBrowser } from './lib/browser.mjs'

/** 把 design/hint-audit.md 渲染成静态 HTML 再分段截图（Markdown 底账的可读化导出） */
const ROOT = resolve(import.meta.dirname, '..')
const OUT_DIR = join(ROOT, 'design', 'shots')
const MAX_SEGMENT_HEIGHT = 6000
const MIN_SEGMENT_HEIGHT = 2500

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function inline(text) {
  let out = escapeHtml(text)
  const codes = []
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code)
    return `\u0000${codes.length - 1}\u0000`
  })
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`)
  return out
}

const isBlockStart = (line) =>
  /^(#{1,4}\s|>\s?|\||```|(\s*)([-*]|\d+\.)\s)/.test(line) || /^-{3,}$/.test(line.trim())

function renderTable(lines) {
  const cells = (row) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim())
  const header = cells(lines[0])
  const aligns = cells(lines[1]).map((c) => {
    if (/^:-+:$/.test(c)) return 'center'
    if (/^-+:$/.test(c)) return 'right'
    return 'left'
  })
  const body = lines.slice(2).map(cells)
  const cellHtml = (tag, value, index) =>
    `<${tag}${aligns[index] && aligns[index] !== 'left' ? ` style="text-align:${aligns[index]}"` : ''}>${inline(value)}</${tag}>`
  return [
    '<table><thead><tr>',
    ...header.map((c, i) => cellHtml('th', c, i)),
    '</tr></thead><tbody>',
    ...body.map((row) => `<tr>${row.map((c, i) => cellHtml('td', c, i)).join('')}</tr>`),
    '</tbody></table>',
  ].join('')
}

function renderList(items) {
  const out = []
  let depth = 0
  for (const item of items) {
    const level = item.indent >= 2 ? 1 : 0
    while (level > depth) {
      out.push('<ul>')
      depth += 1
    }
    while (level < depth) {
      out.push('</ul>')
      depth -= 1
    }
    out.push(`<li>${inline(item.text)}</li>`)
  }
  while (depth > 0) {
    out.push('</ul>')
    depth -= 1
  }
  return out.join('')
}

function renderMarkdown(source) {
  const lines = source.split(/\r?\n/)
  const blocks = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    if (/^-{3,}$/.test(line.trim())) {
      blocks.push('<hr>')
      continue
    }
    if (line.trim().startsWith('|')) {
      const table = []
      while (i < lines.length && lines[i].trim().startsWith('|')) table.push(lines[i++])
      i -= 1
      blocks.push(renderTable(table))
      continue
    }
    if (line.trim().startsWith('>')) {
      const quote = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      i -= 1
      blocks.push(`<blockquote>${quote.map((q) => (q.trim() ? `<p>${inline(q)}</p>` : '')).join('')}</blockquote>`)
      continue
    }
    const listMatch = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line)
    if (listMatch) {
      const items = []
      let ordered = /^\d+\.$/.test(listMatch[2])
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i])
        if (!m) break
        items.push({ indent: m[1].length, text: m[3] })
        i += 1
      }
      i -= 1
      const html = renderList(items)
      blocks.push(ordered ? html.replace(/<ul>/g, '<ol>').replace(/<\/ul>/g, '</ol>') : html)
      continue
    }
    const paragraph = []
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) paragraph.push(lines[i++])
    i -= 1
    blocks.push(`<p>${paragraph.map((p) => inline(p)).join(' ')}</p>`)
  }
  return blocks.join('\n')
}

const PAGE_CSS = `
:root{--bg:#f4f6f5;--panel:#fff;--text:#232a27;--muted:#6b7772;--line:#dfe5e2;--accent:#4f7a67}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.75 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:40px 32px 96px}
h1{font-size:22px;font-weight:650;line-height:1.35;margin:0 0 14px}
h2{font-size:17px;font-weight:650;line-height:1.4;margin:36px 0 12px;padding-top:14px;border-top:1px solid var(--line)}
h3{font-size:14px;font-weight:650;line-height:1.5;margin:22px 0 8px}
h4{font-size:13px;font-weight:650;margin:16px 0 6px}
p{margin:8px 0;color:var(--text)}
blockquote{margin:12px 0;padding:8px 14px;border-left:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 6%,transparent);border-radius:0 6px 6px 0}
blockquote p{margin:2px 0;color:var(--muted);font-size:12.5px}
ul,ol{margin:8px 0;padding-left:22px}
li{margin:3px 0}
li>ul{margin:3px 0}
code{font-family:"Cascadia Mono",Consolas,monospace;font-size:12px;background:color-mix(in srgb,var(--muted) 10%,transparent);padding:1px 4px;border-radius:4px}
table{width:100%;border-collapse:collapse;margin:12px 0;font-size:12.5px;background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow:hidden}
th,td{padding:6px 10px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
th{background:color-mix(in srgb,var(--muted) 8%,var(--panel));font-weight:600;color:var(--muted);font-size:12px}
tr:last-child td{border-bottom:0}
td code{background:transparent;padding:0}
a{color:var(--accent);text-decoration:none;word-break:break-all}
hr{border:0;border-top:1px solid var(--line);margin:24px 0}
`

const source = await readFile(join(ROOT, 'design', 'hint-audit.md'), 'utf8')
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>提示文字占地审计</title><style>${PAGE_CSS}</style></head><body><main>${renderMarkdown(source)}</main></body></html>`
const tempHtml = join(tmpdir(), 'dsh-hint-audit-render.html')
await writeFile(tempHtml, html, 'utf8')

await mkdir(OUT_DIR, { recursive: true })
const browser = await launchBrowser()
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await page.goto(pathToFileURL(tempHtml).href, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(300)

  const layout = await page.evaluate(() => {
    const topOf = (el) => Math.round(el.getBoundingClientRect().top + window.scrollY)
    return {
      pageHeight: Math.ceil(document.documentElement.scrollHeight),
      candidates: [...document.querySelectorAll('h1,h2,h3')].map(topOf).filter((v) => v > 0),
    }
  })

  const count = Math.max(1, Math.ceil(layout.pageHeight / MAX_SEGMENT_HEIGHT))
  const cuts = [0]
  for (let i = 1; i < count; i += 1) {
    const target = (layout.pageHeight * i) / count
    const low = cuts[i - 1] + MIN_SEGMENT_HEIGHT
    const high = layout.pageHeight - MIN_SEGMENT_HEIGHT * (count - i)
    const usable = layout.candidates.filter((v) => v >= low && v <= high)
    const snapped = usable.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0]
    cuts.push(snapped ?? Math.round(target))
  }
  cuts.push(layout.pageHeight)

  const cdp = await context.newCDPSession(page)
  const outputs = []
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const y = cuts[i]
    const height = cuts[i + 1] - y
    const suffix = cuts.length === 2 ? 'full' : String(i + 1).padStart(2, '0')
    const target = join(OUT_DIR, `hint-audit-${suffix}.png`)
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y, width: 1440, height, scale: 1 },
    })
    await writeFile(target, Buffer.from(shot.data, 'base64'))
    outputs.push({ file: target, width: 1440, height, y })
  }
  console.log(JSON.stringify({ pageHeight: layout.pageHeight, segments: cuts.length - 1, outputs }, null, 2))
  await context.close()
} finally {
  await browser.close()
  await rm(tempHtml, { force: true })
}
