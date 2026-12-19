import { clientModules } from '../../data-sources/registry.ts'
import type { CatalogChild, Connection } from '../../../shared/workbench.ts'

export function catalogChildren(item: Connection): CatalogChild[] {
  const tree = clientModules.get(item.dialect).tree
  return [...(tree?.nodes?.(item) ?? tree?.roots ?? [])] as CatalogChild[]
}

export const noArrange = () => undefined
