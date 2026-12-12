import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'

/**
 * SQLite 走独立执行进程：DatabaseSync 是同步 API，线程内无法打断查询。
 * 取消/超时由宿主终止进程（terminateOnCancel），连接随后由恢复流程重建。
 */
export const sqliteRuntime = Object.freeze({
  id: 'sqlite',
  workerEntry: 'connection-worker.mjs',
  transport: () => 'process',
  requiresPassword: false,
  usesCustomCa: () => false,
  actions: sqlRuntimeActions,
  documentKind: 'sql',
  terminateOnCancel: true,
})
