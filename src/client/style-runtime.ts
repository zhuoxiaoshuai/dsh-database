/**
 * 数据库样式的幂等注入。
 *
 * 原本只在侧栏工作台挂载时调用；对话里的结果卡片同样依赖 `--db-*` 变量与
 * `.db-query-result-grid` 等类，未打开侧栏就先渲染卡片时会完全没有样式，
 * 所以把注入抽出来，两处共用。
 */
import { databaseCss } from './style-css.ts'

/** 幂等：多次调用只维护同一个 <style> 元素。 */
export function ensureDatabaseStyle(): void {
  if (typeof document === 'undefined') return
  let style = document.querySelector('style[data-database-workspace]') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.dataset.databaseWorkspace = 'true'
    style.textContent = databaseCss
    document.head.appendChild(style)
  }
}
