import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { boundedName, catalogOptions, checkCatalogAbort, limitedPageRows, normalizeConstraints, normalizeIndexes, normalizeTableStatsRow, numberish, pageRows, tableStatsReply } from '../catalog-common.mjs'
import { catalogErrorKind, createConnectionMemo, createMetadataBudget } from '../catalog-runtime.mjs'
import { canFallbackToShow, isConnectionLostError, isDictionaryUnavailableError, isPermissionError, isStatementTimeoutError, retryPdTimeout } from './transient.mjs'
import {statement, tableStatsStatement, likeLiteral, ident} from './catalog-statement.mjs'
export {statement}
/** 表列表按连接/库缓存；60s 后自动失效，显式 refresh 立即失效。 */
const tableLists = createConnectionMemo({ ttlMs: 60_000 })
/** 能力探测结果按连接缓存；重连后连接对象被替换，缓存随之失效。 */
const capabilityCache = createConnectionMemo()
/** SHOW TABLE STATUS 的标准字段 → 统计字段；缺哪项就只把那一项回退字典。 */
const STATUS_FIELDS = {
  engine: 'Engine', estimatedRows: 'Rows', comment: 'Comment', collation: 'Collation',
  autoIncrement: 'Auto_increment', createdAt: 'Create_time', updatedAt: 'Update_time',
  dataBytes: 'Data_length', indexBytes: 'Index_length',
}

const databaseName = row => String(row.Database ?? row.SCHEMA_NAME ?? row.name ?? '')
const tableRow = row => {
  const type = String(row.Table_type ?? row.TABLE_TYPE ?? row.kind ?? '')
  const name = String(row.name ?? Object.entries(row).find(([key]) => key !== 'Table_type' && key !== 'TABLE_TYPE')?.[1] ?? '')
  // SHOW FULL TABLES 不返回注释；补空串，避免 UI 拿到 undefined。
  const comment = String(row.comment ?? row.TABLE_COMMENT ?? '')
  return { ...row, name, kind: type, comment, ...( /view/i.test(type) ? { comment: comment === 'VIEW' ? '' : comment, dataBytes: null } : {}) }
}
const columnRow = row => ({
  name: row.Field ?? row.COLUMN_NAME ?? row.name,
  type: row.Type ?? row.COLUMN_TYPE ?? row.type,
  nullable: row.Null ?? row.IS_NULLABLE ?? row.nullable,
  defaultValue: row.Default ?? row.COLUMN_DEFAULT ?? row.defaultValue,
  comment: row.Comment ?? row.COLUMN_COMMENT ?? row.comment,
  extra: row.Extra ?? row.EXTRA ?? row.extra,
  columnKey: row.Key ?? row.COLUMN_KEY ?? row.columnKey,
  key: row.Key ?? row.COLUMN_KEY ?? row.key,
  collation: row.Collation ?? row.collation,
})
/** SHOW TABLE STATUS 行 → 统计字段；视图的 Comment 是 'VIEW'，不当作真实注释。 */
const statusRow = row => ({
  name: String(row.Name ?? ''),
  engine: row.Engine ?? null,
  comment: /^VIEW$/i.test(String(row.Comment || '')) ? '' : String(row.Comment ?? ''),
  dataBytes: numberish(row.Data_length),
  indexBytes: numberish(row.Index_length),
  autoIncrement: numberish(row.Auto_increment),
  createdAt: row.Create_time ?? null,
  updatedAt: row.Update_time ?? null,
  estimatedRows: numberish(row.Rows),
  collation: row.Collation ?? null,
})

function fieldNames(result) {
  const [rows, fields] = Array.isArray(result) ? result : [[], []]
  if (Array.isArray(fields) && fields.length) return fields.map(field => String(field?.name || '')).filter(Boolean)
  const first = Array.isArray(rows) ? rows[0] : undefined
  return first && typeof first === 'object' ? Object.keys(first) : []
}

