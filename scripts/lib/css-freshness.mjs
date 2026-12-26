// CSS 内嵌拼接与文本比对的单一实现。
// 任何需要「theme + style 内嵌成一份 CSS」的地方都从这里取，不得各自实现一份。
import crypto from 'node:crypto'

/** theme.css 在 style.css 里的引入行；内嵌拼接时去掉，避免重复引入。 */
export const THEME_IMPORT = "@import './theme.css';"
/** 内嵌 CSS 的唯一拼接：theme + style（去 import）。gen 脚本与 build 共用，不各写一份。 */
export function embeddedDatabaseCss(themeCss, styleCss) {
  return themeCss + styleCss.replace(THEME_IMPORT, '')
}

/**
 * 归一化：删除行尾空白（含 CR），其余字节（缩进、换行、声明顺序）全部保留。
 * 生成物与手写源比对时两侧必须用同一个 norm 才能比较。
 */
export function norm(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, '').replace(/[ \t]+$/, ''))
    .join('\n')
}

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 首个差异行（1 基），用于失败信息定位 */
export function firstDiffLine(a, b) {
  const la = a.split('\n')
  const lb = b.split('\n')
  const n = Math.max(la.length, lb.length)
  for (let i = 0; i < n; i++) if (la[i] !== lb[i]) return i + 1
  return 0
}
