/**
 * L4 结构守卫：客户端结果卡片引用的 `--db-*` CSS token 必须在主题样式表中有定义。
 *
 * 不变量：`src/client/ai-result-card.tsx` 经 `var(--db-*)` 引用的 token，
 * 定义必须落在 `src/client/theme.css` 或 `src/client/style.css`；引用未定义 token
 * 会回退到浏览器默认值，造成样式断裂。守卫层允许读取源码/样式文本做静态核对。
 * 故障注入：见「合成故障注入」用例——缺定义时检查器必须报红，而不是静默放行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, '../../src/client')

const TOKEN_REF = /var\(\s*(--db-[a-z0-9-]+)/g
const TOKEN_DEF = /(--db-[a-z0-9-]+)\s*:/g

/** 从源码文本提取引用的 `--db-*` token（去重）。 */
function referencedTokens(source) {
  return [...new Set([...source.matchAll(TOKEN_REF)].map(match => match[1]))]
}

/** 从样式表文本提取已定义的 `--db-*` token。 */
function definedTokens(cssText) {
  return new Set([...cssText.matchAll(TOKEN_DEF)].map(match => match[1]))
}

/** 返回引用但未定义的 token 清单；空数组表示全部命中。 */
function missingTokens({ source, cssText }) {
  const defined = definedTokens(cssText)
  return referencedTokens(source).filter(token => !defined.has(token))
}

test('ai-result-card references only CSS tokens defined in the theme stylesheets', () => {
  const source = readFileSync(join(clientRoot, 'ai-result-card.tsx'), 'utf8')
  const themeCss = readFileSync(join(clientRoot, 'theme.css'), 'utf8')
  const styleCss = readFileSync(join(clientRoot, 'style.css'), 'utf8')
  const missing = missingTokens({ source, cssText: themeCss + '\n' + styleCss })
  assert.deepEqual(missing, [], `未定义的 CSS token: ${missing.join(', ')}`)
})

test('token checker flags a referenced token absent from the stylesheet', () => {
  // 合成故障：引用了一个主题表里不存在的 token，检查器必须报红。
  const missing = missingTokens({
    source: "color: 'var(--db-not-defined, #000)'",
    cssText: '--db-panel: #fff;',
  })
  assert.deepEqual(missing, ['--db-not-defined'])

  // 合成故障解除：同名 token 补齐定义后放行。
  const resolved = missingTokens({
    source: "color: 'var(--db-not-defined, #000)'",
    cssText: '--db-not-defined: #000;',
  })
  assert.deepEqual(resolved, [])
})

test('token checker keeps tokens defined in either theme or stylesheet valid', () => {
  const source = "background: 'var(--db-panel)'; color: 'var(--db-text)'"
  const onlyTheme = missingTokens({ source, cssText: '--db-panel: #fff;' })
  assert.deepEqual(onlyTheme, ['--db-text'])
  const combined = missingTokens({ source, cssText: '--db-panel: #fff; --db-text: #111;' })
  assert.deepEqual(combined, [])
})
