/**
 * 档位表门禁（database 半边）：快照一致 + 表内自洽 + 冻结值不动 + L3 扫描。
 *
 * 依据 `17-P7-定稿-2026-12-16.md` §4 与 `12-R2-决议台账` 的 R2-D9：
 * 跨仓不读文件，只靠 `TABLE_REVISION` 握手；本仓只校验「本地 revision == 文档记录值」
 * 与「本地快照 == 本地表」。
 *
 * 重生成快照/基线（只有先确认设计变更才允许）：
 *   UPDATE_DESIGN_SNAPSHOT=1 node --experimental-strip-types --test test/tier-table.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  PALETTE_FILE,
  collectDbTokens,
  collectTierLiterals,
  compareWithBaseline,
  hasRepoFile,
  listClientSources,
  numberOf,
  readJson,
  readRepoFile,
  stripComments,
  writeJson,
} from './design/scan-utils.mjs'
import {
  FONT_16_TIERS,
  FONT_EXEMPTION_IDS,
  FONT_SIZE_SCALE,
  FROZEN_GLYPHS,
  GAP_SCALE,
  HEIGHT_SCALE,
  RADIUS_SCALE,
  ROLE_ORDER,
  STROKE_SCALE,
  STYLE_GATE_LIMITS,
  TABLE_REVISION,
  TIER_ROWS,
  TIER_TABLE,
} from '../src/client/design/tier-table.ts'

const SNAPSHOT = 'test/design/tier-table.snapshot.json'
const BASELINE = 'test/design/tier-table.baseline.json'
const UPDATE = process.env.UPDATE_DESIGN_SNAPSHOT === '1'

/** 交互 role：这三档是「可点/可输入」，要吃控件高上限与命中区下限。 */
const INTERACTIVE_ROLES = new Set(['control', 'indicator', 'icon'])

