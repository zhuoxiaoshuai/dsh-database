import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/** 查询页已按职责拆成容器 + 知识头部 + 结果动作；结构断言读合并后的源码。 */
function querySource() {
  return ['src/client/sql-workspace-tab.tsx', 'src/client/sql/sql-tab-knowledge-header.tsx', 'src/client/sql/sql-tab-result-actions.tsx', 'src/client/row-delete-button.tsx']
    .map(path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).join('\n')
}

test('maintenance reason hides as a whole segment at narrow widths and keeps the full title', () => {
  const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8')
  const objectPage = readFileSync(new URL('../src/client/object-workspace.tsx', import.meta.url), 'utf8')
  const queryPage = querySource()
  // 常驻「开启维护」开关已删除（功能已移除，原 aria-pressed 翻转断言废止）。
  // 只保留两态：检查中「正在检查维护能力…」、开不了「不可维护：<原因>」；成功态不渲染任何文字。
  for (const page of [objectPage, queryPage]) {
    assert.match(page, /正在检查维护能力…/)
    assert.doesNotMatch(page, /MaintenanceToggle|db-maintenance-toggle|>开启维护</)
  }
  // 查询页：短词 + 内联原因段（窄档整段隐藏）；对象页页脚更紧，原因只留在 title 上。
  assert.match(queryPage, /<span title=\{maintenanceReason\}>不可维护<span className="db-maintenance-reason">：\{maintenanceReason\}<\/span><\/span>/)
  assert.match(objectPage, /<span className="db-muted" title=\{maintenanceReason\}>不可维护<\/span>/)
  // 窄档不允许用 ellipsis/clip 把原因切成半句：整段 display:none，只留短词 + title。
  assert.match(css, /@media \(max-width:1200px\)\{[\s\S]*?\.db-maintenance-reason\{display:none\}/)
  assert.match(css, /@container db-result \(max-width:640px\)\{[\s\S]*?\.db-maintenance-reason\{display:none\}/)
})

test('result footer drops whole low-priority items before clipping', () => {
  const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8')
  const results = readFileSync(new URL('../src/client/results.tsx', import.meta.url), 'utf8')
  // 窄档不隐藏导出：CSV/JSON 收进「导出」下拉菜单，导出能力必须保留。
  assert.match(results, /className="db-result-export-actions"/)
  assert.match(results, /aria-label="导出" title="导出结果" aria-haspopup="menu"/)
  assert.match(results, /<MenuSurface anchor=\{menu\}/)
  assert.doesNotMatch(css, /@container db-result \(max-width:430px\)\{[\s\S]*?\.db-result-export-actions\{display:none\}/)
  // 「更多导出」不再单点定尺寸：原 23×23 规则已按 main-v2 L241 退役，统一继承结果头动作组 24×24，避免瓶颈行为漂移。
  assert.match(css, /\.db-workbench \.db-query-result-head-actions button\{[^}]*width:24px;[^}]*height:24px/)
  // 窄档不裁半句：提示自身省略号收敛。
  assert.match(css, /\.db-query-result-hint\{min-width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/)
  // ≤300 用 display:none 拿掉维护按钮的旧规则已按 2026-11-15 裁决删除：窄档靠动作组不收缩 + 提示/查找槽让位保证可见，
  // 四个数据编辑动作（新增/删除/保存/撤销）在任何宽度都不得被隐藏。
  assert.doesNotMatch(css, /\.db-sql-result-foot \.db-resource-actions>\.db-icon-button\{display:none\}/)
})


test('maintenance action buttons share the compact button class', () => {
  const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8')
  const objectPage = readFileSync(new URL('../src/client/object-workspace.tsx', import.meta.url), 'utf8')
  const deleteButton = readFileSync(new URL('../src/client/row-delete-button.tsx', import.meta.url), 'utf8')
  const queryPage = querySource()
  assert.match(css, /\.db-workbench \.db-maintenance-small\{height:var\(--db-inline-height\)/)
  // 对象页维护动作必须平铺可见：页脚容器是收缩宽度，放进 ResourceActions 会被整体折叠进「…」
  assert.doesNotMatch(objectPage, /ResourceActions label="更多维护操作"/)
  assert.match(objectPage, /className="db-maintenance-small" title=\{capability\?\.insertReason\}[\s\S]{0,200}>新增<\/button>/)
  // 删除按钮抽成 ResultRowDeleteButton（单行/多行共用一条路径），紧凑样式与文案在组件内部收口。
  assert.match(objectPage, /<ResultRowDeleteButton variant="text" extraDisabled=\{busy \|\| !capability\?\.canDelete\}/)
  assert.match(deleteButton, /className="db-maintenance-small"/)
  assert.match(objectPage, /className="db-maintenance-small db-object-save"[^>]*disabled=\{busy \|\| saving \|\| !hasUnsaved\(\)\}[\s\S]{0,40}>保存<\/button>/)
  assert.match(objectPage, /className="db-maintenance-small"[^>]*onClick=\{discardEdits\}>\{uncertainSave\.current \? '丢弃旧草稿并刷新' : '撤销'\}<\/button>/)
  assert.match(objectPage, /<ResultExportButtons result=\{result\}\/>/)
  for(const page of [queryPage]) {
    // 结果底栏的维护动作已改为直出 IconButton（结果区会话重构），判据语义不变：
    // 四个动作常驻可见、不折叠进「更多」菜单，且不再有常驻维护开关。
    assert.doesNotMatch(page,/ResourceActions label="更多维护操作"/)
    // 按冻结锚点 data-db-action 取到四个按钮，再断言各自的属性；不再匹配整行源码的字面串/属性顺序。
    // 取完整标签：末尾的 `>` 不能是 `=>` 里的那个（onClick 里带箭头函数）。
    const iconTags = page.match(/<IconButton\b[\s\S]*?(?<!=)>/g) ?? []
    const actionTag = (action) => iconTags.find(tag => tag.includes(`data-db-action="${action}"`))
    for (const [action, label] of [['row-add', '新增行'], ['row-save', '保存修改']]) {
      const tag = actionTag(action)
      assert.ok(tag, `缺少直出按钮 data-db-action="${action}"`)
      assert.match(tag, new RegExp(`label="${label}"`))
      assert.match(tag, /disabled=\{/)
    }
    // row-delete 的 IconButton 在 ResultRowDeleteButton 内：文案随选区行数变化（单行/多行），锚点不变。
    const deleteTag = actionTag('row-delete')
    assert.ok(deleteTag, '缺少直出按钮 data-db-action="row-delete"')
    assert.match(deleteTag, /label=\{label\}/)
    assert.match(deleteTag, /disabled=\{disabled\}/)
    const discard = actionTag('row-discard')
    assert.ok(discard, '缺少直出按钮 data-db-action="row-discard"')
    assert.match(discard, /label=\{uncertainSave\.current \? '丢弃旧草稿并刷新' : '撤销修改'\}/)
    // 撤销不吃 editLocked：staleResult / 上次写入未知时它是唯一退路，刻意只按 saving || !hasEdits 置灰。
    assert.match(discard, /disabled=\{saving \|\| !hasEdits\}/)
    assert.doesNotMatch(discard, /editLocked/)
    // 四个动作共用 IconButton 组件，紧凑尺寸由 .db-icon-button 统一收口（不再吃 .db-maintenance-small）。
    assert.equal(iconTags.filter(tag => /data-db-action="row-(add|delete|save|discard)"/.test(tag)).length, 4)
    assert.match(css, /\.db-workbench \.db-icon-button\{[^}]*height:[^;]+;/)
  }
})


test('object page reuses host column judgement and gives every blocked edit a reason', () => {
  const objectPage = readFileSync(new URL('../src/client/object-workspace.tsx', import.meta.url), 'utf8')
  assert.match(objectPage, /editableColumns=\{editableColumns\}/)
  assert.match(objectPage, /insertableColumns=\{insertableColumns\}/)
  assert.match(objectPage, /const editableColumns = capability\?\.columns\.filter\(column => column\.editable\)/)
  assert.match(objectPage, /onEditBlocked=\{blockedEditHint\}/)
  // onEditStart 不再直接 return 吞掉拦截，所有提示统一走 blockedEditHint
  assert.doesNotMatch(objectPage, /onEditStart=\{pos => \{\s*if \(/)
  assert.match(objectPage, /该连接未设置环境（当前只读）/)
})

test('query result and object page rebind maintenance lazily before writing', () => {
  const queryPage = querySource()
  const objectPage = readFileSync(new URL('../src/client/object-workspace.tsx', import.meta.url), 'utf8')
  const hook = readFileSync(new URL('../src/client/sql/use-query-maintenance.ts', import.meta.url), 'utf8')
  assert.match(queryPage, /const targetSchema = capability\.schema \|\| snapshot\.schema/)
  // 维护入口已删除：写入前按当前能力惰性重绑，不再有常驻开关或全局关闭。
  assert.match(hook, /kind: 'enable', enabled: true, capabilityId: value\.id/)
  assert.doesNotMatch(hook, /enabled: false/)
  // 维护门禁必须拿到「当前这份结果」：每个写入口先取 snapshotRef.current，再把它交给门禁；
  // 空参数或别的快照都不能算数——hook 侧会按 owns + capabilityOwner 比对后直接拒绝。
  assert.match(hook, /const ensureMaintenance = async \(snapshot\?: SqlRunSnapshot\): Promise<MaintenanceGate>/)
  assert.match(hook, /if \(!snapshot \|\| !owns\(snapshot\) \|\| !owner \|\| owner\.snapshot !== snapshot \|\| owner\.sequence !== sequence\.current\) return \{ ok: false, reason: '原结果已失效，请在当前目标重新查询。' \}/)
  assert.match(hook, /if \(ensuring\.current\?\.snapshot === snapshot && ensuring\.current\.sequence === owner\.sequence\) return ensuring\.current\.promise/)
  // 新增/删除/保存三条写入路径都必须传当前快照，而不是无参调用。删除要先把选区拆成草稿行/数据行，距离较宽。
  const gateCalls = queryPage.match(/const snapshot = snapshotRef\.current[\s\S]{0,900}?const gate = await ensureMaintenance\(snapshot\)/g) ?? []
  assert.ok(gateCalls.length >= 3, `三个写入口都应把当前结果快照交给维护门禁，实际 ${gateCalls.length} 处`)
  assert.doesNotMatch(queryPage, /await ensureMaintenance\(\)/, '查询页不得用空参数调用维护门禁')
  // 对象页同样在双击进编辑/新增/删除/保存前重绑，且不裸开启（必须带 capabilityId）。
  // 对象页的门禁是局部闭包，先确认当前结果仍然归属本页，再走宿主开启。
  assert.match(objectPage, /const ensureMaintenance = async \(\): Promise<\{ ok: boolean; reason: string \}> => \{\s*if \(!ownsResult\(\)\) return \{ ok: false, reason: '原结果已失效，请在当前目标重新查询。' \}/)
  assert.match(objectPage, /const gate = await ensureMaintenance\(\)/)
  assert.match(objectPage, /kind: 'enable', enabled: true, capabilityId: target\.id/)
  assert.match(objectPage, /onEditStart=\{pos => \{ void ensureMaintenance\(\)\.then/)
  // 开不了时必须原样展示宿主原因，不用「请先开启维护模式」兜底。
  assert.match(queryPage, /不可维护<span className="db-maintenance-reason">：\{maintenanceReason\}<\/span>/)
  assert.doesNotMatch(queryPage, /请先开启维护模式/)
  assert.doesNotMatch(objectPage, /请先开启维护模式/)
  assert.match(queryPage, /onEditBlocked=\{blockedEditHint\}/)
})

test('data grid explains both read-only and cell-level edit blocks', () => {
  const grid = readFileSync(new URL('../src/client/data-grid.tsx', import.meta.url), 'utf8')
  assert.match(grid, /if \(reason\) \{ onEditBlocked\(pos, reason\); return \}/)
  assert.match(grid, /if \(!writable\) \{ onEditBlocked\(pos\); return \}/)
  assert.match(grid, /lockedReason/)
})