// 只有明确的不支持/语法错误才缓存为 false；其余失败留给下一次读取重试。
const UNSUPPORTED_SHOW_ERRNOS = new Set([1064, 1235]) // ER_PARSE_ERROR, ER_NOT_SUPPORTED_YET
const UNSUPPORTED_SHOW_CODES = new Set(['ER_PARSE_ERROR', 'ER_NOT_SUPPORTED_YET'])
function isUnsupportedShowError(error) {
  if (!error || typeof error !== 'object' || error.cancelled) return false
  return UNSUPPORTED_SHOW_ERRNOS.has(Number(error.errno)) || UNSUPPORTED_SHOW_CODES.has(String(error.code || ''))
}
const catalogError = error => catalogErrorKind(error, {
  isFatal: isConnectionLostError,
  isStatementTimeout: isStatementTimeoutError,
  isPermission: isPermissionError,
})

/**
 * 每条连接探测一次：SHOW FULL TABLES 是否可用；统计字段单独懒探测。
 * 探测在首次目录请求时执行（不拖慢建连），结果按连接缓存；重连换连接对象即重置。
 */
async function capability(connection, schema, signal, refresh = false, budget) {
  checkCatalogAbort(signal)
  const cached = capabilityCache.read(connection, 'capability')
  if (cached?.showTablesProbed && !(refresh && cached.showTables)) return cached
  const result = cached ?? { showTables: false, showStatus: false, statusFields: null, dictionary: true, statusProbed: false, showTablesProbed: false }
  // mysql2 的 connection.query 是回调 API，返回 Query 而不是 Promise：必须走 promise() 包装，
  // 否则探测永远“成功”且结果为空，还会在首屏多丢两条无人接收的查询。
  const promise = typeof connection.promise === 'function' ? connection.promise() : connection
  try {
    const reply = await retryPdTimeout(() => promise.query({ sql: `SHOW FULL TABLES FROM ${ident(schema)}`, timeout: budget ? budget.timeout(DRIVER_TIMEOUTS.metadata) : DRIVER_TIMEOUTS.metadata }))
    checkCatalogAbort(signal)
    result.showTables = true
    const names = fieldNames(reply)
    const rawRows = Array.isArray(reply) ? reply[0] || [] : []
    const rows = names.length && rawRows.some(Array.isArray)
      ? rawRows.map(row => Object.fromEntries(names.map((name, index) => [name, row[index]])))
      : rawRows
    result.tableSnapshot = { schema, rows, sql: `SHOW FULL TABLES FROM ${ident(schema)}`, at: Date.now() }
  } catch (error) {
    checkCatalogAbort(signal)
    if (!isUnsupportedShowError(error)) throw error
    result.showTables = false
    result.tableSnapshot = undefined
  }
  result.showTablesProbed = true
  capabilityCache.write(connection, 'capability', result)
  return result
}

/** 统计字段探测：只在表统计/存储详情需要时执行，首屏不为它多付一次 SHOW TABLE STATUS。 */
async function statusCapability(connection, schema, signal, budget) {
  const result = await capability(connection, schema, signal, false, budget)
  if (result.statusProbed) return result
  const promise = typeof connection.promise === 'function' ? connection.promise() : connection
  try {
    // 统计跑在查询池会话上（openQuery 默认 rowsAsArray:true），必须显式要对象行，否则按字段名取值的映射拿不到任何列。
    const reply = await retryPdTimeout(() => promise.query({ sql: `SHOW TABLE STATUS FROM ${ident(schema)}`, timeout: budget ? budget.timeout(DRIVER_TIMEOUTS.tableStatsShow, true) : DRIVER_TIMEOUTS.tableStatsShow, rowsAsArray: false }))
    checkCatalogAbort(signal)
    result.showStatus = true
    result.statusPermission = false
    const names = fieldNames(reply)
    result.statusFields = names.length ? new Set(names) : null
    // 探测这次全库 SHOW 的结果留给紧接着的统计读取复用一次：同一批不再扫第二遍全库。
    result.statusSnapshot = { schema, rows: Array.isArray(reply) ? reply[0] || [] : [], at: Date.now() }
  } catch (error) {
    checkCatalogAbort(signal)
    if (isUnsupportedShowError(error)) {
      result.showStatus = false
      result.statusFields = null
    } else {
      const kind = catalogError(error)
      if (kind === 'fatal') throw error
      if (kind === 'permission') {
        result.showStatus = false
        result.statusPermission = true
      } else {
        // 瞬时超时/未知失败：只让当前批次回退字典，不缓存结论，下一次仍重试 SHOW。
        return { ...result, showStatus: false, statusProbed: false }
      }
    }
  }
  result.statusProbed = true
  capabilityCache.write(connection, 'capability', result)
  return result
}

