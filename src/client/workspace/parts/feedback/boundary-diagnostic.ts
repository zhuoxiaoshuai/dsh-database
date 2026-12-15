/**
 * 面板级 / 数据源级 boundary 的诊断文案。
 * 两条硬约束：面板 id（或数据源标识）必须出现，便于定位是哪块炸了；
 * error.message 只取首行并截断到 64 字符——异常文案里可能整段带着 SQL 正文。
 */
export const BOUNDARY_MESSAGE_LIMIT = 64

/** 首行 + 64 字截断；两种 boundary 共用，避免两处各写一遍截断规则。 */
function clipFirstLine(message: string | undefined): string {
  const firstLine = (message || '').split('\n')[0].trim()
  return firstLine.length > BOUNDARY_MESSAGE_LIMIT ? `${firstLine.slice(0, BOUNDARY_MESSAGE_LIMIT)}…` : firstLine
}

export function boundaryDiagnostic(paneId: string | undefined, message: string | undefined): string {
  return [
    `数据库工作台渲染失败（面板 ${paneId || '未命名'}）`,
    `错误：${clipFirstLine(message) || '未提供错误信息'}`,
    '诊断只保留首行前 64 字，SQL 正文与堆栈不入卡片。',
  ].join('\n')
}

/** 数据源级：单个 source 崩了只换这一块，左树、页签栏与其它页签不受影响。 */
export function sourceUnavailableDiagnostic(sourceId: string, sourceName: string | undefined, message: string | undefined): string {
  const label = sourceName && sourceName !== sourceId ? `${sourceName}（${sourceId}）` : sourceId
  return [
    `数据源「${label}」区域暂不可用：渲染失败`,
    `错误：${clipFirstLine(message) || '未提供错误信息'}`,
    '只有这一块被替换，左侧连接树、页签栏与其它页签不受影响；诊断只保留首行前 64 字，SQL 正文与堆栈不入卡片。',
  ].join('\n')
}
