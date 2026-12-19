import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {parse as parseYaml} from 'yaml'
import {formatNacosConfigText} from '../../../../src/shared/nacos-config-text.mjs'

const hash = text => createHash('sha256').update(text, 'utf8').digest('hex')
const textOf = result => {
  assert.equal(result.ok, true, result.reason)
  return result.text
}
const trimmedLines = text => text.split('\n').map(line => line.trim()).filter(Boolean)
const compact = text => text.replace(/\s+/g, '')
const expectRefused = (content, type) => {
  const before = hash(content)
  const result = formatNacosConfigText(content, type)
  assert.equal(result.ok, false)
  assert.equal(result.text, null)
  assert.equal(hash(content), before)
  return result
}

test('should keep key order, number literals and escapes when JSON is formatted', () => {
  const source = '{"z":1.50,"a":1e3,"nested":{"b":"\\u4e2d","a":[1,2]},"s":"a\\tb"}'
  const result = formatNacosConfigText(source, 'json')
  const formatted = textOf(result)
  assert.equal(formatted, '{\n  "z": 1.50,\n  "a": 1e3,\n  "nested": {\n    "b": "\\u4e2d",\n    "a": [\n      1,\n      2\n    ]\n  },\n  "s": "a\\tb"\n}\n')
  assert.ok(formatted.indexOf('"z"') < formatted.indexOf('"a"'))
  assert.deepEqual(JSON.parse(formatted), JSON.parse(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'json')), formatted)
})

test('should refuse malformed JSON without touching the original text', () => {
  for (const source of ['{"a":', '{"a":1,}', '{"a":1,"a":2}', '']) {
    const result = expectRefused(source, 'json')
    assert.match(result.reason, /格式错误|重复/)
    assert.ok(result.issues.length > 0)
  }
})

test('should keep comments, anchors and block scalar whitespace when YAML indentation is normalized', () => {
  const source = [
    'service:',
    '    name: demo',
    '    port: 80',
    '    # 保留注释',
    '    tags:',
    '        - a',
    '        - b',
    '    text: |',
    '        line one   ',
    '        line two',
    '    anchor: &base',
    '        retries: 3',
    '    alias: *base',
    '',
  ].join('\n')
  const result = formatNacosConfigText(source, 'yaml')
  const formatted = textOf(result)
  assert.equal(formatted, [
    'service:',
    '  name: demo',
    '  port: 80',
    '  # 保留注释',
    '  tags:',
    '    - a',
    '    - b',
    '  text: |',
    '      line one   ',
    '      line two',
    '  anchor: &base',
    '    retries: 3',
    '  alias: *base',
    '',
  ].join('\n'))
  assert.ok(formatted.includes('# 保留注释'))
  assert.ok(formatted.includes('&base') && formatted.includes('*base'))
  assert.ok(formatted.includes('line one   '), '块标量内容里的行尾空格属于值，必须保留')
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
  assert.deepEqual(trimmedLines(formatted), trimmedLines(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'yaml')), formatted)
})

test('should shift block scalar content together with its parent key so the value is unchanged', () => {
  const source = 'a:\n b: |\n  x\n'
  const formatted = textOf(formatNacosConfigText(source, 'yaml'))
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
  assert.equal(parseYaml(formatted).a.b, 'x\n')
})

test('should leave indentation inside multi-line quoted scalars untouched', () => {
  const source = 'a: "one\n   two"\nb: 2\n'
  const formatted = textOf(formatNacosConfigText(source, 'yaml'))
  assert.ok(formatted.includes('a: "one\n   two"'))
  assert.deepEqual(parseYaml(formatted), parseYaml(source))
})

test('should refuse malformed YAML without touching the original text', () => {
  for (const source of ['a: [1,', 'a: 1\na: 2', '- item\n', '']) {
    const result = expectRefused(source, 'yaml')
    assert.ok(result.reason.length > 0)
  }
})

test('should normalize whitespace in Properties while preserving comments, escapes and continuations', () => {
  const source = '# 端口\r\nport = 8080\r\npath = C:\\folder\r\na\\ b: value\r\nx=one\\\r\n  two\r\n'
  const formatted = textOf(formatNacosConfigText(source, 'properties'))
  // 续行的行首空白在 Java Properties 中本就被忽略，去掉后值不变；分隔符保持原样（不把 : 改 =）。
  assert.equal(formatted, '# 端口\nport=8080\npath=C:\\folder\na\\ b:value\nx=one\\\ntwo\n')
  assert.equal(compact(formatted), compact(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'properties')), formatted)
})

test('should preserve trailing and escaped whitespace that belongs to Properties values', () => {
  const source = [
    'plain=value   ',
    'tab=value\t',
    'form=value\f',
    'escaped=value\\ ',
    'escapedTab=value\\\t',
    'colon : value   ',
    'continuation=one\\',
    '  two   ',
    '',
  ].join('\n')
  const formatted = textOf(formatNacosConfigText(source, 'properties'))
  assert.equal(formatted, [
    'plain=value   ',
    'tab=value\t',
    'form=value\f',
    'escaped=value\\ ',
    'escapedTab=value\\\t',
    'colon:value   ',
    'continuation=one\\',
    'two   ',
    '',
  ].join('\n'))
  assert.equal(textOf(formatNacosConfigText(formatted, 'properties')), formatted)
})

test('should refuse malformed Unicode escapes in Properties without touching the original text', () => {
  for (const source of ['x=\\u12GG', 'x=one\\\n  \\uNOPE']) expectRefused(source, 'properties')
})

test('should reindent element-only XML and keep comments, CDATA and attributes verbatim', () => {
  const source = '<root a="1"><!-- keep --><item/><item><name>n</name></item><data><![CDATA[a < b]]></data></root>'
  const formatted = textOf(formatNacosConfigText(source, 'xml'))
  assert.equal(formatted, [
    '<root a="1">',
    '  <!-- keep -->',
    '  <item/>',
    '  <item>',
    '    <name>n</name>',
    '  </item>',
    '  <data>',
    '    <![CDATA[a < b]]>',
    '  </data>',
    '</root>',
    '',
  ].join('\n'))
  assert.equal(compact(formatted), compact(source))
  assert.equal(textOf(formatNacosConfigText(formatted, 'xml')), formatted)
})

test('should keep text nodes verbatim for mixed XML and refuse broken markup', () => {
  const source = '<root><p>中文 内容</p><list><item>x <b>y</b> z</item></list></root>'
  const formatted = textOf(formatNacosConfigText(source, 'xml'))
  assert.equal(formatted, '<root>\n  <p>中文 内容</p>\n  <list>\n    <item>x <b>y</b> z</item>\n  </list>\n</root>\n')
  assert.equal(compact(formatted), compact(source))
  expectRefused('<root><item></root>', 'xml')
})

test('should refuse HTML and text formatting instead of risking render changes', () => {
  assert.match(expectRefused('<div> a </div>', 'html').reason, /HTML/)
  assert.match(expectRefused('plain text', 'text').reason, /纯文本/)
  assert.match(expectRefused('a=1', 'custom-format').reason, /未校验/)
})
