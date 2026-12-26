import test from 'node:test'
import assert from 'node:assert/strict'
import { getSqlCatalogController } from '../../../src/client/sql/catalog-controller.ts'

const connection = { id: 'mysql-a', workbench: { schema: '' } }

test('catalog controller ignores equivalent tree focus objects', () => {
  const cache = {}
  const controller = getSqlCatalogController(connection, cache)
  let notifications = 0
  const unsubscribe = controller.subscribe(() => { notifications += 1 })

  controller.onTreeFocus({ kind: 'schema', schema: 'app' })
  controller.onTreeFocus({ kind: 'schema', schema: 'app' })

  assert.equal(notifications, 1)
  assert.equal(controller.treeFocus?.kind, 'schema')
  unsubscribe()
})

test('catalog controller still notifies distinct focus and schema values', () => {
  const cache = {}
  const controller = getSqlCatalogController(connection, cache)
  let notifications = 0
  const unsubscribe = controller.subscribe(() => { notifications += 1 })

  controller.onSchema('app')
  controller.onSchema('app')
  controller.onTreeFocus({ kind: 'table', schema: 'app', table: 'orders', objectKind: 'table' })
  controller.onTreeFocus({ kind: 'table', schema: 'app', table: 'orders', objectKind: 'table' })
  controller.onSchema('shop')

  assert.equal(notifications, 3)
  assert.equal(controller.schema, 'shop')
  assert.deepEqual(controller.treeFocus, { kind: 'table', schema: 'app', table: 'orders', objectKind: 'table' })
  unsubscribe()
})

test('catalog controller treats clearing tree focus as a real change', () => {
  const cache = {}
  const controller = getSqlCatalogController(connection, cache)
  let notifications = 0
  const unsubscribe = controller.subscribe(() => { notifications += 1 })

  controller.onTreeFocus({ kind: 'schema', schema: 'app' })
  controller.onTreeFocus(undefined)

  assert.equal(notifications, 2)
  assert.equal(controller.treeFocus, undefined)
  unsubscribe()
})