/**
 * 基础件溢出判据：四件必须各自存在且可见，空集合永远不能代表通过。
 * 页面侧只负责取样，缺失/不可见保留 null，由这里按选择器逐项报错。
 */
export function summarizeVisibleOverflow(samples, requiredParts = { primary: 'primary', input: 'input', badgeOk: 'badgeOk', empty: 'empty' }) {
  const missing = []
  const offenders = []
  for (const [key, requiredSelector] of Object.entries(requiredParts)) {
    const sample = samples?.[key]
    const selector = sample?.selector || requiredSelector
    if (!sample) {
      missing.push(`${selector} 缺失或不可见`)
    } else if (!Number.isFinite(sample.dx) || !Number.isFinite(sample.dy)) {
      missing.push(`${selector} 溢出读数无效 dx=${sample.dx} dy=${sample.dy}`)
    } else if (sample.dx > 1 || sample.dy > 1) {
      offenders.push(`${selector} dx=${sample.dx} dy=${sample.dy}`)
    }
  }
  const problems = [...missing, ...offenders]
  return { pass: problems.length === 0, actual: problems.length ? problems.join('；') : '无溢出' }
}
