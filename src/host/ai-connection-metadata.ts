/**
 * 连接元数据：把「这个连接默认用哪个 schema」从模型手里收回来。
 *
 * 背景（2026-12-14 第一轮实测）：MySQL 连接未声明默认库时，db_list/db_execute 直接回
 * SCHEMA_REQUIRED，模型只能先列 schema 再重试；六条失败用例里这条报错出现 7 次。
 * 这些信息插件本来就能自己拿到，不应该让模型补。
 *
 * 解析优先级（与 docs/ai-execution-efficiency-plan.md §2.2 一致）：
 *   显式 schema → 连接设置/方言默认 → 唯一可见 schema → 无。
 * 多 schema 时**绝不取第一个**：批量搜索由调用方遍历，单对象操作要求显式给 schema。
 */
import type { Connection } from '../shared/workbench.ts'
import type { ConnectionRef } from './connection-view.ts'
import { resolveAiExecutionTarget } from './ai-tools.ts'

export type SchemaSource = 'explicit' | 'connection' | 'single' | 'none'

export interface SchemaResolution {
  /** 可直接下发的 schema；空串表示无法确定。 */
  schema: string
  source: SchemaSource
  /** 目录里可见的 schema（只有实际读过目录才有值）。 */
  schemas: string[]
  /** 本次是否真的读了目录（缓存命中不算）。 */
  fetched: boolean
  /** 目录读取失败的原因；失败时 schema 一定为空。 */
  error?: string
}

export interface MetadataContext {
  session: string
  signal?: AbortSignal
  callId?: string
  rootCallId?: string
}

/** 只暴露目录读取这一个动作：schema 列表来自 catalog，不额外查业务库。 */
export interface MetadataCatalogPort {
  executeCatalogTool(
    owner: string,
    id: string,
    generation: unknown,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    callId?: string,
    rootCallId?: string,
  ): Promise<Record<string, unknown>>
}

interface CacheEntry {
  names: string[]
  at: number
}

const DEFAULT_TTL_MS = 60_000

/** 目录里的系统 schema：只对「批量搜索」隐藏，db_list(kind=schemas) 仍然照常展示。
 * MySQL 账号通常无权读 performance_schema，混进 fanout 会让整条连接直接失败（2026-12-15 实测）。 */
const SYSTEM_SCHEMA = /^(information_schema|mysql|performance_schema|sys|sysaux|system|pg_catalog|pg_toast)$/i

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function namesOf(record: Record<string, unknown>): string[] {
  const items = Array.isArray(record.items) ? record.items : []
  const names: string[] = []
  for (const item of items) {
    const name = item !== null && typeof item === 'object' ? (item as { name?: unknown }).name : undefined
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (trimmed && !SYSTEM_SCHEMA.test(trimmed) && !names.includes(trimmed)) names.push(trimmed)
  }
  return names
}

/**
 * 每个插件实例一份缓存：按 connectionId + generation 失效，TTL 60s。
 * 缓存的是「可见 schema 列表」，不是「默认 schema」——默认 schema 仍按连接设置现算，
 * 避免连接设置被用户改动后仍用旧值。
 */
export function createConnectionMetadata(port: MetadataCatalogPort, ttlMs = DEFAULT_TTL_MS) {
  const cache = new Map<string, CacheEntry>()

  const keyOf = (connection: ConnectionRef): string => `${connection.id}:${connection.generation ?? ''}`

  const schemasOf = async (
    connection: ConnectionRef,
    ctx: MetadataContext,
    refresh = false,
  ): Promise<{ ok: true; names: string[] } | { ok: false; error: string }> => {
    const key = keyOf(connection)
    const hit = cache.get(key)
    if (!refresh && hit !== undefined && Date.now() - hit.at < ttlMs) {
      return { ok: true, names: [...hit.names] }
    }
    try {
      const record = await port.executeCatalogTool(
        ctx.session,
        connection.id,
        connection.generation,
        { kind: 'schemas', ...(refresh ? { refresh: true } : {}) },
        ctx.signal,
        ctx.callId,
        ctx.rootCallId,
      )
      if (record.ok === false) return { ok: false, error: messageOf(record.message ?? record.error ?? '目录读取失败。') }
      const names = namesOf(record)
      cache.set(key, { names, at: Date.now() })
      return { ok: true, names }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  const invalidate = (connectionId?: string): void => {
    if (connectionId === undefined) { cache.clear(); return }
    for (const key of [...cache.keys()]) if (key.startsWith(`${connectionId}:`)) cache.delete(key)
  }

  /**
   * 解析可下发的 schema。
   *
   * `requested` 由调用方显式给出时一律信任（与 executionTargetSchema 的既有语义一致）；
   * 没有显式值时先看连接设置/方言默认，再去目录里找唯一 schema。
   */
  const resolve = async (
    view: Connection,
    connection: ConnectionRef,
    ctx: MetadataContext,
    requested?: string,
    options: { refresh?: boolean } = {},
  ): Promise<SchemaResolution> => {
    const declared = resolveAiExecutionTarget(view, requested)
    if (declared.schema) {
      const source: SchemaSource = declared.schemaSource === 'explicit'
        ? 'explicit'
        : declared.schemaSource === 'legacy-required' ? 'none' : 'connection'
      if (source === 'none') return { schema: '', source, schemas: [], fetched: false }
      return { schema: declared.schema, source, schemas: [], fetched: false }
    }
    const listed = await schemasOf(connection, ctx, options.refresh === true)
    if (!listed.ok) return { schema: '', source: 'none', schemas: [], fetched: true, error: listed.error }
    if (listed.names.length === 1) {
      return { schema: listed.names[0], source: 'single', schemas: listed.names, fetched: true }
    }
    return { schema: '', source: 'none', schemas: listed.names, fetched: true }
  }

  return { schemasOf, resolve, invalidate }
}

export type ConnectionMetadata = ReturnType<typeof createConnectionMetadata>