import { SaveExperienceDialog } from '../save-experience-dialog.tsx'
import { publishExperienceFromSql } from '../../shared/publish-experience.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { useSqlTabKnowledge } from './use-sql-tab-knowledge.ts'

/** 保存弹窗：预览/相似/另存逻辑已在 hook 中，这里只负责一次提交。 */
export function SqlTabSaveDialog({ knowledge, sql, bridge, connection, schema, onSavedExperience, onBound, onTitle, onCompareMerge, onOpenSimilar }: {
  knowledge: ReturnType<typeof useSqlTabKnowledge>
  sql: string
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  onSavedExperience(): void
  onBound?(binding: { entryId: string; version: number; title: string }): void
  onTitle?(title: string): void
  onCompareMerge?(templateId: string, similarId: string): void
  onOpenSimilar?(templateId: string): void
}): React.ReactElement {
  const acceptCreated = (savedTitle: string) => {
    knowledge.lastSavedSql.current = sql
    knowledge.setTitle(savedTitle)
    knowledge.setSavedTitle(savedTitle)
    knowledge.setDirty(false)
    knowledge.setSaveSuccess('')
    onTitle?.(savedTitle)
  }
  return <SaveExperienceDialog
    open={knowledge.saveOpen}
    busy={knowledge.saveBusy || knowledge.saveNameLoading}
    error={knowledge.saveError}
    success={knowledge.saveSuccess}
    defaultName={knowledge.saveDefaultName}
    nameHint={knowledge.saveNameHint}
    parseHint={knowledge.saveParseHint}
    similar={knowledge.saveSimilar}
    onCancel={() => { knowledge.setSaveOpen(false); knowledge.setSaveError(''); knowledge.setSaveSuccess('') }}
    onCompareMerge={similarId => {
      if (!sql.trim() || knowledge.saveBusy) return
      knowledge.setSaveBusy(true); knowledge.setSaveError(''); knowledge.setSaveSuccess('')
      void bridge.templates!('knowledge-template-publish', {
        sql, dialect: connection.dialect, connectionId: connection.id, schema: schema || undefined,
        title: knowledge.saveDefaultName || '未命名',
        titleSource: knowledge.saveDefaultName ? 'auto' : 'user',
        publishAction: 'create',
      }).then(raw => {
        const saved = raw as { id: string; title?: string; version?: number }
        const savedTitle = saved.title || knowledge.saveDefaultName || '未命名'
        knowledge.setSaveBusy(false); knowledge.setSaveOpen(false)
        try {
          acceptCreated(savedTitle)
          onSavedExperience()
          onBound?.({ entryId: saved.id, version: saved.version ?? 1, title: savedTitle })
          onCompareMerge?.(saved.id, similarId)
        } catch { /* 跳转失败不影响已保存 */ }
      }).catch(e => { knowledge.setSaveBusy(false); knowledge.setSaveError(e instanceof Error ? e.message : '保存失败') })
    }}
    onOpenSimilar={id => { knowledge.setSaveOpen(false); onOpenSimilar?.(id) }}
    onConfirm={name => {
      knowledge.setSaveBusy(true); knowledge.setSaveError(''); knowledge.setSaveSuccess('')
      void publishExperienceFromSql(bridge, {
        sql, dialect: connection.dialect, connectionId: connection.id, schema: schema || undefined,
        title: name, titleSource: name === knowledge.saveDefaultName ? 'auto' : 'user',
      }).then(outcome => {
        acceptCreated(outcome.title)
        knowledge.setSaveOpen(false)
        try {
          onSavedExperience()
          onBound?.({ entryId: outcome.id, version: outcome.version, title: outcome.title })
        } catch { /* 绑定失败不影响已保存 */ }
      }).catch(e => knowledge.setSaveError(e instanceof Error ? e.message : '保存失败')).finally(() => knowledge.setSaveBusy(false))
    }}
  />
}