/**
 * 取探测留下的全库快照（一次性）：同库、且在有效期内才复用。
 * 用完即弃，后续统计仍读最新数据，不拿旧快照冒充新数据。
 */
const STATUS_SNAPSHOT_TTL_MS = 5_000
function takeStatusSnapshot(supported, schema) {
  const snapshot = supported.statusSnapshot
  supported.statusSnapshot = undefined
  if (!snapshot || snapshot.schema !== schema || Date.now() - snapshot.at > STATUS_SNAPSHOT_TTL_MS) return undefined
  return snapshot.rows
}

function takeTableSnapshot(supported, schema) {
  const snapshot = supported.tableSnapshot
  supported.tableSnapshot = undefined
  if (!snapshot || snapshot.schema !== schema || Date.now() - snapshot.at > STATUS_SNAPSHOT_TTL_MS) return undefined
  return snapshot
}

/** 后台表统计：SHOW TABLE STATUS 为主；缺字段/不可用时只回退缺的那一项。 */
export async function tableStats(connection, input, signal) {
  checkCatalogAbort(signal)
  const schema = boundedName(input.schema)
  const requested = (Array.isArray(input.tables) ? input.tables : []).map(boundedName).filter(Boolean)
  if (!requested.length) throw new Error('缺少统计表名。')
  const supported = await statusCapability(connection, schema, signal)
  if (supported.statusPermission) return tableStatsReply([], '统计不可用 · 权限不足')
  const promise = typeof connection.promise === 'function' ? connection.promise() : connection
  const probedRows = takeStatusSnapshot(supported, schema)
  if (supported.showStatus) {
    try {
      // 探测刚扫过同一个库时直接复用，省掉一次全库扫描；否则才新读。
      const rows = probedRows ?? (await retryPdTimeout(() => promise.query({ sql: `SHOW TABLE STATUS FROM ${ident(schema)}`, timeout: DRIVER_TIMEOUTS.tableStatsShow, rowsAsArray: false })))[0]
      checkCatalogAbort(signal)
      const wanted = new Set(requested.map(name => name.toLowerCase()))
      const items = (rows || []).map(statusRow).filter(row => row.name && wanted.has(row.name.toLowerCase()))
      return tableStatsReply(await fillMissingFields(promise, schema, supported, items, signal), 'SHOW TABLE STATUS · 当前库')
    } catch (error) {
      checkCatalogAbort(signal)
      const kind = catalogError(error)
      // 取消/断连/认证/配置错误如实上报；权限不降级到另一条 SQL；超时只回退当前批次，不永久关闭 SHOW。
      if (kind === 'fatal') throw error
      if (kind === 'permission') return tableStatsReply([], '统计不可用 · 权限不足')
    }
  }
  // SHOW TABLE STATUS 不可用：只有字典还可用时才回退；确定性的字典不可用才熔断。
  if (!supported.dictionary) return tableStatsReply([], '统计不可用 · 字典已熔断')
  const request = tableStatsStatement({ schema, tables: requested })
  try {
    const rows = (await retryPdTimeout(() => promise.execute({ sql: request.sql, timeout: DRIVER_TIMEOUTS.fallback, rowsAsArray: false }, request.params)))[0]
    checkCatalogAbort(signal)
    return tableStatsReply(rows, 'information_schema.TABLES · SHOW 不可用回退')
  } catch (error) {
    checkCatalogAbort(signal)
    const kind = catalogError(error)
    if (kind === 'fatal') throw error
    if (kind === 'permission') return tableStatsReply([], '统计不可用 · 权限不足')
    if (isDictionaryUnavailableError(error)) {
      supported.dictionary = false
      return tableStatsReply([], '统计不可用 · 字典不可用')
    }
    return tableStatsReply([], '统计不可用 · 字典暂不可用')
  }
}

