import { useMemo} from 'react'
import { Search, X } from 'lucide-react'
import { schemaNameListed, type CatalogChild } from '../../../shared/workbench.ts'
import {DialogFrame} from '../parts/overlay/dialog-frame.tsx'
import type { CatalogFilterCopy } from './catalog-filter-copy.ts'
import { checkState } from '../../selection-model.ts'
import { SelectionCheckbox } from '../parts/controls/selection-checkbox.tsx'

export function VisibleCatalogDialog({
  open, items, draft, search, caseInsensitive, copy, saving = false, error, onDraft, onSearch, onSave, onClose,
}: {
  saving?: boolean
  error?: string
  open: boolean
  items: readonly CatalogChild[]
  draft: string[]
  search: string
  caseInsensitive?: boolean
  copy: CatalogFilterCopy
  onDraft(next: string[]): void
  onSearch(next: string): void
  onSave(): void
  onClose(): void
}) {
  const names = useMemo(() => items.filter(item => item.id), [items])
  const needle = search.trim().toLocaleLowerCase()
  const filtered = needle ? names.filter(item => item.label.toLocaleLowerCase().includes(needle)) : names
  if (!open) return null
  const matches = (listedId: string, id: string) => caseInsensitive ? listedId.toLowerCase() === id.toLowerCase() : listedId === id
  const checkedVisible = filtered.filter(item => schemaNameListed(draft, item.id, caseInsensitive)).length
  const visibleState = checkState(checkedVisible, filtered.length)
  const toggleVisible = (checked: boolean) => {
    if (checked) {
      const next = [...draft]
      for (const item of filtered) {
        if (!next.some(id => matches(id, item.id))) next.push(item.id)
      }
      onDraft(next)
      return
    }
    onDraft(draft.filter(id => !filtered.some(item => matches(id, item.id))))
  }
  return <DialogFrame title={copy.title} ariaLabel={copy.ariaLabel} close={onClose} footer={names.length?<><button type="button" className="db-btn" onClick={()=>onDraft([])}>清空</button><button type="button" className="db-btn" onClick={onClose}>取消</button><button type="button" className="db-primary" disabled={saving} onClick={onSave}>保存</button></>:<button type="button" className="db-primary" onClick={onClose}>关闭</button>}>
      <p className="db-muted">{copy.hint}</p>
      {error && <p role="alert">{error}</p>}
      {names.length ? <>
        <div className="db-catalog-search">
          <Search size={15} />
          <input aria-label={copy.searchLabel} placeholder="搜索" value={search} onChange={event => onSearch(event.target.value)} />
          {search && <button type="button" className="db-icon-button" aria-label={copy.clearSearchLabel} onClick={() => onSearch('')}><X size={12} /></button>}
        </div>
        <div className="db-schema-filter-list" role="group" aria-label={copy.groupLabel}>
          {filtered.length > 0 && <label className="db-schema-filter-item db-schema-filter-all">
            <SelectionCheckbox
              checked={visibleState === 'checked'}
              indeterminate={visibleState === 'mixed'}
              aria-label={`全选当前（${filtered.length} 项）`}
              onChange={toggleVisible}
            />
            <span>全选当前</span>
          </label>}
          {filtered.map(item => {
            const checked = schemaNameListed(draft, item.id, caseInsensitive)
            return <label key={item.id} className="db-schema-filter-item">
              <SelectionCheckbox
                checked={checked}
                onChange={next => {
                  onDraft(next ? (checked ? draft : [...draft, item.id]) : draft.filter(id => !matches(id, item.id)))
                }}
              />
              <span title={item.label}>{item.label}</span>
            </label>
          })}
          {!filtered.length && <p className="db-muted">{copy.emptyMatch}</p>}
        </div>
      </> : <>
        <p className="db-info-note">{copy.emptyList}</p>
      </>}
  </DialogFrame>
}
