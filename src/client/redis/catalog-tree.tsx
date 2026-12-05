import React, { useState } from 'react'
import { SolidDatabase, SolidQueryGroup } from '../workspace/tree/solid-icons.tsx'
import { TreeBranch } from '../workspace/tree/tree-branch.tsx'
import { visibleCatalogChildren } from '../../shared/workbench.ts'
import { redisDatabaseIds, redisDatabaseLabel, redisQueryRoot, redisRootDatabase } from '../../shared/data-sources/redis.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'

/**
 * 连接树里的 Redis 目录：库节点下只挂「查询」，不展开 Key。
 * 点库显示对象概览；点「查询」切到已保存查询。Key 仍在右侧概览与命令台里看。
 */
export function RedisCatalogTree({ connection, onSelect, selectedId }: {
  bridge: WorkspaceBridge
  connection: Connection
  onSelect?(id: string): void
  selectedId?: string
}): React.ReactElement {
  const [open, setOpen] = useState<string[]>([])
  const selectedDatabase = redisRootDatabase(selectedId || '')
  const roots = redisDatabaseIds(connection).map(id => {
    const count = connection.databaseKeyCounts?.[id]
    return { id, label: count === undefined ? redisDatabaseLabel(id) : `${redisDatabaseLabel(id)} · ${count}` }
  })
  const visible = visibleCatalogChildren(roots, connection.workbench?.visibleSchemas, { currentId: selectedDatabase })
  const toggle = (id: string) => setOpen(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id])
  return <div style={{ display: 'contents' }}>
    {visible.map(root => {
      const queriesSelected = selectedId === redisQueryRoot(root.id)
      const expanded = queriesSelected || open.includes(root.id)
      return <TreeBranch
        key={root.id}
        className="db-schema-node"
        expanded={expanded}
        selected={!queriesSelected && selectedDatabase === root.id}
        twistLabel={expanded ? `折叠 ${root.label}` : `展开 ${root.label}`}
        onToggle={() => toggle(root.id)}
        onSelect={() => onSelect?.(root.id)}
        row={<>
          <span className="db-tree-mark"><SolidDatabase size={14} className={`db-tree-icon db-tree-icon-schema${selectedDatabase === root.id ? ' is-current' : ''}`}/></span>
          <span className="db-tree-label" data-title={root.label}>{root.label}</span>
        </>}
      >
        <TreeBranch
          className="db-queries-node"
          expanded={false}
          selected={queriesSelected}
          showTwist={false}
          twistLabel="查询"
          onToggle={() => {}}
          onSelect={() => onSelect?.(redisQueryRoot(root.id))}
          row={<>
            <span className="db-tree-mark"><SolidQueryGroup size={14} className="db-tree-icon db-tree-icon-query"/></span>
            <span className="db-tree-label">查询</span>
          </>}
        />
      </TreeBranch>
    })}
  </div>
}
