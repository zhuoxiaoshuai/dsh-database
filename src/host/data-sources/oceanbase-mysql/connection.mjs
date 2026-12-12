export function validateTarget(database) {
  if (typeof database !== 'string' || database.length > 128 || /[\x00-\x1f]/.test(database)) throw new Error('请输入有效的默认数据库。')
}

/** OceanBase 用账号字段承载租户：#cluster 只在经 OBProxy 连接时使用。 */
export function obIdentity(input) {
  const tenant = String(input?.tenant || '')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(tenant)) throw new Error('请输入有效的 OceanBase 租户名称。')
  const username = String(input?.username || '')
  if (!username || /[@#\x00-\x1f]/.test(username)) throw new Error('用户名和租户请分别填写。')
  const cluster = String(input?.cluster || '')
  if (cluster && !/^[A-Za-z0-9_.:-]{1,256}$/.test(cluster)) throw new Error('集群名格式不正确。')
  return `${username}@${tenant}${cluster ? `#${cluster}` : ''}`
}
