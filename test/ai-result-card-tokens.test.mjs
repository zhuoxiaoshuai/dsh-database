import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)

/** 组件里 var(--db-*) 引用的每个变量，都必须在 theme.css 或 style.css 里真的有定义。 */
function definedTokens(sources) {
  const defined = new Set()
  for (const text of sources) {
    for (const match of text.matchAll(/(--db-[a-z0-9-]+)\s*:/g)) defined.add(match[1])
  }
  return defined
}

test('ai-result-card only references defined --db-* tokens', () => {
  // 变量名写错时 var() 会静默走字面回退值：浅色回退值压到深色底上就是一条刺眼的浅灰边。
  // 这条不变量能拦住任何未定义变量，不只是已知的两个。
  const card = readFileSync(new URL('src/client/ai-result-card.tsx', root), 'utf8')
  const defined = definedTokens([
    readFileSync(new URL('src/client/theme.css', root), 'utf8'),
    readFileSync(new URL('src/client/style.css', root), 'utf8'),
  ])
  const used = [...new Set([...card.matchAll(/var\((--db-[a-z0-9-]+)/g)].map(match => match[1]))]
  assert.ok(used.length > 0, '应至少用到主题变量')
  const missing = used.filter(name => !defined.has(name))
  assert.deepEqual(missing, [], `引用了未定义的变量：${missing.join(', ')}`)
})
