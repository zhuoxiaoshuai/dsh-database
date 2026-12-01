import {useRef, useState} from 'react'
import type {SchemaCache} from '../schema/schema-cache.ts'
import type {Connection} from '../../shared/workbench.ts'
import type {TreePaneActions} from '../tree-pane-actions.ts'
import type {TreeFocus} from '../tree-focus.ts'
/** 导航状态属于这个保活的连接面板；目录缓存由工作区单份持有，不再按会话分桶。 */
export function useSqlCatalogController(connection:Connection, cache:SchemaCache) {
  const [schema,onSchema]=useState(connection.workbench?.schema || '')
  const [treeBusy,onTreeBusy]=useState(false)
  const [treeFocus,onTreeFocus]=useState<TreeFocus>()
  const actionsRef=useRef<TreePaneActions>()
  return {cache,schema,treeBusy,treeFocus,actionsRef,onSchema,onTreeBusy,onTreeFocus}
}
