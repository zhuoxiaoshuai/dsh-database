import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = path => readFileSync(new URL(`../src/client/${path}`, import.meta.url), 'utf8')

test('left tree drives the single object page category and SQL pages drop the header switcher', () => {
  const shell = source('workspace/shell/workbench-shell.tsx')
  const bindings = source('sql/workspace-bindings.tsx')
  const objectHome = source('object-home.tsx')
  const queries = source('sql/queries-page.tsx')
  // 左树 focus 用 listStateFromFocus 写列表状态，只激活全局唯一对象页签。
  assert.match(shell, /listStateFromFocus/)
  assert.match(shell, /updateHomeList\(/)
  assert.match(shell, /workbenchTabs\.setActive\(OBJECT_LIST_TAB_ID\)/)
  // 对象页内的分类切换条与 selectCategory 不再存在。
  assert.doesNotMatch(bindings, /OBJECT_CATEGORY_TABS/)
  assert.doesNotMatch(bindings, /selectCategory/)
  assert.doesNotMatch(objectHome, /ObjectListShellTab/)
  assert.doesNotMatch(objectHome, /\btrailing=/)
  assert.doesNotMatch(objectHome, /\btabs=\{|activeTab=|onTab=/)
  assert.doesNotMatch(queries, /ObjectListShellTab/)
  assert.doesNotMatch(queries, /\btabs=\{|activeTab=|onTab=/)
})

test('table, view and query pages share a two-row header, table list and fixed detail layout', () => {
  const shell = source('workspace/parts/layout/object-list-shell.tsx')
  const objectHome = source('object-home.tsx')
  const queries = source('sql/queries-page.tsx')
  assert.match(shell, /twoRow/)
  assert.match(shell, /primaryAction/)
  assert.match(objectHome, /twoRow/)
  assert.match(queries, /twoRow/)
  assert.match(objectHome, /defaultWidth:\s*340/)
  // 查询列表使用与表 / 视图同一套列头表格，不再是两行条目列表。
  assert.match(queries, /db-queries-table/)
  assert.doesNotMatch(queries, /db-queries-row/)
  assert.doesNotMatch(queries, /db-queries-row-main/)
  for (const label of ['标题', '版本', '关联表', '标签', '上下文', '更新时间']) {
    assert.ok(queries.includes(label), `查询表格缺少列：${label}`)
  }
  // 查询详情不再把更新时间重复放进标题徽标行。
  assert.doesNotMatch(queries, /db-queries-detail-updated/)
  // 对象列表采集时间移到刷新按钮 title，不再作为页头小字常驻。
  assert.doesNotMatch(objectHome, /库端统计/)
})

test('table and view detail removes duplicate counts and keeps one count badge per card head', () => {
  const objectPage = source('object-workspace.tsx')
  assert.doesNotMatch(objectPage, /db-object-subnav-count/)
  assert.doesNotMatch(objectPage, /db-object-panel-foot/)
  assert.doesNotMatch(objectPage, /双击单元格可编辑/)
  assert.match(objectPage, /className="db-object-panel-title"[\s\S]*?className="db-object-count"/)
})

test('object page footer keeps its action group mounted while maintenance capability reloads', () => {
  const objectPage = source('object-workspace.tsx')
  // 状态提示在左侧摘要槽，不在右下操作组里替换整组按钮。
  assert.match(objectPage, /正在检查维护能力…/)
  assert.match(objectPage, /<span title=\{maintenanceReason\}>不可维护<span className="db-maintenance-reason">：\{maintenanceReason\}<\/span><\/span>/)
  assert.doesNotMatch(objectPage, /capabilityBusy\s*\n?\s*\?\s*<span className="db-muted">正在检查维护能力…/)
  // 操作组常驻并标注 aria-busy；编辑按钮统一纳入 capabilityBusy 禁用。
  assert.match(objectPage, /className="db-object-edits"[^>]*aria-busy=\{busy \|\| capabilityBusy \|\| undefined\}/)
  assert.match(objectPage, /disabled=\{busy \|\| capabilityBusy \|\| !capability\?\.canInsert\}/)
  assert.match(objectPage, /disabled=\{busy \|\| capabilityBusy \|\| saving\}/)
  assert.match(objectPage, /extraDisabled=\{busy \|\| capabilityBusy \|\| !capability\?\.canDelete\}/)
  assert.match(objectPage, /disabled=\{busy \|\| capabilityBusy \|\| !hasUnsaved\(\)\}/)
  assert.match(objectPage, /disabled=\{busy \|\| capabilityBusy \|\| saving \|\| !hasUnsaved\(\)\}/)
  for (const label of ['上一页', '下一页', '新增', '导入 CSV', '撤销', '保存']) {
    assert.ok(objectPage.includes(label), `底栏缺少常驻操作：${label}`)
  }
})

test('table/view selection detail uses the unified object detail skeleton and keeps DDL access', () => {
  const detail = source('object-selection-detail.tsx')
  assert.match(detail, /表详情/)
  assert.match(detail, /视图详情/)
  assert.match(detail, /打开/)
  assert.match(detail, /loadTableDefinition|TableStructurePane/)
  assert.doesNotMatch(detail, /db-object-panel-foot|db-object-subnav-count/)
})