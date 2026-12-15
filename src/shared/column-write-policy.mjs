/**
 * 列写入属性的共享判定，宿主与界面必须使用同一份规则。
 * MySQL 8 的 Extra 里 DEFAULT_GENERATED 只表示存在默认值表达式（如 CURRENT_TIMESTAMP），
 * 列本身仍然可写，不能当作生成列锁死。
 */
export function isGeneratedColumn(column) {
  if (String(column?.virtualColumn || '').toUpperCase() === 'YES') return true
  const extra = String(column?.extra || '').replace(/default_generated/gi, '')
  return /auto_increment|generated|virtual/i.test(extra) || extra.trim().toUpperCase() === 'YES'
}

/** 隐藏列（Oracle 的 INVISIBLE/HIDDEN）不参与显式写入。 */
export function isHiddenColumn(column) {
  return /hidden|unverified/i.test(String(column?.extra || ''))
}

/** 视图列写入权限：字典缺失时按允许处理，由数据库最终裁决。 */
export function viewColumnAllows(metadata, sourceColumn, operation) {
  const rights = metadata?.viewColumnRights
  if (!rights) return true
  const entry = rights[String(sourceColumn || '').toLowerCase()]
  if (!entry) return true
  if (operation === 'insert') return entry.insertable !== false
  if (operation === 'update') return entry.updatable !== false
  return entry.deletable !== false
}
