import React from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { ExplorerNode } from '../../shared/explorer.ts'
import { KafkaCatalogList } from './catalog-list.tsx'

export type KafkaObjectCategory = 'topics' | 'groups'

/**
 * 连接「对象」页签里的 Kafka 列表：Topic 与消费组按分类切换，
 * 双击 Topic / 消费组都由上层打开独立详情页签。
 */
export function KafkaObjectList({ bridge, connection, category, refreshToken = 0, active = true, selectedName, onCategory, onOpenTopic, onOpenGroup, onUse }: {
  bridge: WorkspaceBridge
  connection: Connection
  category: KafkaObjectCategory
  refreshToken?: number
  active?: boolean
  selectedName?: string
  onCategory(category: KafkaObjectCategory): void
  onOpenTopic(topic: string): void
  onOpenGroup(group: string): void
  onUse?(text: string): void
}): React.ReactElement {
  const selectedRef = selectedName
    ? `${category === 'topics' ? 'topic' : 'group'}:${encodeURIComponent(selectedName)}`
    : undefined
  const open = (node: ExplorerNode) => {
    if (category === 'topics') onOpenTopic(node.title)
    else onOpenGroup(node.title)
  }
  return <div className="db-object-home db-kfk-root">
    <KafkaCatalogList bridge={bridge} connection={connection} mode={category} refreshToken={refreshToken} active={active}
      onOpen={open} selectedRef={selectedRef} onCategory={onCategory} onUse={onUse}
      tabs={[{ id: 'topics', label: 'Topic' }, { id: 'groups', label: '消费组' }]}/>
  </div>
}
