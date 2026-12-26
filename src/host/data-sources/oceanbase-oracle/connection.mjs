export function validateTarget(database) {
  if (typeof database !== 'string' || database.length > 128 || /[\x00-\x1f]/.test(database)) throw new Error('请输入有效的默认 Schema。')
}
export function config(input) {
  validateTarget(input.database)
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.tenant || '') || !input.username || /[@#\x00-\x1f]/.test(input.username)) throw new Error('OceanBase 租户或用户名无效。')
  if (!/^[a-zA-Z0-9._:\[\]-]+$/.test(input.host || '') || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('OceanBase 地址无效。')
  if(input.cluster && !/^[A-Za-z0-9_.:-]{1,256}$/.test(input.cluster))throw new Error('集群名格式不正确。')
  const host = input.host.includes(':') && !input.host.startsWith('[') ? `[${input.host}]` : input.host
  return { url: `jdbc:oceanbase://${host}:${input.port}/`, user: `${input.username}@${input.tenant}${input.cluster ? '#'+input.cluster : ''}`, password: input.password }
}
