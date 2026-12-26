import type { Connection, WorkspaceBridge } from '../../src/shared/workbench.ts'
import { WorkbenchShell } from '../../src/client/workspace/shell/workbench-shell.tsx'

/** 验收夹具统一挂真实 WorkbenchShell：页签、TabHost、对象列表与命令台都走生产路径。 */
export function WorkbenchFixture({ connection, bridge, label }: { connection: Connection; bridge: WorkspaceBridge; label: string }) {
  return <div aria-label={label} style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    <WorkbenchShell
      bridge={bridge}
      connection={connection}
      connections={[connection]}
      onPick={() => {}}
      onAdd={() => {}}
      onEdit={() => {}}
      onCopy={() => {}}
      onConnect={() => {}}
      onDisconnect={() => {}}
      onDelete={() => {}}
    />
  </div>
}