/** 规范化 JSON：对象键按字典序，数组保序——同一个表只有一种字符串形态。 */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(item => canonical(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex')
}

test('档位表与快照一致（revision + sha256 + roles）', () => {
  assert.equal(TABLE_REVISION, '2026-12-16.2', 'TABLE_REVISION 必须与 api / workset 及 P7 §4 同值')
  const live = { revision: TABLE_REVISION, roles: JSON.parse(JSON.stringify(TIER_TABLE)) }
  const sha256 = digest(live)
  if (UPDATE) writeJson(SNAPSHOT, { revision: live.revision, sha256, roles: live.roles })

  assert.ok(hasRepoFile(SNAPSHOT), `缺少快照 ${SNAPSHOT}：先确认设计变更再更新快照`)
  const snapshot = readJson(SNAPSHOT)
  assert.equal(
    snapshot.revision,
    TABLE_REVISION,
    `快照 revision=${snapshot.revision} 与 TABLE_REVISION=${TABLE_REVISION} 不一致：先确认设计变更再更新快照`,
  )
  assert.equal(snapshot.sha256, sha256, '档位表内容变了而快照没更新：先确认设计变更再更新快照')
  assert.deepEqual(snapshot.roles, live.roles, '档位表结构变了而快照没更新：先确认设计变更再更新快照')
})

test('表内自洽：role 分组、控件高上限、命中区下限、字号白名单、圆角与描边刻度', () => {
  assert.deepEqual(Object.keys(TIER_TABLE), [...ROLE_ORDER], '分组顺序必须与 ROLE_ORDER 一致')
  for (const role of ROLE_ORDER) {
    assert.ok(TIER_TABLE[role].length > 0, `role ${role} 没有档位行`)
  }
  const tiers = TIER_ROWS.map(row => row.tier)
  assert.equal(new Set(tiers).size, tiers.length, `tier id 有重复：${tiers.join(',')}`)
  assert.equal(TIER_ROWS.length, ROLE_ORDER.reduce((sum, role) => sum + TIER_TABLE[role].length, 0))

  for (const row of TIER_ROWS) {
    if (row.radius !== null) {
      assert.ok(RADIUS_SCALE.includes(row.radius), `${row.tier} 的圆角 ${row.radius} 不在 4/8/12/16 内`)
    }
    if (row.stroke !== null) {
      assert.ok(STROKE_SCALE.includes(row.stroke), `${row.tier} 的描边 ${row.stroke} 不在 0.5/1 内`)
    }
    if (row.height !== null) {
      if (INTERACTIVE_ROLES.has(row.role)) {
        assert.ok(
          row.height <= STYLE_GATE_LIMITS.controlMaxHeight,
          `${row.tier} 是 ${row.role} 档，高 ${row.height} 超过 controlMaxHeight=${STYLE_GATE_LIMITS.controlMaxHeight}`,
        )
        assert.ok(
          row.height >= STYLE_GATE_LIMITS.hitMin,
          `${row.tier} 是 ${row.role} 档，高 ${row.height} 低于命中区下限 ${STYLE_GATE_LIMITS.hitMin}`,
        )
      }
      if (row.role === 'row') {
        assert.ok(
          row.height <= STYLE_GATE_LIMITS.tableRowMaxHeight,
          `${row.tier} 超过 tableRowMaxHeight=${STYLE_GATE_LIMITS.tableRowMaxHeight}`,
        )
      }
      if (row.role === 'header') {
        assert.ok(
          row.height <= STYLE_GATE_LIMITS.tableHeaderMaxHeight,
          `${row.tier} 超过 tableHeaderMaxHeight=${STYLE_GATE_LIMITS.tableHeaderMaxHeight}`,
        )
      }
    }
    if (row.fontSize !== null) {
      if (row.exceptionId !== undefined) {
        assert.ok(
          FONT_EXEMPTION_IDS.includes(row.exceptionId),
          `${row.tier} 的 exceptionId=${row.exceptionId} 不在登记表内`,
        )
      } else {
        assert.ok(
          row.fontSize >= STYLE_GATE_LIMITS.fontSizeMin,
          `${row.tier} 字号 ${row.fontSize} 低于下限 ${STYLE_GATE_LIMITS.fontSizeMin}，且没挂豁免条目`,
        )
      }
      if (row.fontSize === 16) {
        assert.ok(FONT_16_TIERS.includes(row.tier), `16px 外溢到 ${row.tier}（只给页标题与对话框标题）`)
      }
    }
    if (row.monoOnly === true) assert.equal(row.fontSize, 11, `${row.tier} 标了 monoOnly 却不是 11px`)

    if (row.implSymbol === null) {
      assert.ok((row.implNote ?? '').length > 0, `${row.tier} 的 implSymbol 为 null 但没写 implNote`)
      continue
    }
    assert.match(row.implSymbol, /^--db-[a-z0-9-]+$/, `${row.tier} 的 implSymbol 只能是 --db-* 或 null`)
  }

  // 尺由表推，改动即代表档位变更：这里钉死，免得「表改一处、尺悄悄放宽」。
  assert.deepEqual(FONT_SIZE_SCALE, [12, 13, 14, 16], '字号刻度变了')
  assert.deepEqual(HEIGHT_SCALE, [24, 26, 27, 28, 30, 38], '容器高刻度变了')
  assert.deepEqual(GAP_SCALE, [0, 2, 6, 8, 12, 16], '间距刻度变了')
})

test('implSymbol 能追到定义层：style.css 几何块或 theme-tokens.ts', () => {
  const tokens = collectDbTokens()
  assert.ok(tokens.geometry.size >= 20, `style.css 几何块没解析出 20 个键（实际 ${tokens.geometry.size}）`)
  assert.ok(tokens.palette.size >= 56, `theme-tokens.ts 没解析出调色板键（实际 ${tokens.palette.size}）`)

  const missing = TIER_ROWS
    .filter(row => row.implSymbol !== null && !tokens.all.has(row.implSymbol))
    .map(row => `${row.tier} → ${row.implSymbol}`)
  assert.deepEqual(missing, [], `implSymbol 指不到 ${PALETTE_FILE} 或 style.css 的几何块：\n${missing.join('\n')}`)
})

/** 从门禁脚本里读四个冻结值（`FONT_SIZE_EXEMPTIONS` 是冻结值的登记处）。 */
function gateFrozenSizes() {
  const source = readRepoFile('scripts/style-gate-metrics.mjs')
  const sizes = new Map()
  for (const match of source.matchAll(/scope:\s*'(\.[a-z0-9-]+)'[^}]*?size:\s*([\d.]+)/g)) {
    sizes.set(match[1], Number.parseFloat(match[2]))
  }
  return sizes
}

