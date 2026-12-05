/**
 * 具名豁免的可复跑验证。
 * 跑全量样式闸门后，逐条做两次反证：
 *   A 去掉该豁免 → 原设计值下违规必须重新判红；
 *   B 把实现改坏到非设计值 → 违规必须判红。
 * 无命中元素的豁免直接判失败。结果写入 artifacts/ui/style-gate/exemptions.json。
 */
process.env.STYLE_GATE_EXEMPTION_CHECK = '1'
await import('./style-gate-ui-acceptance.mjs')
