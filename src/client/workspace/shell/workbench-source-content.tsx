import { useEffect, useRef, type ReactNode } from 'react'
import type { WorkspaceAction } from '../workspace-action.ts'
import type { WorkspaceSourceContext } from '../../workspace-sources.tsx'
import { workspaceSources } from '../../workspace-sources.tsx'
import { useSqlCatalogController } from '../../sql/catalog-controller.ts'
import type { SchemaCache } from '../../schema/schema-cache.ts'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { listStateFromFocus } from '../source/object-list.ts'
import { SourceErrorBoundary } from '../parts/feedback/source-boundary.tsx'

export type SourceContentProps = {
  context: WorkspaceSourceContext & { cache: SchemaCache }
  action?: WorkspaceAction
  register(key: string, controller?: ReturnType<typeof useSqlCatalogController>): void
  acknowledge(key: string, id: number): void
}

export function ConnectionContent(props: SourceContentProps) {
  return clientWorkspaceDescriptor(props.context.connection.dialect).showsSchemaTree
    ? <SqlConnectionContent {...props}/>
    : <SourceConnectionContent {...props}/>
}

/** source 区域的边界：单个数据源崩了只换这一块，左树、页签栏与其它页签不受影响。 */
function SourceBoundary({ children, connection }: { children: ReactNode; connection: WorkspaceSourceContext['connection'] }) {
  return <SourceErrorBoundary key={`${connection.id}:${connection.generation || ''}`} sourceId={connection.id} sourceName={connection.name}>{children}</SourceErrorBoundary>
}

function SourceConnectionContent({ context, action, acknowledge }: SourceContentProps) {
  useEffect(() => {
    if (!action) return
    if (action.connectionId === context.connection.id && action.generation === context.connection.generation && action.payload.kind === 'catalog') {
      context.onCatalogRoot?.(action.payload.root)
      if (action.payload.selection) context.onCatalogObject?.(action.payload.root, action.payload.selection)
      else context.onHomeList?.({ category: action.payload.root === 'groups' ? 'groups' : 'topics' })
    }
    acknowledge(action.connectionId, action.actionId)
  }, [action])
  return <SourceBoundary connection={context.connection}>{workspaceSources.get(context.connection.dialect).render(context)}</SourceBoundary>
}

function SqlConnectionContent({ context, action, register, acknowledge }: SourceContentProps) {
  const sql = useSqlCatalogController(context.connection, context.cache)
  useEffect(() => { register(context.connection.id, sql) }, [register, context.connection.id, sql.schema, sql.treeBusy, sql.treeFocus, sql.cache])
  useEffect(() => () => register(context.connection.id), [register, context.connection.id])
  const consumed = useRef(0)
  useEffect(() => {
    if (!action || consumed.current === action.actionId) return
    if (action.connectionId !== context.connection.id || action.generation !== context.connection.generation) return
    const payload = action.payload, controller = sql.actionsRef.current
    if (payload.kind !== 'catalog' && !controller) return
    consumed.current = action.actionId
    if (payload.kind === 'open-object') { controller?.activateSchema(payload.schema); controller?.focusTree({ kind: 'table', schema: payload.schema, table: payload.name, objectKind: payload.objectKind }); controller?.openObject(payload.schema, payload.name, payload.objectKind) } else if (payload.kind === 'catalog') context.onCatalogRoot?.(payload.root)
    else if (payload.kind === 'focus') {
      controller?.activateSchema(payload.focus.schema)
      context.onHomeList?.(listStateFromFocus(payload.focus))
      controller?.focusTree(payload.focus)
    } else if (payload.kind === 'menu') { context.onHomeList?.({ category: payload.objectKind === 'view' ? 'views' : 'tables', schema: payload.schema, name: payload.name }); controller?.focusTree({ kind: 'table', schema: payload.schema, table: payload.name, objectKind: payload.objectKind }); controller?.openContextMenu(payload.event, payload.schema, payload.name, payload.objectKind) }
    else if (payload.kind === 'queries') controller?.openQueries(payload.scope)
    else if (payload.kind === 'new-query') controller?.openNewQuery()
    else if (payload.kind === 'knowledge') controller?.knowledge(payload.id, payload.action)
    acknowledge(action.connectionId, action.actionId)
  })
  return <SourceBoundary connection={context.connection}>{workspaceSources.get(context.connection.dialect).render({ ...context, sql })}</SourceBoundary>
}
