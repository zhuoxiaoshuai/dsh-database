import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'

const flush = () => new Promise(resolve => setImmediate(resolve))

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function recording(respond) {
  const calls = []
  const maintenance = async (connection, request) => {
    calls.push(request)
    return respond(request)
  }
  return { calls, maintenance }
}

async function setup({ bridge, extra = {} } = {}) {
  const runtime = createHookRuntime()
  const outcome = await import('../../../src/shared/structure-outcome.ts')
  const mod = await loadTsxModule(new URL('../../../src/client/table-maintenance-dialog.ts', import.meta.url), runtime, {
    overrides: { '../shared/structure-outcome.ts': outcome },
  })
  const events = { closed: 0, succeeded: 0 }
  const options = {
    bridge,
    connection: { name: 'c1', dialect: 'mysql', environment: 'sit' },
    schema: 'app',
    table: 'orders',
    unsupportedMessage: '当前连接不支持修改表注释。',
    previewErrorFallback: '无法生成修改语句',
    executeErrorFallback: '修改失败',
    clearPreviewOnFailure: true,
    onClose: () => { events.closed += 1 },
    onSuccess: () => { events.succeeded += 1 },
    ...extra,
  }
  const render = () => runtime.render(mod.useTableMaintenanceDialog, options)
  return { runtime, render, events }
}

test('维护弹窗：缺少 maintenance 时立即显示不支持文案', async () => {
  const { render } = await setup({ bridge: {} })
  let state = render()
  await flush()
  state = render()
  assert.equal(state.error, '当前连接不支持修改表注释。')
  assert.equal(state.loading, false)
  assert.equal(state.ready, false)
})

test('维护弹窗：开启维护模式成功后进入就绪状态', async () => {
  const { calls, maintenance } = recording(() => ({ enabled: true }))
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  assert.equal(state.loading, false)
  assert.equal(state.ready, true)
  assert.deepEqual(calls, [{ kind: 'enable', enabled: true }])
})

test('维护弹窗：canPreview 为假不预览，进行中不重复请求', async () => {
  const gate = deferred()
  let previewRequests = 0
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') {
      previewRequests += 1
      return gate.promise
    }
    return {}
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], false)
  assert.equal(previewRequests, 0)
  const first = state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  const second = state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  await flush()
  assert.equal(previewRequests, 1)
  gate.resolve({ id: 'p1', sql: 'ALTER TABLE app.orders COMMENT = \'x\'' })
  await Promise.all([first, second])
  state = render()
  assert.equal(state.preview.id, 'p1')
  assert.equal(state.sqlText, 'ALTER TABLE app.orders COMMENT = \'x\'')
  assert.equal(state.busy, false)
})

test('维护弹窗：预览失败显示错误消息，非 Error 用兜底文案', async () => {
  let mode = 'message'
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (mode === 'message') throw new Error('语法错误')
    throw 'down'
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  assert.equal(state.error, '语法错误')
  mode = 'string'
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  assert.equal(state.error, '无法生成修改语句')
})

test('维护弹窗：关闭时 reject 未执行预览并回调 onClose', async () => {
  const { calls, maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    return { rejected: true }
  })
  const { runtime, render, events } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  state.close()
  assert.deepEqual(calls.filter(call => call.kind === 'reject'), [{ kind: 'reject', id: 'p1' }])
  assert.equal(events.closed, 1)
  runtime.unmount()
  assert.equal(calls.filter(call => call.kind === 'reject').length, 1)
})

test('维护弹窗：返回编辑 rejected 预览并清空预览与错误', async () => {
  const { calls, maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    return {}
  })
  const { render, events } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  assert.notEqual(state.sqlText, '')
  state.backToEdit()
  state = render()
  assert.equal(state.preview, undefined)
  assert.equal(state.sqlText, '')
  assert.equal(state.error, '')
  assert.equal(calls.filter(call => call.kind === 'reject').length, 1)
  assert.equal(events.closed, 0)
})

test('维护弹窗：卸载时 reject 尚未执行的预览', async () => {
  const { calls, maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    return {}
  })
  const { runtime, render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  render()
  runtime.unmount()
  assert.deepEqual(calls.filter(call => call.kind === 'reject'), [{ kind: 'reject', id: 'p1' }])
})

test('维护弹窗：执行成功回调 onSuccess，之后不再 reject', async () => {
  const { calls, maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    if (request.kind === 'execute') return { status: 'success', steps: [{ sql: 'ALTER TABLE app.orders', kind: 'renameTable', state: 'succeeded' }] }
    return {}
  })
  const { runtime, render, events } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'renameTable', name: 'orders_v2' }], true)
  state = render()
  await state.execute(false, { targetName: 'orders_v2' })
  state = render()
  assert.equal(events.succeeded, 1)
  assert.equal(state.halted, false)
  assert.deepEqual(calls.find(call => call.kind === 'execute'), {
    kind: 'execute', id: 'p1', confirmed: true, targetName: 'orders_v2',
  })
  runtime.unmount()
  assert.equal(calls.filter(call => call.kind === 'reject').length, 0)
})

