import { postgresqlSource } from '../../shared/data-sources/postgresql.ts'
import { postgresqlConnectionForm } from '../workspace/connection/connection-form-postgresql.tsx'
import type { ClientSourceModule } from './types.ts'
import { sqlHistory } from './sql-history.tsx'

/* viewBox 裁到墨迹外框（含 8px 描边后 26..102 × 15..113），
   否则 128 画布里的直径只占 53%，同样 15px 的树内图标会明显小于 Oracle / MySQL。 */
const logoArtwork = (
  <g fill="none" stroke="#336791" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
    <ellipse cx="64" cy="32" rx="34" ry="13" />
    <path d="M30 32v64c0 7.2 15.2 13 34 13s34-5.8 34-13V32" />
    <path d="M30 64c0 7.2 15.2 13 34 13s34-5.8 34-13" />
  </g>
)
const logo = {
  viewBox: '25.5 14.5 77 99',
  artwork: logoArtwork,
  /* 树内紧凑字形与 v2 设计稿 `#l-pg` 一致（同一 viewBox + translate(-25.5 -14.5)，仅显右下段）；不用于连接详情/表单。 */
  compact: { viewBox: '25.5 14.5 77 99', artwork: <g transform="translate(-25.5 -14.5)">{logoArtwork}</g> },
}

export const postgresqlModule: ClientSourceModule = {
  id: 'postgresql', descriptor: postgresqlSource, connection: postgresqlConnectionForm, history: sqlHistory('postgresql'), logo,
}
