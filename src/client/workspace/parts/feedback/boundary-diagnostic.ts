/**
 * 面板级 boundary 的诊断文案。
 * 两条硬约束：面板 id 必须出现（页签隔离后靠它定位是哪块面板炸了）；
 * error.message 只取首行并截断到 64 字符——异常文案里可能整段带着 SQL 正文。
 */
export const BOUNDARY_MESSAGE_LIMIT = 64

export function boundaryDiagnostic(paneId: string | undefined, message: string | undefined): string {
  const firstLine = (message || '').split('\n')[0].trim()
  const clipped = firstLine.length > BOUNDARY_MESSAGE_LIMIT ? `${firstLine.slice(0, BOUNDARY_MESSAGE_LIMIT)}…` : firstLine
  return [
    `数据库工作台渲染失败（面板 ${paneId || '未命名'}）`,
    `错误：${clipped || '未提供错误信息'}`,
    '诊断只保留首行前 64 字，SQL 正文与堆栈不入卡片。',
  ].join('\n')
}
