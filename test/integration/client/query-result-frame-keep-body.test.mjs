import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule, createStub } from '../../../test/support/tsx-harness.mjs'

const stub = createStub()

async function loadFrame(runtime) {
  return loadTsxModule(new URL('../../../src/client/workspace/parts/layout/query-result-frame.tsx', import.meta.url), runtime, {
    overrides: {
      '../../../dock-split-context.ts': { useDockSplit: () => ({}) },
      '../../../result-head-context.ts': { ResultCopyContext: { Provider: stub }, ResultRowDeleteContext: { Provider: stub }, moveResultTabFocus() {} },
      '../feedback/empty-state.tsx': { EmptyState: stub },
      'lucide-react': { ChevronRight: stub, Copy: stub, X: stub },
    },
  })
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (!node || typeof node !== 'object') return
  visit(node)
  walk(node.props?.children, visit)
}

function find(tree, predicate) {
  const hits = []
  walk(tree, node => { if (predicate(node)) hits.push(node) })
  return hits
}

test('keeps the result body mounted but hidden when the message pane is active', async () => {
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const children = { type: 'span', props: { id: 'grid' } }
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children })
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep, 'keepBody 必须渲染常驻容器')
  assert.equal(keep.props.hidden, true, '消息页签下结果主体只隐藏')
  assert.deepEqual(find(keep, node => !!node.props?.id).map(node => node.props.id), ['grid'], '结果主体不能被卸载')
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1, '消息内容仍要渲染')
})

test('shows the same result body when the result pane is active', async () => {
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'result', onPaneChange() {}, children: { type: 'span', props: { id: 'grid' } } })
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep)
  assert.notEqual(keep.props.hidden, true, '结果页签下常驻容器必须可见')
  assert.equal(find(keep, node => node.props?.id === 'grid').length, 1)
})

test('keeps unmounting the body for callers that do not opt in', async () => {
  // 默认行为不变：其他结果区（对象页/系统页）仍按页签二选一渲染，避免多挂一份重内容。
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const tree = runtime.render(QueryResultFrame, { pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children: { type: 'span', props: { id: 'grid' } } })
  assert.equal(find(tree, node => node.props?.className === 'db-query-result-keep').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'grid').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1)
})