/** SHOW TABLE STATUS 缺哪些字段，就只把这些字段回退到字典；失败则熔断字典。 */
async function fillMissingFields(promise, schema, supported, items, signal) {
  if (!supported.statusFields || !items.length) return items
  const missing = Object.entries(STATUS_FIELDS).filter(([, column]) => !supported.statusFields.has(column)).map(([field]) => field)
  if (!missing.length || !supported.dictionary) return items
  try {
    const request = tableStatsStatement({ schema, tables: items.map(item => item.name) })
    const rows = (await retryPdTimeout(() => promise.execute({ sql: request.sql, timeout: DRIVER_TIMEOUTS.fallback, rowsAsArray: false }, request.params)))[0]
    checkCatalogAbort(signal)
    const extra = new Map((rows || []).map(row => [String(row.name || '').toLowerCase(), normalizeTableStatsRow(row)]))
    return items.map(item => {
      const fallback = extra.get(item.name.toLowerCase())
      if (!fallback) return item
      const merged = { ...item }
      for (const field of missing) if (fallback[field] != null) merged[field] = fallback[field]
      return merged
    })
  } catch (error) {
    checkCatalogAbort(signal)
    const kind = catalogError(error)
    if (kind === 'fatal') throw error
    if (kind !== 'permission' && isDictionaryUnavailableError(error)) supported.dictionary = false
    return items
  }
}

