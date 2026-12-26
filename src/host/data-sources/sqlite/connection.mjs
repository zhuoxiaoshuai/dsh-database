// SQLite 连接校验：文件库只有 main 一个 schema；文件目标由驱动在建连时校验（扩展名 + 可选目录白名单）。
export function validateTarget(database) {
  if (database !== 'main') throw new Error('SQLite 只支持 main 数据库。')
}
