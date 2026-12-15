import { sqliteSource } from '../../shared/data-sources/sqlite.ts'
import { sqliteConnectionForm } from '../workspace/connection/connection-form-sqlite.tsx'
import { useSqlWorkspaceBindings } from '../sql/workspace-bindings.tsx'
import type { ClientSourceModule } from './types.ts'
import { sqlHistory } from './sql-history.tsx'

/* 同 postgresql：把 128 画布裁到 26..102 × 13..115 的实际墨迹，避免图标看起来偏小。 */
const logo = { viewBox: '25.5 12.5 77 103', artwork: (
  <g fill="none" stroke="#0F80CC" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
    <ellipse cx="64" cy="30" rx="34" ry="13" />
    <path d="M30 30v68c0 7.2 15.2 13 34 13s34-5.8 34-13V30" />
    <path d="M30 64c0 7.2 15.2 13 34 13s34-5.8 34-13" />
  </g>
) }

export const sqliteModule: ClientSourceModule = {
  id: 'sqlite', descriptor: sqliteSource, connection: sqliteConnectionForm, history: sqlHistory('sqlite'), logo,
  workspace: { mode: 'standard', useBindings: useSqlWorkspaceBindings },
}