/** 从 `style.css` 读某个选择器的 `font-size` 现值，`var(--db-*)` 按几何块解开。 */
function cssFontSize(selector) {
  const css = stripComments(readRepoFile('src/client/style.css'))
  const rule = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`, 'g')
  for (const match of css.matchAll(rule)) {
    const declaration = /(?:^|;)\s*font-size\s*:\s*([^;}]+)/.exec(match[1])
    if (declaration === null) continue
    const value = declaration[1].trim()
    const reference = /^var\(\s*(--db-[a-z0-9-]+)\s*\)$/.exec(value)
    if (reference === null) return numberOf(value)
    const anchor = new RegExp(`${reference[1]}\\s*:\\s*([\\d.]+)px`).exec(css)
    assert.ok(anchor !== null, `style.css 里找不到 ${reference[1]} 的 px 值`)
    return numberOf(anchor[1])
  }
  return null
}

test('2026-12-12 的四个冻结值不得被表覆盖', () => {
  const expected = [
    ['.db-queries-version', 9.5],
    ['.db-tree-conn-type', 11],
    ['.db-tree-env', 9],
    ['.db-shell-status', 11],
  ]
  assert.equal(FROZEN_GLYPHS.length, 4, `frozenBy=user-ruling 的行应为 4 条，实际 ${FROZEN_GLYPHS.length}`)
  assert.deepEqual(
    FROZEN_GLYPHS.map(row => [row.selector, row.fontSize]),
    expected,
    '冻结值的档位行被改过：改值只能由用户重新裁决（记录日期 + 裁决人 + 原值 → 新值）',
  )

  const gateSizes = gateFrozenSizes()
  for (const row of FROZEN_GLYPHS) {
    assert.ok(row.gateRef !== undefined, `${row.tier} 没写 gateRef`)
    const registered = gateSizes.get(row.selector)
    assert.equal(
      registered,
      row.fontSize,
      `门禁登记的 ${row.selector} 字号 ${registered} 与档位表的 ${row.fontSize} 不一致：冻结值不许动`,
    )
    assert.equal(
      cssFontSize(row.selector),
      row.fontSize,
      `style.css 里 ${row.selector} 的现值与档位表的 ${row.fontSize} 不一致：冻结值不许动`,
    )
  }
})

test('L3 扫描：src/client 的几何字面量只能取档位表里的值（基线 + 只报新增）', () => {
  const files = listClientSources()
  assert.ok(files.length > 0, '扫描面为空：至少要有 src/client 下的 ts/tsx')
  assert.ok(!files.includes('src/client/style-css.ts'), 'style-css.ts 是生成物，必须排除')
  assert.ok(!files.includes('src/client/theme.css'), 'theme.css 是生成物，必须排除')

  const allowed = {
    fontSize: new Set(FONT_SIZE_SCALE),
    height: new Set([0, ...HEIGHT_SCALE]),
    minHeight: new Set([0, ...HEIGHT_SCALE]),
    gap: new Set(GAP_SCALE),
    padding: new Set(GAP_SCALE),
    borderRadius: new Set(RADIUS_SCALE),
  }

  const violations = [...new Set(
    collectTierLiterals(files)
      .filter(item => !allowed[item.key].has(numberOf(item.value)))
      .map(item => item.record),
  )]

  if (UPDATE) writeJson(BASELINE, { revision: TABLE_REVISION, entries: violations })
  assert.ok(hasRepoFile(BASELINE), `缺少基线 ${BASELINE}`)
  const { entries } = readJson(BASELINE)
  const { added, resolved } = compareWithBaseline(violations, entries)

  if (resolved.length > 0) {
    console.log(
      `[design] ${resolved.length} 条基线已不再违规，可从 ${BASELINE} 清理（不算失败）：\n${resolved.join('\n')}`,
    )
  }
  assert.deepEqual(
    added,
    [],
    `新增 ${added.length} 条档位表外几何字面量（先确认设计变更，再改代码或更新基线）：\n${added.join('\n')}`,
  )
})

test('扫描面排除档位表自身、生成物、vendor、node_modules 与 lib', () => {
  for (const file of listClientSources()) {
    assert.ok(!file.includes('/design/'), `扫描面不该包含 ${file}`)
    assert.ok(!file.includes('/vendor/'), `扫描面不该包含 ${file}`)
    assert.ok(!file.includes('/node_modules/'), `扫描面不该包含 ${file}`)
    assert.ok(!file.startsWith('lib/'), `扫描面不该包含 ${file}`)
    assert.ok(!file.endsWith('.css'), `L3 只扫 ts/tsx，不该包含 ${file}`)
  }
  assert.ok(listClientSources({ withStyles: true }).includes('src/client/style.css'), '样式层必须进静态扫描面')
})
