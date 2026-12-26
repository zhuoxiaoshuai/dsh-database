import {useEffect, useLayoutEffect, useReducer, useRef} from 'react'
import {CatalogOwner} from './catalog-owner.ts'
import type {Connection, WorkspaceBridge} from '../../shared/workbench.ts'

export function useWorkspaceCatalogs(host: WorkspaceBridge, connections: Connection[]) {
  const owner=useRef<CatalogOwner>();owner.current ||= new CatalogOwner();const [revision,changed]=useReducer(n=>n+1,0)
  const cache=owner.current.get(host,connections,changed)
  useLayoutEffect(()=>owner.current!.sync(connections),[connections])
  useEffect(()=>()=>owner.current!.dispose(),[])
  return {cache,cacheTick:revision}
}
