import React, { useRef, useState } from 'react'
import { ResourceToolbar } from '../workspace/parts/layout/resource-toolbar.tsx'
import { displayCell, type KeyCard } from './key-model.ts'

export function RedisKeyCard({
  kind, owner, card, writing, onAdd, onExists, onText,
}: {
  kind: 'hyperloglog' | 'bloom'
  owner: string
  card?: KeyCard
  writing?: boolean
  onAdd(value: string): void
  onExists?(value: string): Promise<string | undefined>
  onText?(): void
}): React.ReactElement {
  const [value, setValue] = useState('')
  const [probe, setProbe] = useState('')
  const [answer, setAnswer] = useState('')
  const ownerRef = useRef(owner)
  const probeRequest = useRef(0)
  if (ownerRef.current !== owner) {
    ownerRef.current = owner
    probeRequest.current += 1
    setValue('')
    setProbe('')
    setAnswer('')
  }
  const add = () => { if (!value) return; onAdd(value); setValue('') }
  const exists = () => {
    if (!probe || !onExists) return
    const request = ++probeRequest.current
    const requestedOwner = ownerRef.current
    void onExists(probe).then(result => {
      if (request !== probeRequest.current || requestedOwner !== ownerRef.current) return
      if (result) setAnswer(result)
    })
  }
  return <>
    {kind === 'hyperloglog' && onText && <ResourceToolbar actions={[{ id: 'text', label: 'Text', onClick: onText }]} />}
    <section className="db-redis-key-card">
      {card?.count !== undefined && <p className="db-redis-key-count">{card.count}</p>}
      {!!card?.lines.length && <dl>{card.lines.map(line => <React.Fragment key={line.label}><dt>{displayCell(line.label)}</dt><dd>{displayCell(line.value)}</dd></React.Fragment>)}</dl>}
      <div className="db-redis-key-line">
        <input aria-label={kind === 'hyperloglog' ? '追加值' : '添加值'} value={value} disabled={writing} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add() } }} />
        <button className="db-redis-btn db-primary" type="button" disabled={writing || !value} onClick={add}>添加</button>
      </div>
      {kind === 'bloom' && <div className="db-redis-key-line">
        <input aria-label="是否存在" value={probe} disabled={writing} onChange={event => { probeRequest.current += 1; setProbe(event.target.value); setAnswer('') }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); exists() } }} />
        <button className="db-redis-btn" type="button" disabled={writing || !probe} onClick={exists}>是否存在</button>
        {answer && <span className={answer === '存在' ? 'db-success' : 'db-redis-error'}>{answer}</span>}
      </div>}
    </section>
  </>
}
