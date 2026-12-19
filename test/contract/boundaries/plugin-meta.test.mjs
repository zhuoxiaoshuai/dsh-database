// 宿主插件元数据契约：package.json.icon 与导出的 locale JSON 决定市场/管理页展示。
// 这里只校验静态清单与文件形状，真实解析由宿主 readPluginMeta 在安装后完成。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
/** 与宿主 MAX_ICON_BYTES 保持一致。 */
const MAX_ICON_BYTES = 256 * 1024
const LANGUAGE_ID = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/

function readLocale(name) {
  return JSON.parse(readFileSync(join(ROOT, 'locale', `${name}.json`), 'utf8'))
}

test('should ship an in-package icon when the package is published', () => {
  // Arrange
  const icon = pkg.icon
  // Assert
  assert.equal(typeof icon, 'string', 'package.json.icon 必须声明')
  assert.doesNotMatch(icon, /^(?:[A-Za-z]:|[\\/])/, 'icon 必须是相对 manifest 目录的路径')
  assert.match(icon, /\.(?:svg|png|jpe?g|webp)$/i, 'icon 只接受 SVG/PNG/JPEG/WebP')
  assert.ok(pkg.files.includes(icon), 'icon 必须进入 files，否则发布包内缺失')
  const stat = statSync(join(ROOT, icon))
  assert.ok(stat.isFile(), 'icon 必须是普通文件')
  assert.ok(stat.size <= MAX_ICON_BYTES, 'icon 不得超过 256 KiB')
  const text = readFileSync(join(ROOT, icon), 'utf8')
  assert.match(text, /^<svg[\s>]/, 'SVG 必须从根元素开始')
  assert.match(text, /<\/svg>\s*$/, 'SVG 必须完整闭合')
})

test('should export locale dictionaries when the host reads display metadata', () => {
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json', 'locale 必须经 exports 暴露给宿主解析')
  assert.ok(pkg.files.includes('locale'), 'locale 目录必须进入 files')
  for (const language of ['en', 'zh']) {
    const meta = readLocale(language).meta
    assert.ok(meta, `${language}.json 缺少 meta`)
    assert.equal(typeof meta.title, 'string', `${language}.json 缺少标题`)
    assert.ok(meta.title.trim(), `${language}.json 标题不能为空`)
    assert.equal(typeof meta.description, 'string', `${language}.json 缺少描述`)
    assert.ok(meta.description.trim(), `${language}.json 描述不能为空`)
  }
})

test('should keep every locale filename a language id when scanning the directory', () => {
  for (const entry of readdirSync(join(ROOT, 'locale'))) {
    if (!entry.endsWith('.json')) continue
    const language = entry.slice(0, -'.json'.length)
    assert.match(language, LANGUAGE_ID, `${entry} 必须以语言 id 作为文件名`)
  }
})

test('should localize the Chinese title and description when both dictionaries exist', () => {
  const en = readLocale('en').meta
  const zh = readLocale('zh').meta
  assert.notEqual(zh.title, en.title, '中文标题不能直接复制英文')
  assert.notEqual(zh.description, en.description, '中文描述不能直接复制英文')
})
