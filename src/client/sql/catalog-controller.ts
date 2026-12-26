import { useEffect, useReducer } from 'react'
import type { SchemaCache } from '../schema/schema-cache.ts'
import type { Connection } from '../../shared/workbench.ts'
import type { TreePaneActions } from '../tree-pane-actions.ts'
import { treeFocusKey, type TreeFocus } from '../tree-focus.ts'

export type SqlCatalogController = {
  cache: SchemaCache
  schema: string
  treeBusy: boolean
  treeFocus?: TreeFocus
  actionsRef: { current?: TreePaneActions }
  onSchema(schema: string): void
  onTreeBusy(busy: boolean): void
  onTreeFocus(focus: TreeFocus | undefined): void
  subscribe(listener: () => void): () => void
}

const controllersByCache = new WeakMap<SchemaCache, Map<string, SqlCatalogController>>()

/** 每个连接 id 仅一份目录控制器：当前库、目录忙碌与树焦点移出连接 pane 生命周期，多页签共享。 */
export function getSqlCatalogController(connection: Pick<Connection, 'id' | 'workbench'>, cache: SchemaCache): SqlCatalogController {
  let byId = controllersByCache.get(cache)
  if (!byId) { byId = new Map(); controllersByCache.set(cache, byId) }
  const existing = byId.get(connection.id)
  if (existing) return existing
  const listeners = new Set<() => void>()
  const store: SqlCatalogController = {
    cache,
    schema: connection.workbench?.schema || '',
    treeBusy: false,
    treeFocus: undefined,
    actionsRef: {},
    onSchema(value) { if (store.schema === value) return; store.schema = value; for (const listener of listeners) listener() },
    onTreeBusy(value) { if (store.treeBusy === value) return; store.treeBusy = value; for (const listener of listeners) listener() },
    onTreeFocus(value) { if (treeFocusKey(store.treeFocus) === treeFocusKey(value)) return; store.treeFocus = value; for (const listener of listeners) listener() },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  byId.set(connection.id, store)
  return store
}

export function disposeSqlCatalogController(cache: SchemaCache, connectionId: string): void {
  controllersByCache.get(cache)?.delete(connectionId)
}

export function useSqlCatalogController(connection: Connection, cache: SchemaCache) {
  const controller = getSqlCatalogController(connection, cache)
  const [, rerender] = useReducer((value: number) => value + 1, 0)
  useEffect(() => controller.subscribe(rerender), [controller])
  return {
    cache,
    schema: controller.schema,
    treeBusy: controller.treeBusy,
    treeFocus: controller.treeFocus,
    actionsRef: controller.actionsRef,
    onSchema: controller.onSchema,
    onTreeBusy: controller.onTreeBusy,
    onTreeFocus: controller.onTreeFocus,
  }
}

export type SqlCatalogControllerHandle = ReturnType<typeof useSqlCatalogController>