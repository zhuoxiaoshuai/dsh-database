import { createContext, useContext } from 'react'

export type DockSplitApi = {
  beginSteal(): void
  stealEditor(pixels: number): number
  /** 结果区展开时可从结果头收起；无结果分割的容器（对象页/归档）不提供。 */
  collapseResult?(): void
}

const idle: DockSplitApi = { beginSteal() {}, stealEditor: () => 0 }

export const DockSplitContext = createContext<DockSplitApi>(idle)

export function useDockSplit(): DockSplitApi {
  return useContext(DockSplitContext)
}
