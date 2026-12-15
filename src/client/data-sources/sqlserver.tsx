import { sqlserverSource } from '../../shared/data-sources/sqlserver.ts'
import { sqlserverConnectionForm } from '../workspace/connection/connection-form-sqlserver.tsx'
import { useSqlWorkspaceBindings } from '../sql/workspace-bindings.tsx'
import type { ClientSourceModule } from './types.ts'
import { sqlHistory } from './sql-history.tsx'

/* 同 postgresql：128 画布里墨迹只占 59%，裁到实际外框 22..106 × 14..114 再交给 CSS 定尺寸。 */
const logo = { viewBox: '21.5 13.5 85 101', artwork: (
  <g fill="none" stroke="#CC2927" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="26" y="18" width="76" height="92" rx="9" />
    <path d="M42 44h44M42 64h44M42 84h30" />
    <path d="M84 84h10v10H84z" fill="#CC2927" stroke="none" />
  </g>
) }

export const sqlserverModule: ClientSourceModule = {
  id: 'sqlserver', descriptor: sqlserverSource, connection: sqlserverConnectionForm, history: sqlHistory('sqlserver'), logo,
  workspace: { mode: 'standard', useBindings: useSqlWorkspaceBindings },
}
