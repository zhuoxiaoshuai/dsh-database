import { useEffect, useState } from 'react'
import type { ExplorerPage } from '../../shared/explorer.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { KafkaGroupSummary } from '../../shared/kafka-inspection.ts'

/**
 * 目录统计的唯一来源：消费组汇总只读一遍，同时产出两个方向的数字。
 * - 组维度：消费者数 / Topic 数 / 积压（组在全部 Topic 上的合计）
 * - Topic 维度：关联组数 / 积压（把各组 summary.topics 里的该 Topic 分项相加）
 *
 * 左树（KafkaCatalogTree）与右侧列表页（KafkaCatalogList）都从这里取，
 * 同一连接同一代次只扫一次；否则每处各扫 40 个组，组多时请求会翻几倍。
 */
const STAT_LIMIT = 40

export type KafkaGroupStat = { members: number | null; active: number | null; topics: number; lag: string | null; partial: boolean }
export type KafkaTopicStat = { groups: number; lag: string | null; partial: boolean }
export type KafkaCatalogStats = {
  groups: Record<string, KafkaGroupStat>
  topics: Record<string, KafkaTopicStat>
  /** 达到统计上限或有分页：Topic 侧的「N 组」只是下限，展示时带 + */
  partial: boolean
  ready: boolean
  busy: boolean
}
const EMPTY: KafkaCatalogStats = { groups: {}, topics: {}, partial: false, ready: false, busy: false }

const cache = new Map<string, KafkaCatalogStats>()
const inflight = new Map<string, Promise<KafkaCatalogStats>>()

function statKey(connection: Connection, refreshToken: number): string {
  return `${connection.id}\0${connection.generation || ''}\0${refreshToken}`
}

export async function collectKafkaCatalogStats(bridge: WorkspaceBridge, connection: Connection, refreshToken: number): Promise<KafkaCatalogStats> {
  const explorer = bridge.explorer
  if (!explorer) return { ...EMPTY, partial: true }
  const controller = new AbortController()
  try {
    const page = await explorer(connection, 'list', { parent: 'folder:groups' }, controller.signal) as ExplorerPage
    const names = (page.nodes || []).map(node => node.title)
    const ids = names.slice(0, STAT_LIMIT)
    const groups: Record<string, KafkaGroupStat> = Object.create(null)
    const topicAcc: Record<string, { groups: number; lag: bigint | null; partial: boolean }> = Object.create(null)
    let index = 0
    let failed = 0
    const worker = async () => {
      while (index < ids.length && !controller.signal.aborted) {
        const groupId = ids[index++]
        try {
          const summary = await explorer(connection, 'read', { ref: `group-summary:${encodeURIComponent(groupId)}`, refresh: refreshToken > 0 }, controller.signal) as KafkaGroupSummary
          if (controller.signal.aborted) return
          const complete = summary.complete !== false
          groups[groupId] = {
            members: summary.memberCount ?? null,
            active: summary.activeMembers ?? null,
            topics: summary.topicCount,
            lag: summary.totalLag ?? summary.knownLag ?? null,
            partial: !complete || summary.totalLag == null,
          }
          for (const item of summary.topics || []) {
            const row = topicAcc[item.topic] || { groups: 0, lag: null as bigint | null, partial: false }
            const value = item.totalLag ?? item.knownLag
            let add = 0n
            if (value != null) { try { add = BigInt(value) } catch { row.partial = true } }
            topicAcc[item.topic] = {
              groups: row.groups + 1,
              lag: (row.lag ?? 0n) + add,
              partial: row.partial || item.complete === false || value == null,
            }
          }
        } catch { failed++ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker))
    const topics: Record<string, KafkaTopicStat> = Object.create(null)
    for (const [topic, row] of Object.entries(topicAcc)) {
      topics[topic] = { groups: row.groups, lag: row.lag?.toString() ?? null, partial: row.partial || failed > 0 }
    }
    return { groups, topics, partial: failed > 0 || names.length > STAT_LIMIT || !!page.nextCursor, ready: true, busy: false }
  } catch {
    return { ...EMPTY, partial: true }
  }
}

/** 连接代次或刷新令牌变化才重新扫描；enabled=false 时不发起（左树未展开时省掉）。 */
export function useKafkaCatalogStats(bridge: WorkspaceBridge, connection: Connection, refreshToken = 0, enabled = true, retryToken = 0): KafkaCatalogStats {
  const key = statKey(connection, refreshToken) + `\0${retryToken}`
  const [state, setState] = useState<{ key: string; stats: KafkaCatalogStats }>(() => ({ key, stats: cache.get(key) ?? EMPTY }))
  const canLoad = !!(enabled && connection.live && bridge.explorer)
  // key 切换必须同步切断上一代指标；不能等 effect 或上一请求结束。
  const stats = state.key === key ? state.stats : cache.get(key) ?? { ...EMPTY, busy: canLoad }
  useEffect(() => {
    if (state.key === key) return
    setState({ key, stats })
  }, [state.key, key, stats])
  useEffect(() => {
    if (!canLoad) return
    const hit = cache.get(key)
    if (hit) { setState({ key, stats: hit }); return }
    let alive = true
    setState({ key, stats: { ...EMPTY, busy: true } })
    let run = inflight.get(key)
    if (!run) {
      run = collectKafkaCatalogStats(bridge, connection, refreshToken).then(value => {
        // 失败只保留在当前 key 的错误态；刷新必须能重新扫描。
        if (value.ready) {
          cache.set(key, value)
          if (cache.size > 8) { const oldest = cache.keys().next().value; if (oldest !== undefined) cache.delete(oldest) }
        }
        inflight.delete(key)
        return value
      })
      inflight.set(key, run)
    }
    void run.then(value => { if (alive) setState({ key, stats: value }) })
    return () => { alive = false }
  }, [bridge, key, connection.id, connection.generation, connection.live, refreshToken, enabled, retryToken, canLoad])
  return stats
}

