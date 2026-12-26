import { useEffect, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import type { DdlPreviewReceipt, MaintenanceExecuteReceipt } from '../shared/maintenance-contract.ts'
import { structureExecuteOutcome } from '../shared/structure-outcome.ts'

/** 表级维护弹窗（修改注释 / 重命名 / 删除）共用的维护模式与预演执行状态机，不含 UI。 */
export type TableMaintenanceDialogOptions = {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  table: string
  /** 无 bridge.maintenance 时的错误文案 */
  unsupportedMessage: string
  /** 打开即自动预览（删除表）：返回 preview operations；不传则只 enable，等待手动 preview */
  previewOnOpen?: () => Record<string, unknown>[]
  /** 自动预览前是否清空旧 preview/ref（删除表 true；其他不传） */
  resetPreviewOnOpen?: boolean
  previewErrorFallback: string
  executeErrorFallback: string
  /** 失败/部分/未知时是否清空 preview（comment/rename true；drop false） */
  clearPreviewOnFailure: boolean
  onClose(): void
  onSuccess(): void
}

export type TableMaintenanceDdlOperation = Record<string, unknown>
export type TableMaintenanceExecuteExtras = { targetName?: string }

export function useTableMaintenanceDialog(options: TableMaintenanceDialogOptions) {
  const { bridge, connection, schema, table, unsupportedMessage, previewOnOpen, resetPreviewOnOpen, previewErrorFallback, executeErrorFallback, clearPreviewOnFailure, onClose, onSuccess } = options
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [halted, setHalted] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<DdlPreviewReceipt>()
  const [outcome, setOutcome] = useState<MaintenanceExecuteReceipt>()
  const pending = useRef(false)
  const mounted = useRef(true)
  const executed = useRef(false)
  const previewRef = useRef<DdlPreviewReceipt>()

  useEffect(() => {
    let alive = true
    mounted.current = true
    const maintenance = bridge.maintenance
    if (!maintenance) {
      setLoading(false)
      setError(unsupportedMessage)
      return () => { alive = false; mounted.current = false }
    }
    const run = async () => {
      if (resetPreviewOnOpen) {
        previewRef.current = undefined
        setPreview(undefined)
      }
      setLoading(true)
      setError('')
      try {
        const enabled = await maintenance(connection, { kind: 'enable', enabled: true })
        if (!alive) return
        if (!enabled?.enabled) throw new Error('无法开启维护模式。')
        if (previewOnOpen) {
          const receipt = await maintenance(connection, {
            kind: 'ddl-preview', schema, table, operations: previewOnOpen(),
          })
          if (!alive) {
            if (receipt?.id) void maintenance(connection, { kind: 'reject', id: receipt.id }).catch(() => {})
            return
          }
          previewRef.current = receipt
          setPreview(receipt)
        } else {
          setReady(true)
        }
      } catch (caught) {
        if (alive) setError(caught instanceof Error ? caught.message : (previewOnOpen ? previewErrorFallback : '无法开启维护模式'))
      } finally {
        if (alive) setLoading(false)
      }
    }
    void run()
    return () => {
      alive = false
      mounted.current = false
      const id = previewRef.current?.id
      if (id && !executed.current) {
        void maintenance(connection, { kind: 'reject', id }).catch(() => {})
      }
    }
  // 与既有三个弹窗一致：仅在连接/对象身份变化时重新开启维护模式。
  }, [bridge, connection, schema, table])

  const runPreview = async (operations: TableMaintenanceDdlOperation[], canPreview: boolean) => {
    if (pending.current || !canPreview || !bridge.maintenance) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const receipt = await bridge.maintenance(connection, {
        kind: 'ddl-preview', schema, table, operations,
      })
      if (!mounted.current) {
        if (receipt?.id) void bridge.maintenance(connection, { kind: 'reject', id: receipt.id }).catch(() => {})
        return
      }
      previewRef.current = receipt
      setPreview(receipt)
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : previewErrorFallback)
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const execute = async (blocked: boolean, extras?: TableMaintenanceExecuteExtras) => {
    if (pending.current || blocked || halted || !preview?.id || !bridge.maintenance) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await bridge.maintenance(connection, {
        kind: 'execute', id: preview.id, confirmed: true, ...extras,
      })
      if (!mounted.current) return
      const receipt = structureExecuteOutcome(result, result.steps || preview.steps)
      if (receipt.status === 'success') {
        executed.current = true
        previewRef.current = undefined
        onSuccess()
        return
      }
      previewRef.current = undefined
      if (clearPreviewOnFailure) setPreview(undefined)
      setHalted(true)
      setOutcome(receipt)
    } catch (caught) {
      if (!mounted.current) return
      previewRef.current = undefined
      if (clearPreviewOnFailure) setPreview(undefined)
      setHalted(true)
      const message = caught instanceof Error ? caught.message : executeErrorFallback
      if (/结果未知|维护超时|连接已关闭/.test(message)) setOutcome({ status: 'unknown', message })
      else setError(message)
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const close = () => {
    if (pending.current) return
    const id = previewRef.current?.id
    if (id && !executed.current && bridge.maintenance) {
      previewRef.current = undefined
      void bridge.maintenance(connection, { kind: 'reject', id }).catch(() => {})
    }
    onClose()
  }

  const backToEdit = () => {
    if (pending.current || !preview?.id) return
    const id = preview.id
    previewRef.current = undefined
    setPreview(undefined)
    setError('')
    if (bridge.maintenance && !executed.current) {
      void bridge.maintenance(connection, { kind: 'reject', id }).catch(() => {})
    }
  }

  const statements = (preview?.steps || []).map(step => step.sql).filter(Boolean)
  const sqlText = statements.length ? statements.join('\n') : preview?.sql || ''

  return {
    loading, ready, busy, halted, error, setError, outcome, preview, sqlText,
    runPreview, execute, close, backToEdit,
  }
}
