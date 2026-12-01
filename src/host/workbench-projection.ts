import type { ConnectionWorkbench, SharedQueryLastRun } from '../shared/workbench.ts'

/** Read the lastRun already derived from execution records in the public view. */
export function projectedLastRun(workbench: ConnectionWorkbench | undefined): SharedQueryLastRun | undefined {
  return workbench?.sharedQuery?.lastRun
}
