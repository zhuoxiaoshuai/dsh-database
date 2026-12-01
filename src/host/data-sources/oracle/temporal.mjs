import { ORACLE_DATE_FORMAT } from '../../../shared/oracle-temporal.mjs'
export const ORACLE_TEMPORAL_SESSION_SQL = [
  "ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,'",
  "ALTER SESSION SET NLS_DATE_LANGUAGE = 'AMERICAN'",
  "ALTER SESSION SET NLS_CALENDAR = 'GREGORIAN'",
  "ALTER SESSION SET ERROR_ON_OVERLAP_TIME = TRUE",
  "ALTER SESSION SET TIME_ZONE = 'UTC'",
  `ALTER SESSION SET NLS_DATE_FORMAT = '${ORACLE_DATE_FORMAT} AD'`,
  "ALTER SESSION SET NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9 AD'",
  "ALTER SESSION SET NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9 TZR TZD AD'",
]

const initializedSessions=new WeakSet()
export async function applyOracleTemporalSession(connection) {
  if(initializedSessions.has(connection))return
  const nls=ORACLE_TEMPORAL_SESSION_SQL.filter(sql=>sql.includes('SET NLS_')).map(sql=>sql.replace('ALTER SESSION SET ',''))
  await connection.execute('ALTER SESSION SET '+nls.join(' '))
  for(const sql of ORACLE_TEMPORAL_SESSION_SQL.filter(sql=>!sql.includes('SET NLS_')))await connection.execute(sql)
  initializedSessions.add(connection)
}

export function oracleFetchTypeHandler(oracle) {
  return meta => [oracle.DB_TYPE_NUMBER, oracle.DB_TYPE_DATE, oracle.DB_TYPE_TIMESTAMP, oracle.DB_TYPE_TIMESTAMP_TZ, oracle.DB_TYPE_TIMESTAMP_LTZ].includes(meta.dbType)
    ? { type: oracle.STRING }
    : undefined
}
