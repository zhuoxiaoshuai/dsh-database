import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { apply } from '../src/index.ts'
import { temporaryDirectory } from './helpers.mjs'

function effectHost() {
  const tools = new Map()
  const routes = new Map()
  const disposers = []
  const registrations = []
  const worksetEntries = {
    register(declaration) {
      registrations.push(declaration)
      return () => {
        const index = registrations.indexOf(declaration)
        if (index >= 0) registrations.splice(index, 1)
      }
    },
  }
  const ctx = {
    sessions: { get: id => id === 'conversation-a' ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    get(name) {
      if (name === 'worksetEntries') return worksetEntries
      return ctx[name]
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
      definitions: () => [...tools.values()],
    },
    on() { return () => {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  return { ctx, tools, routes, disposers, registrations }
}

test('apply 立即把数据库注册进工作集，而不是只在卸载时执行', async t => {
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  const directory = temporaryDirectory(t, 'workset-registration-')
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')

  const host = effectHost()
  try {
    apply(host.ctx, {})
    assert.equal(host.registrations.length, 1, 'apply 返回后应已注册，不能等到 effect 卸载')
    const declaration = host.registrations[0]
    assert.equal(declaration.plugin, 'dsh-db-suite')
    assert.equal(declaration.label, '数据库')
    // 只声明实时字段：建议连接（现枚举）；静态业务字段与目标/实例段都不再声明。
    assert.deepEqual(declaration.fields.map(field => field.key), ['scope'])
    const [scope] = declaration.fields
    assert.equal(scope.type, 'tree-multi-select')
    assert.equal(scope.label, '建议连接（仅提示）')
    assert.equal(typeof scope.options, 'function', '连接树必须现枚举，不能把连接快照写死在声明里')
    assert.equal(scope.expose, 'prompt')
    assert.equal(declaration.needsEnvironment, true, '数据库工具依赖外部连接：首次调用前要让工作集请用户确认环境')
    assert.equal('instances' in declaration, false, '工作集声明不再有目标/实例段')
    assert.equal('hideTargets' in declaration, false, '不再靠标记隐藏目标段')
    assert.ok(host.tools.size > 0)
  } finally {
    for (const dispose of host.disposers.reverse()) await dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  }
})