export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const budget=createMetadataBudget({signal,message:'目录读取超过期限。'})
  let collectedAt = new Date().toISOString()
  const { offset } = catalogOptions(input)
  const search = typeof input.search === 'string' ? input.search.slice(0, 128) : ''
  // PD server timeout 是 TiDB 侧的瞬时错误（语句未执行），重试一次即可；重试用尽后由上层决定是否降级。
  const query = (text, params = [], optional = false) => retryPdTimeout(async () => {
    checkCatalogAbort(signal)
    const timeout=budget.timeout(DRIVER_TIMEOUTS.metadata, optional)
    const result = params.length
      ? await connection.execute({ sql: text, timeout }, params)
      : await connection.query({ sql: text, timeout })
    return result[0]
  })
  if(input.kind==='table'&&['keys','indexes','definition','storage'].includes(input.detailScope)){
    const {schema,table,detailScope}=input
    const base={collectedAt,source:'MySQL · 按需详情',detailScope}
    const keysUnavailable=reason=>({...base,columns:[],columnsUnavailable:{status:'unavailable',values:[],reason},indexes:{status:'unavailable',values:[],reason},constraints:{status:'unavailable',values:[],reason},primaryKeys:[]})
    const unavailable=reason=>detailScope==='keys'?keysUnavailable(reason):{...base,[detailScope]:{status:'unavailable',values:[],reason}}
    try {
      if(budget.remaining(true)<=0)return unavailable('可选详情读取预算已用完。')
      if(detailScope==='keys'){
        // ER 图需要显式外键：columns + indexes + constraints 一次取齐，被引用表名由 KEY_COLUMN_USAGE 提供。
        const columns=(await query(`SHOW FULL COLUMNS FROM ${ident(schema)}.${ident(table)}`, [], true)).map(column=>({...columnRow(column),precision:numberish(column.precision),scale:numberish(column.scale),length:numberish(column.length)}))
        const indexes={status:'actual',values:normalizeIndexes(await query(`SHOW INDEX FROM ${ident(schema)}.${ident(table)}`, [], true))}
        const constraintRows=await query('SELECT tc.CONSTRAINT_NAME,tc.CONSTRAINT_TYPE,kcu.COLUMN_NAME,kcu.ORDINAL_POSITION,kcu.REFERENCED_TABLE_NAME,kcu.REFERENCED_COLUMN_NAME FROM information_schema.TABLE_CONSTRAINTS tc JOIN information_schema.KEY_COLUMN_USAGE kcu ON kcu.CONSTRAINT_SCHEMA=tc.CONSTRAINT_SCHEMA AND kcu.CONSTRAINT_NAME=tc.CONSTRAINT_NAME AND kcu.TABLE_SCHEMA=tc.TABLE_SCHEMA AND kcu.TABLE_NAME=tc.TABLE_NAME WHERE tc.TABLE_SCHEMA=? AND tc.TABLE_NAME=? ORDER BY tc.CONSTRAINT_NAME,kcu.ORDINAL_POSITION',[schema,table], true)
        const constraints={status:'actual',values:normalizeConstraints(constraintRows)}
        return {...base,columns,indexes,constraints,primaryKeys:resolvePrimaryKeys('mysql',{columns,indexes,constraints})}
      }
      if(detailScope==='indexes')return {...base,indexes:{status:'actual',values:normalizeIndexes(await query(`SHOW INDEX FROM ${ident(schema)}.${ident(table)}`, [], true))}}
      if(detailScope==='definition'){const rows=await query(`SHOW CREATE TABLE ${ident(schema)}.${ident(table)}`, [], true);return {...base,definition:{status:'actual',values:rows.map(row=>({ddl:Object.values(row)[1]}))}}}
      if(detailScope==='storage'){
        const supported = await statusCapability(connection, schema, signal, budget)
        if (supported.statusPermission) return {...base,storage:{status:'unavailable',reason:'当前账号无权读取表统计信息。'}}
        const viaShowStatus = async () => {
          const rows = await query(`SHOW TABLE STATUS FROM ${ident(schema)} LIKE ${likeLiteral(table)}`, [], true)
          return {...base,storage:{status:'actual',values:rows.map(row=>({ENGINE:row.Engine,DATA_LENGTH:row.Data_length,INDEX_LENGTH:row.Index_length}))}}
        }
        if (supported.showStatus) return await viaShowStatus()
        // SHOW TABLE STATUS 不可用：只有字典还可用时才回退；否则如实标为未知。
        if (!supported.dictionary) return {...base,storage:{status:'unavailable',reason:'该数据库不支持 SHOW TABLE STATUS，统计保持未知。'}}
        try {
          return {...base,storage:{status:'actual',values:await query('SELECT ENGINE,DATA_LENGTH,INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?',[schema,table], true)}}
        } catch (error) {
          checkCatalogAbort(signal)
          const kind = catalogError(error)
          if (kind === 'fatal') throw error
          if (kind === 'permission') return {...base,storage:{status:'unavailable',reason:'当前账号无权读取表统计信息。'}}
          if (isDictionaryUnavailableError(error)) supported.dictionary = false
          return {...base,storage:{status:'unavailable',reason:'该数据库不支持 SHOW TABLE STATUS，统计保持未知。'}}
        }
      }
      return {...base,storage:{status:'unavailable',reason:'可选详情读取失败。'}}
    }catch(error){
      checkCatalogAbort(signal)
      if(error?.code==='METADATA_BUDGET')return unavailable('可选详情读取预算已用完。')
      if(['ER_TABLEACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR','ER_NO_SUCH_TABLE'].includes(error?.code))return unavailable('当前账号无权读取或对象不可用。')
      throw error
    }
  }
  if (input.kind === 'schemas') {
    const request = statement(input)
    const mapped = (await query(request.sql, request.params)).map(row => ({ name: databaseName(row) })).filter(row => row.name)
    return { ...pageRows(mapped, offset, search, row => String(row.name || '')), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'SHOW DATABASES · 当前账号可见库名' }
  }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const schemas = [...new Set(input.schemas.map(boundedName))]
    if (!schemas.length) throw new Error('请提供至少一个 schema。')
    const request = statement({ ...input, kind: 'tables', schemas })
    let rows
    try {
      rows = (await query(request.sql, request.params)).map(row => tableRow({
        schema: String(row.schema ?? row.TABLE_SCHEMA ?? ''),
        name: String(row.name ?? row.TABLE_NAME ?? ''),
        kind: String(row.kind ?? row.TABLE_TYPE ?? ''),
        comment: String(row.comment ?? row.TABLE_COMMENT ?? ''),
      })).filter(row => row.name && row.schema)
    } catch (error) {
      checkCatalogAbort(signal)
      const kind = catalogError(error)
      if (kind === 'fatal' || kind === 'permission') throw error
      if (error?.code === 'BATCH_UNSUPPORTED' || isUnsupportedShowError(error) || isDictionaryUnavailableError(error)) {
        return { batchUnsupported: true, collectedAt, source: 'information_schema.TABLES · 批量不可用' }
      }
      throw error
    }
    return {
      ...limitedPageRows(rows),
      collectedAt,
      estimated: true,
      sql: request.sql,
      params: request.params,
      source: 'information_schema.TABLES · 批量按组查询',
    }
  }
  if (input.kind === 'tables') {
    const schema = boundedName(input.schema)
    let snapshot = tableLists.read(connection, schema, { refresh: input.refresh })
    if (!snapshot) {
      const supported = await capability(connection, schema, signal, input.refresh, budget)
      const probed = supported.showTables ? takeTableSnapshot(supported, schema) : undefined
      const request = statement({ ...input, showTables: supported.showTables })
      const rows = (probed?.rows ?? (await query(request.sql, request.params))).map(tableRow).filter(row => row.name)
      checkCatalogAbort(signal)
      collectedAt = new Date().toISOString()
      snapshot = {
        rows: rows.map(row => ({ ...row, collectedAt })),
        collectedAt,
        sql: probed?.sql ?? request.sql,
        params: request.params,
        source: supported.showTables ? 'SHOW FULL TABLES · 能力探测主路径' : 'information_schema.TABLES · SHOW 不可用回退',
      }
      tableLists.write(connection, schema, snapshot)
    }
    return { ...pageRows(snapshot.rows, offset, search, row => row.name), collectedAt: snapshot.collectedAt, estimated: true, sql: snapshot.sql, params: snapshot.params, source: snapshot.source }
  }
  if (input.kind === 'schema') {
    const schema = boundedName(input.schema)
    const supported = await capability(connection, schema, signal, input.refresh, budget)
    const probed = supported.showTables ? takeTableSnapshot(supported, schema) : undefined
    const request = statement({ ...input, showTables: supported.showTables })
    const rows = probed?.rows ?? (await query(request.sql, request.params))
    // SHOW FULL TABLES 只能给出对象数，体积列保持 null（UI 显示“未知”而不是 0）。
    const summary = supported.showTables ? { objects: rows.length, dataBytes: null, indexBytes: null } : rows[0]
    return { collectedAt, sql: probed?.sql ?? request.sql, params: request.params, source: supported.showTables ? 'SHOW FULL TABLES · 能力探测主路径' : 'information_schema.TABLES · SHOW 不可用回退', estimated: true, summary }
  }
  const request = statement(input)
  if (input.kind === 'indexes') {
    const values = normalizeIndexes(await query(request.sql, request.params))
    return { indexes: { status: 'actual', values }, collectedAt, sql: request.sql, params: request.params, source: 'SHOW INDEX' }
  }
  const columns = (await query(request.sql, request.params)).map(column => ({
    ...columnRow(column), precision: numberish(column.precision), scale: numberish(column.scale), length: numberish(column.length),
  }))
  const primaryKeys = resolvePrimaryKeys('mysql', { columns })
  return { columns, indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys, collectedAt, sql: request.sql, params: request.params, source: 'SHOW FULL COLUMNS', truncated: columns.length > 500 }
}
