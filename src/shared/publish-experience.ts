import type { WorkspaceBridge } from './workbench.ts'

export type SaveExperienceOutcome = { id: string; merged: boolean; title: string; version: number }

export async function publishExperienceFromSql(
  bridge: WorkspaceBridge,
  input: { sql: string; dialect: string; connectionId: string; schema?: string; title: string; titleSource?: 'auto' | 'user' },
): Promise<SaveExperienceOutcome> {
  const saved = await bridge.templates!('template-publish', {
    sql: input.sql,
    dialect: input.dialect,
    connectionId: input.connectionId,
    // 归属到保存时所在的库；缺省则条目落进「未归属」。
    schema: input.schema || undefined,
    title: input.title,
    titleSource: input.titleSource,
    publishAction: 'fromSql',
  }) as { id: string; merged?: boolean; title?: string; version?: number }
  return { id: saved.id, merged: !!saved.merged, title: saved.title || input.title, version: typeof saved.version === 'number' ? saved.version : 1 }
}
