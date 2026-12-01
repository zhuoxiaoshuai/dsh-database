export class MaintenanceError extends Error {}
export const DML_PRIVILEGES = Object.freeze(['INSERT', 'UPDATE', 'DELETE'])

export function maintenancePrivileges(allowed, unresolved) {
  const value = privilege => allowed.has(privilege) ? true : unresolved ? 'unknown' : false
  const result = Object.fromEntries(DML_PRIVILEGES.map(privilege => [privilege.toLowerCase(), value(privilege)]))
  if (Object.values(result).includes('unknown')) result.reason = '角色权限无法完整读取，部分维护权限暂无法确认。'
  return result
}
