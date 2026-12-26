import { parseConfigDocuments, configFormatFromName } from '../../../shared/config-import.ts'
import { ensureActive } from './request-cancel.mjs'

const MAX_DATA_IDS = 200
const LIST_PAGE_SIZE = 100
const MAX_DOCUMENT_BYTES = 1024 * 1024
const SCAN_TIMEOUT_MS = 60_000

const invalid = message => Object.assign(new Error(message), { code: 'invalid' })

function bump(reasons, reason) {
  reasons[reason] = (reasons[reason] || 0) + 1
}

function validScope(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f]/.test(value)
}

function normalizeTargets(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('配置识别参数无效。')
  if (typeof input.namespaceId !== 'string') throw invalid('请明确提供 Namespace。')
  if (!Array.isArray(input.targets) || !input.targets.length) throw invalid('请选择要识别的配置。')
  let requested = 0
  const groups = new Map()
  for (const target of input.targets) {
    if (!target || typeof target !== 'object' || Array.isArray(target)) throw invalid('配置识别范围无效。')
    if (!validScope(target.group)) throw invalid('请明确提供 Group。')
    const entry = groups.get(target.group) || { dataIds: undefined, scan: false }
    if (target.dataIds === undefined) {
      entry.scan = true
      entry.dataIds = undefined
    } else {
      if (!Array.isArray(target.dataIds)) throw invalid('Data ID 列表无效。')
      const ids = entry.dataIds ? [...entry.dataIds] : []
      for (const dataId of target.dataIds) {
        if (!validScope(dataId)) throw invalid('Data ID 无效。')
        requested += 1
        if (!ids.includes(dataId)) ids.push(dataId)
      }
      if (!entry.scan) entry.dataIds = ids
    }
    groups.set(target.group, entry)
  }
  if (requested > MAX_DATA_IDS) throw invalid(`单次最多读取 ${MAX_DATA_IDS} 个 Data ID。`)
  return [...groups].map(([group, entry]) => ({ group, ...(entry.scan ? {} : { dataIds: entry.dataIds || [] }) }))
}

export async function previewConfigDatasources({
  namespaceId, targets, configs, now = Date.now, signal,
  maxDataIds = MAX_DATA_IDS, listPageSize = LIST_PAGE_SIZE,
  maxDocumentBytes = MAX_DOCUMENT_BYTES, timeoutMs = SCAN_TIMEOUT_MS,
} = {}) {
  if (!configs || typeof configs.list !== 'function' || typeof configs.read !== 'function') throw invalid('Nacos 配置读取服务不可用。')
  const plans = normalizeTargets({ namespaceId, targets })
  const deadline = now() + timeoutMs
  const reasons = {}
  const documentIssues = []
  const tasks = []
  const seen = new Set()
  let truncated = false

  const addTask = (group, dataId) => {
    const key = `${group}\0${dataId}`
    if (seen.has(key)) return false
    if (tasks.length >= maxDataIds) { truncated = true; return false }
    seen.add(key)
    tasks.push({ group, dataId })
    return true
  }

  for (const plan of plans) {
    if (plan.dataIds !== undefined) {
      for (const dataId of plan.dataIds) addTask(plan.group, dataId)
      continue
    }
    let pageNo = 1
    let listed = 0
    let knownTotal
    while (tasks.length < maxDataIds) {
      ensureActive(signal)
      if (now() >= deadline) { truncated = true; break }
      const page = await configs.list({ namespaceId, group: plan.group, pageNo, pageSize: listPageSize }, signal)
      const rows = Array.isArray(page?.items) ? page.items : []
      if (!rows.length) break
      for (const row of rows) {
        if (typeof row?.group === 'string' && row.group !== plan.group) continue
        const dataId = row?.dataId
        if (typeof dataId !== 'string' || !dataId) continue
        listed += 1
        if (!addTask(plan.group, dataId)) {
          if (tasks.length >= maxDataIds) { truncated = true; break }
        }
      }
      if (Number.isFinite(Number(page?.total))) knownTotal = Number(page.total)
      if (knownTotal !== undefined && listed >= knownTotal) break
      if (rows.length < listPageSize) break
      pageNo += 1
    }
    if (knownTotal !== undefined && listed < knownTotal) truncated = true
    if (truncated) break
  }

  const documents = []
  let scanned = 0
  for (const task of tasks) {
    ensureActive(signal)
    if (now() >= deadline) { truncated = true; break }
    let document
    try {
      document = await configs.read({ namespaceId, group: task.group, dataId: task.dataId }, signal)
    } catch (error) {
      if (error?.code === 'cancelled') throw error
      bump(reasons, 'read-failed')
      documentIssues.push({ source: 'nacos', sourceLabel: task.dataId, message: '配置读取失败，已跳过。' })
      continue
    }
    if (typeof document?.content !== 'string' || !document.content) {
      bump(reasons, 'no-content')
      documentIssues.push({ source: 'nacos', sourceLabel: task.dataId, message: '配置内容为空。' })
      continue
    }
    if (Buffer.byteLength(document.content, 'utf8') > maxDocumentBytes) {
      bump(reasons, 'document-too-large')
      documentIssues.push({ source: 'nacos', sourceLabel: task.dataId, message: '配置超过 1 MiB，已跳过。' })
      continue
    }
    scanned += 1
    const format = configFormatFromName(task.dataId, typeof document.type === 'string' ? document.type : undefined)
    documents.push({
      source: 'nacos',
      sourceLabel: task.dataId,
      content: document.content,
      ...(format ? { format } : {}),
      namespaceId,
      group: task.group,
      dataId: task.dataId,
    })
  }

  const parsed = documents.length ? parseConfigDocuments(documents) : { candidates: [], skipped: { count: 0, reasons: {} }, documentIssues: [] }
  for (const [reason, count] of Object.entries(parsed.skipped.reasons)) reasons[reason] = (reasons[reason] || 0) + count
  documentIssues.push(...parsed.documentIssues)
  const skippedCount = Object.values(reasons).reduce((sum, count) => sum + count, 0)
  return { candidates: parsed.candidates, scanned, truncated, skipped: { count: skippedCount, reasons }, documentIssues }
}