test('维护弹窗：blocked 或执行进行中时不重复提交', async () => {
  const gate = deferred()
  let executeRequests = 0
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    if (request.kind === 'execute') {
      executeRequests += 1
      return gate.promise
    }
    return {}
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  await state.execute(true)
  assert.equal(executeRequests, 0)
  const first = state.execute(false)
  const second = state.execute(false)
  await flush()
  assert.equal(executeRequests, 1)
  gate.resolve({ status: 'success' })
  await Promise.all([first, second])
})

test('维护弹窗：失败回执在清除策略下清空预览并停止提交', async () => {
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    if (request.kind === 'execute') return { status: 'partial', message: '部分失败', steps: [] }
    return {}
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  await state.execute(false)
  state = render()
  assert.equal(state.preview, undefined)
  assert.equal(state.halted, true)
  assert.equal(state.outcome.status, 'partial')
  assert.equal(state.outcome.message, '部分失败')
})

test('维护弹窗：删除表失败回执保留预览并停止提交', async () => {
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'd1', sql: 'DROP TABLE app.orders' }
    if (request.kind === 'execute') return { status: 'failed', message: '删除失败', steps: [] }
    return {}
  })
  const { render } = await setup({
    bridge: { maintenance },
    extra: {
      previewOnOpen: () => [{ kind: 'dropTable' }],
      resetPreviewOnOpen: true,
      clearPreviewOnFailure: false,
      previewErrorFallback: '无法生成删除语句',
      executeErrorFallback: '删除表失败',
    },
  })
  let state = render()
  await flush()
  state = render()
  assert.equal(state.preview.id, 'd1')
  await state.execute(false, { targetName: 'orders' })
  state = render()
  assert.equal(state.preview?.id, 'd1')
  assert.equal(state.halted, true)
  assert.equal(state.outcome.status, 'failed')
})

test('维护弹窗：执行异常为结果未知类时走 outcome.unknown', async () => {
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    if (request.kind === 'execute') throw new Error('结果未知：连接中断')
    return {}
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  await state.execute(false)
  state = render()
  assert.equal(state.outcome?.status, 'unknown')
  assert.equal(state.outcome.message, '结果未知：连接中断')
  assert.equal(state.error, '')
  assert.equal(state.halted, true)
  assert.equal(state.preview, undefined)
})

test('维护弹窗：执行普通异常显示错误消息，非 Error 用兜底文案', async () => {
  let mode = 'message'
  const { maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'p1', steps: [{ sql: 'ALTER TABLE app.orders' }] }
    if (request.kind === 'execute') {
      if (mode === 'message') throw new Error('权限不足')
      throw 'down'
    }
    return {}
  })
  const { render } = await setup({ bridge: { maintenance } })
  let state = render()
  await flush()
  state = render()
  await state.runPreview([{ kind: 'comment', comment: 'x' }], true)
  state = render()
  await state.execute(false)
  state = render()
  assert.equal(state.error, '权限不足')
  assert.equal(state.outcome, undefined)
  assert.equal(state.halted, true)
  assert.equal(state.preview, undefined)

  const second = await setup({ bridge: { maintenance } })
  mode = 'string'
  let next = second.render()
  await flush()
  next = second.render()
  await next.runPreview([{ kind: 'comment', comment: 'x' }], true)
  next = second.render()
  await next.execute(false)
  next = second.render()
  assert.equal(next.error, '修改失败')
})

test('维护弹窗：打开即自动预览并在卸载时 reject', async () => {
  const { calls, maintenance } = recording(request => {
    if (request.kind === 'enable') return { enabled: true }
    if (request.kind === 'ddl-preview') return { id: 'd1', sql: 'DROP TABLE app.orders' }
    return {}
  })
  const { runtime, render } = await setup({
    bridge: { maintenance },
    extra: {
      previewOnOpen: () => [{ kind: 'dropTable' }],
      resetPreviewOnOpen: true,
      clearPreviewOnFailure: false,
      previewErrorFallback: '无法生成删除语句',
      executeErrorFallback: '删除表失败',
    },
  })
  let state = render()
  await flush()
  state = render()
  assert.equal(state.preview.id, 'd1')
  assert.equal(state.loading, false)
  assert.equal(state.sqlText, 'DROP TABLE app.orders')
  assert.deepEqual(calls[0], { kind: 'enable', enabled: true })
  assert.deepEqual(calls[1], {
    kind: 'ddl-preview', schema: 'app', table: 'orders', operations: [{ kind: 'dropTable' }],
  })
  runtime.unmount()
  assert.deepEqual(calls.at(-1), { kind: 'reject', id: 'd1' })
})

test('维护弹窗：自动预览失败的非 Error 使用预览兜底文案', async () => {
  const { maintenance } = recording(() => { throw 'down' })
  const { render } = await setup({
    bridge: { maintenance },
    extra: {
      previewOnOpen: () => [{ kind: 'dropTable' }],
      resetPreviewOnOpen: true,
      clearPreviewOnFailure: false,
      previewErrorFallback: '无法生成删除语句',
      executeErrorFallback: '删除表失败',
    },
  })
  let state = render()
  await flush()
  state = render()
  assert.equal(state.error, '无法生成删除语句')
  assert.equal(state.loading, false)
})
