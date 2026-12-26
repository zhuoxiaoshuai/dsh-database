import type { SqlDataSourceId } from '../../shared/data-sources/types.ts'
import type { KnowledgeProvider, SqlKnowledgePort } from '../knowledge-provider.ts'
import { parseArchiveGuard, parseArchiveTargets } from '../knowledge-archive-guard.ts'

export function sqlKnowledgeProvider(id: SqlDataSourceId): KnowledgeProvider<SqlDataSourceId, SqlKnowledgePort> {
  return {
    id,
    dispatch(store, connectionId, body) {
      if (typeof body.action === 'string' && body.action.startsWith('knowledge-')) throw new Error('请提供当前 Redis 连接。')
      if (typeof body.action !== 'string' || !body.action.startsWith('template-')) throw new Error('不支持此模板操作。')
      if (body.dialect !== undefined && body.dialect !== id) throw new Error('数据源与连接不匹配。')
      if (body.action === 'template-publish' && ['newVersion', 'variant', 'mergeMeta', 'useExisting'].includes(String(body.publishAction))) {
        const item = store.get(String(body.targetId || ''))
        if (!item || item.connectionId !== connectionId) throw new Error('模板不属于此连接。')
        if (item.dialect !== id) throw new Error('数据源与目标模板不匹配。')
      }
      if (body.action === 'template-get' || body.action === 'template-archive' || body.action === 'template-annotate' || body.action === 'template-rename') {
        const item = store.get(String(body.id || ''))
        if (!item || item.connectionId !== connectionId) throw new Error('模板不属于此连接。')
      }
      if (body.action === 'template-archive-duplicates') {
        parseArchiveTargets(body.guards, [String(body.keepId || ''), ...(Array.isArray(body.ids) ? body.ids as string[] : [])])
        const item = store.get(String(body.keepId || ''))
        if (!item || item.connectionId !== connectionId) throw new Error('模板不属于此连接。')
      }
      if (body.action === 'template-merge' || body.action === 'template-merge-preview') {
        const item = store.get(String(body.targetId || ''))
        if (!item || item.connectionId !== connectionId) throw new Error('模板不属于此连接。')
        if (item.dialect !== id) throw new Error('数据源与目标模板不匹配。')
      }
      if (body.action === 'template-unmerge') {
        const item = store.get(String(body.resultId || ''))
        if (!item || item.connectionId !== connectionId) throw new Error('模板不属于此连接。')
      }
      const action = String(body.action || '')
      const dialect = id
      if (action === 'template-search') {
        if (!connectionId) return { items: [] }
        return { items: store.searchSummaries(String(body.query || ''), dialect, connectionId) }
      }
      if (action === 'template-get' && typeof body.id === 'string') {
        const item = store.get(body.id, true, body.latest === true)
        if (!item) throw new Error('模板不存在、未发布或已归档。')
        return item
      }
      if (action === 'template-merge-sources') {
        if (typeof body.resultId !== 'string' || !body.resultId.trim()) throw new Error('请提供 resultId。')
        return { sources: store.mergeSourceRows(body.resultId.trim(), connectionId) }
      }
      if (action === 'template-preview') {
        if (typeof body.sql !== 'string') throw new Error('请提供 SQL。')
        return store.preview(body.sql, dialect, connectionId, typeof body.schema === 'string' && body.schema.trim() ? body.schema.trim() : undefined)
      }
      if (action === 'template-archive' && typeof body.id === 'string') {
        const guard = parseArchiveGuard(body.archiveGuard)
        // 默认先恢复合并来源再归档结果；只有页面显式勾选“不恢复来源”才传 orphan。
        return store.archiveForConnection(connectionId, dialect, body.id, guard, { orphan: body.orphan === true })
      }
      if (action === 'template-merge-preview') {
        if (typeof body.targetId !== 'string' || !body.targetId.trim()) throw new Error('请提供 targetId。')
        const sourceIds = Array.isArray(body.sourceIds) ? body.sourceIds.filter((item): item is string => typeof item === 'string' && !!item.trim()) : []
        return store.mergePreview({ targetId: body.targetId.trim(), sourceIds, connectionId, dialect })
      }
      if (action === 'template-merge') {
        if (typeof body.targetId !== 'string' || !body.targetId.trim()) throw new Error('请提供 targetId。')
        const sourceIds = Array.isArray(body.sourceIds) ? body.sourceIds.filter((item): item is string => typeof item === 'string' && !!item.trim()) : []
        return store.merge({
          targetId: body.targetId.trim(),
          sourceIds,
          sql: String(body.sql || ''),
          connectionId,
          dialect,
          title: typeof body.title === 'string' ? body.title : undefined,
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          tags: Array.isArray(body.tags) ? body.tags.filter((item): item is string => typeof item === 'string') : undefined,
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
          guards: body.guards,
          keepTarget: body.keepTarget === true,
        })
      }
      if (action === 'template-unmerge') {
        if (typeof body.resultId !== 'string' || !body.resultId.trim()) throw new Error('请提供 resultId。')
        return store.unmerge(body.resultId.trim(), body.archiveGuard)
      }
      if (action === 'template-tidy-get' || action === 'template-tidy-apply' || action === 'template-tidy-reject') {
        if (!connectionId) throw new Error('请提供 connectionId。')
        if (action === 'template-tidy-get') return { tidy: store.getTidy(connectionId) ?? null }
        const ids = Array.isArray(body.ids) ? body.ids.filter((item): item is string => typeof item === 'string') : undefined
        const batchId = typeof body.batchId === 'string' ? body.batchId : ''
        if (action === 'template-tidy-reject') return store.rejectTidy(connectionId, batchId, ids)
        return store.applyTidy(connectionId, batchId, ids)
      }
      if (action === 'template-cluster') {
        if (!connectionId) return { groups: [] }
        return { groups: store.clusterPublished(connectionId, dialect) }
      }
      if (action === 'template-annotate') {
        if (!connectionId) throw new Error('请提供 connectionId。')
        if (typeof body.id !== 'string' || !body.id.trim()) throw new Error('请提供 id。')
        if (typeof body.sql !== 'string' || !body.sql.trim()) throw new Error('请提供 SQL。')
        if (typeof body.title !== 'string' || !body.title.trim()) throw new Error('请提供标题。')
        return store.annotateSql({
          id: body.id,
          connectionId,
          sql: body.sql,
          title: body.title,
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          tags: Array.isArray(body.tags) ? body.tags as string[] : undefined,
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
        })
      }
      if (action === 'template-rename') {
        if (!connectionId) throw new Error('请提供 connectionId。')
        if (typeof body.id !== 'string' || !body.id.trim()) throw new Error('请提供 id。')
        if (typeof body.title !== 'string' || !body.title.trim()) throw new Error('请提供标题。')
        return store.renameTemplate({ id: body.id, connectionId, dialect, title: body.title })
      }
      if (action === 'template-archive-duplicates') {
        if (!connectionId) throw new Error('请提供 connectionId。')
        if (typeof body.keepId !== 'string' || !body.keepId.trim()) throw new Error('请提供 keepId。')
        return store.archiveDuplicates(connectionId, body.keepId.trim(), Array.isArray(body.ids) ? body.ids as string[] : [], dialect, body.guards)
      }
      if (action === 'template-publish') {
        const publishAction = body.publishAction
        if (!connectionId) throw new Error('请提供 connectionId。')
        if (publishAction === 'fromSql') {
          return store.publishFromSql({
            sql: String(body.sql || ''),
            dialect,
            connectionId,
            schema: typeof body.schema === 'string' ? body.schema : undefined,
            title: typeof body.title === 'string' ? body.title : '',
            titleSource: body.titleSource === 'auto' || body.titleSource === 'user' ? body.titleSource : undefined,
            summary: typeof body.summary === 'string' ? body.summary : undefined,
            tags: Array.isArray(body.tags) ? body.tags as string[] : undefined,
          })
        }
        return store.publishReceipt({
          sql: String(body.sql || ''),
          dialect,
          connectionId,
          schema: typeof body.schema === 'string' ? body.schema : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
          summary: typeof body.summary === 'string' ? body.summary : undefined,
          tags: Array.isArray(body.tags) ? body.tags as string[] : undefined,
          action: publishAction === 'newVersion' || publishAction === 'variant' || publishAction === 'mergeMeta' || publishAction === 'useExisting' ? publishAction : 'create',
          targetId: typeof body.targetId === 'string' ? body.targetId : undefined,
          expectedVersion: typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined,
          expectedSnapshot: body.expectedSnapshot,
          variant: typeof body.variant === 'string' ? body.variant : undefined,
        })
      }
      throw new Error('不支持此模板操作。')

    },
  }
}
