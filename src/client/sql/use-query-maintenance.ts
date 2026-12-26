import { useEffect, useRef, useState } from 'react'
import type { Connection, Result, WorkspaceBridge } from '../../shared/workbench.ts'
import { unavailableMaintenanceCapability, type MaintenanceCapability } from '../../shared/maintenance-capability.ts'
import type { SqlRunSnapshot } from './run-snapshot.ts'

/** 写入前的惰性重绑结果：失败时必须带回宿主原文，调用方不得自造原因。 */
export type MaintenanceGate = { ok: boolean; reason: string }

/** Capability checks belong to the original query target and cannot upgrade a later result. */
export function useQueryMaintenance(bridge: Pick<WorkspaceBridge, 'maintenance'>, connection: Connection, identity: string, owns: (snapshot?: SqlRunSnapshot) => boolean) {
  const [capability, setCapability] = useState<MaintenanceCapability>()
  const [capabilityBusy, setCapabilityBusy] = useState(false)
  const [maintenanceReason, setMaintenanceReason] = useState('')
  const sequence = useRef(0), target = useRef(identity), ensuring = useRef<{ snapshot?: SqlRunSnapshot; sequence: number; promise: Promise<MaintenanceGate> } | null>(null)
  const capabilityOwner = useRef<{ snapshot?: SqlRunSnapshot; sequence: number; value: MaintenanceCapability } | null>(null)
  if (target.current !== identity) { target.current = identity; sequence.current++; ensuring.current = null; capabilityOwner.current = null }
  useEffect(() => {
    // 维护入口已删除：切换目标只丢弃本地能力快照，宿主槽位由写入前的惰性重绑接管，不再跨页签关闭。
    setCapability(undefined); setCapabilityBusy(false); setMaintenanceReason('')
  }, [identity])
  const invalidateCapability = () => { sequence.current++; capabilityOwner.current = null; ensuring.current = null; setCapabilityBusy(false); setMaintenanceReason('') }
  const detectEditable = async (text: string, result: Result, schema: string, snapshot?: SqlRunSnapshot) => {
    if (!owns(snapshot)) return undefined
    const check = ++sequence.current
    setCapabilityBusy(true)
    let value: MaintenanceCapability | undefined
    try {
      value = await bridge.maintenance!(connection, { kind: 'capability', source: 'query', schema, sql: text, resultColumns: result.columns }) as MaintenanceCapability
    } catch (error) {
      value = unavailableMaintenanceCapability('query', error instanceof Error ? error.message : '无法检查维护能力。')
    }
    if (owns(snapshot) && check === sequence.current) {
      capabilityOwner.current = { snapshot, sequence: check, value }
      setCapability(value)
      setCapabilityBusy(false)
      setMaintenanceReason(value?.canEnable ? '' : (value?.reason || '当前结果不可维护。'))
    }
    return check === sequence.current && owns(snapshot) ? value : undefined
  }
  /**
   * 写入前的惰性重绑：维护默认开启，但宿主槽位会被同连接的其他页签顶掉，
   * 因此每次真正动手前都按当前能力重新绑定一次，失败原因原样返回。
   */
  const ensureMaintenance = async (snapshot?: SqlRunSnapshot): Promise<MaintenanceGate> => {
    const owner = capabilityOwner.current
    if (!snapshot || !owns(snapshot) || !owner || owner.snapshot !== snapshot || owner.sequence !== sequence.current) return { ok: false, reason: '原结果已失效，请在当前目标重新查询。' }
    if (ensuring.current?.snapshot === snapshot && ensuring.current.sequence === owner.sequence) return ensuring.current.promise
    const value = owner.value
    if (!value.canEnable || !value.id) return { ok: false, reason: value.reason || '当前结果不可维护。' }
    const pending = (async (): Promise<MaintenanceGate> => {
      const current = () => capabilityOwner.current === owner && owner.sequence === sequence.current && owns(snapshot)
      try {
        const receipt = await bridge.maintenance!(connection, { kind: 'enable', enabled: true, capabilityId: value.id })
        if (!current()) return { ok: false, reason: '原结果已失效，请在当前目标重新查询。' }
        if (receipt?.enabled) { setMaintenanceReason(''); return { ok: true, reason: '' } }
        const reason = value.reason || '宿主未返回维护开启回执。'
        setMaintenanceReason(reason)
        return { ok: false, reason }
      } catch (error) {
        if (!current()) return { ok: false, reason: '原结果已失效，请在当前目标重新查询。' }
        const reason = error instanceof Error ? error.message : '无法开启维护。'
        setMaintenanceReason(reason)
        return { ok: false, reason }
      }
    })()
    ensuring.current = { snapshot, sequence: owner.sequence, promise: pending }
    try { return await pending } finally { if (ensuring.current?.promise === pending) ensuring.current = null }
  }
  return { capability, setCapability, capabilityBusy, maintenanceReason, detectEditable, ensureMaintenance, invalidateCapability }
}
