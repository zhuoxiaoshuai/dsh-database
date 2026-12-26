import { useEffect, useMemo, useState } from 'react'
import type { Connection, Result } from '../../shared/workbench.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import { useTabVisible } from '../workspace/tab-host.tsx'

export type ResultCatalog = { connection: Connection; cache: SchemaCache }

export function useResultColumns(result: Result, catalog?: ResultCatalog, object?: { schema: string; table: string }) {
  const source = result.sqlSource
  const visible = useTabVisible()
  const [revision, update] = useState(0)
  const cache = catalog?.cache
  const connection = catalog?.connection
  const origins = useMemo(() => object
    ? result.columns.map(column => ({ ...object, column }))
    : source?.columns || [], [result.columns, source, object?.schema, object?.table])
  const target = source?.singleTable
  useEffect(() => {
    if (!visible || !cache || !connection?.live || (source && source.dialect !== connection.dialect) || !origins.length) return
    const controller = new AbortController()
    const unsubscribe = cache.subscribe(() => update(value => value + 1))
    const tables = new Map<string, { schema: string; table: string }>()
    for (const origin of origins) {
      if (origin) tables.set(JSON.stringify([origin.schema, origin.table]), origin)
    }
    const options = { signal: controller.signal, background: true, batched: true }
    for (const { schema, table } of [...tables.values()].slice(0, 4)) {
      if (!cache.columnsSnapshot(connection, schema, table)?.columns) {
        void cache.loadColumns(connection, schema, table, options).catch(() => {})
      }
    }
    if (!object && target && !cache.tablesSnapshot(connection, target.schema)) {
      void cache.loadTables(connection, target.schema, options).catch(() => {})
    }
    return () => { unsubscribe(); controller.abort() }
  }, [visible, cache, connection?.id, connection?.generation, connection?.live, origins, source?.dialect, target, object?.table])

  return useMemo(() => {
    const usable = !!cache && !!connection && !(source && source.dialect !== connection.dialect)
    const fields = usable
      ? origins.map(origin => origin && cache.columnsSnapshot(connection, origin.schema, origin.table)?.columns?.find(field => field.name === origin.column))
      : []
    const names = origins.map(origin => origin?.column || '')
    const known = usable && target ? cache.tablesSnapshot(connection, target.schema)?.find(item => item.name === target.table) : undefined
    // 拼 INSERT / UPDATE 只需要「每列来自同一张真实表 + 原始字段名唯一」，与表结构缓存无关：
    // 缓存只是用来否决视图等不可插入对象，缓存还没加载（冷启动、schema 没展开）不能当成不可用，
    // 否则右键复制会一律报「无法确认单一基础表及原始字段」。
    const insert = usable && target
      && origins.length > 0 && origins.length === result.columns.length
      && origins.every(origin => origin && origin.schema === target.schema && origin.table === target.table)
      && names.every(Boolean) && names.length === new Set(names).size
      && (!known || /^(BASE TABLE|TABLE)$/i.test(String(known.record.kind)))
      ? { ...target, columns: names } : undefined
    const comments = fields.map(field => typeof field?.comment === 'string' ? field.comment.trim() : undefined)
    return {
      comments,
      fields: fields.map(field => field ? {
        ...(typeof field.name === 'string' ? { name: field.name } : {}),
        ...(typeof field.type === 'string' ? { type: field.type } : {}),
        ...(typeof field.nullable === 'boolean' ? { nullable: field.nullable } : {}),
        ...(typeof field.key === 'string' ? { key: field.key } : {}),
        ...(typeof field.comment === 'string' ? { comment: field.comment.trim() } : {}),
        ...(typeof field.sensitive === 'boolean' ? { sensitive: field.sensitive } : {}),
      } : undefined),
      types: fields.map(field => String(field?.type || '')),
      insert,
    }
  }, [cache, connection, origins, source, target, result.columns.length, revision, visible])
}
