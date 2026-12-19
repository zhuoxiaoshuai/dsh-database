import React from 'react'
import { Glyph, SolidPrimaryKey, type SolidIconProps } from '../workspace/tree/solid-icons.tsx'
import { redisTypeFamily } from './type-model.ts'

/**
 * Redis Key 类型图标：与 solid-icons 同一套语言（24 网格、fill=currentColor、17px 树内尺寸）。
 * 着色保持单色（currentColor）：树里已有文件夹/告警/选中态在抢颜色，类型只靠轮廓区分，
 * 类型名继续由行尾文字给出。
 */

function ring(cx: number, cy: number, r: number, weight: number): string {
  const inner = r - weight
  const circle = (radius: number) => `M${cx - radius} ${cy}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0`
  return `${circle(r)}${circle(inner)}`
}

function hollowSquare(x: number, y: number, s: number, w: number, r = 0.8): string {
  const outer = `M${x + r} ${y}h${s - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${s - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(s - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(s - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
  return `${outer}M${x + w} ${y + w}h${s - 2 * w}v${s - 2 * w}h${-(s - 2 * w)}z`
}

/** string：单值文本（两段齐左、末行收短），与 list 的三行条目在 17px 下也能分开。 */
function StringTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="2.6" y="6.2" width="18.8" height="4.6" rx="1.6" />
    <rect x="2.6" y="13.2" width="12.4" height="4.6" rx="1.6" />
  </Glyph>
}

/** hash：字段 → 值，两行成对。 */
function HashTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="2.4" y="4.6" width="5.2" height="5.2" rx="1.3" />
    <rect x="9.8" y="5.1" width="11.8" height="4.2" rx="1.5" />
    <rect x="2.4" y="14.2" width="5.2" height="5.2" rx="1.3" />
    <rect x="9.8" y="14.7" width="11.8" height="4.2" rx="1.5" />
  </Glyph>
}

/** list：有序成员（序号点 + 条目）。 */
function ListTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <circle cx="4.9" cy="6" r="1.8" />
    <rect x="8.8" y="4.2" width="12.6" height="3.6" rx="1.8" />
    <circle cx="4.9" cy="12" r="1.8" />
    <rect x="8.8" y="10.2" width="12.6" height="3.6" rx="1.8" />
    <circle cx="4.9" cy="18" r="1.8" />
    <rect x="8.8" y="16.2" width="12.6" height="3.6" rx="1.8" />
  </Glyph>
}

/** set：无序不重复成员（三个实心成员，无先后）。 */
function SetTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <circle cx="7" cy="7.4" r="3.5" />
    <circle cx="17" cy="7.4" r="3.5" />
    <circle cx="12" cy="16.6" r="3.5" />
  </Glyph>
}

/** zset：带分值的排序（三根递增立柱）。 */
function ZSetTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="2.6" y="13.4" width="4.4" height="7.4" rx="1.2" />
    <rect x="9.4" y="9.2" width="4.4" height="11.6" rx="1.2" />
    <rect x="16.2" y="4.4" width="4.4" height="16.4" rx="1.2" />
  </Glyph>
}

/** stream：追加式条目日志（双箭头）。 */
function StreamTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  const head = (x: number) => `M${x} 4.9c0-.7.8-1.1 1.4-.7l7.3 5.9a2.3 2.3 0 0 1 0 3.8l-7.3 5.9c-.6.5-1.4 0-1.4-.7z`
  return <Glyph size={size} className={className}>
    <path d={head(2.8)} />
    <path d={head(12.6)} />
  </Glyph>
}

/** bitmap：位矩阵（实位/空位交错两行）。 */
function BitmapTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  const cells: React.ReactNode[] = []
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 4; col++) {
      const x = 2.1 + col * 5.4
      const y = 7.5 + row * 5.4
      cells.push((row + col) % 2 === 0
        ? <path key={`${row}-${col}`} d={hollowSquare(x, y, 3.6, 1.05)} />
        : <rect key={`${row}-${col}`} x={x} y={y} width="3.6" height="3.6" rx="0.8" />)
    }
  }
  return <Glyph size={size} className={className} evenOdd>{cells}</Glyph>
}

/** hyperloglog：基数估算（三个交叠环）。 */
function HyperLogLogTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d={ring(12, 7.6, 4.6, 1.7)} />
    <path d={ring(7.4, 15.4, 4.6, 1.7)} />
    <path d={ring(16.6, 15.4, 4.6, 1.7)} />
  </Glyph>
}

/** geo：地理坐标（定位针）。 */
function GeoTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className} evenOdd>
    <path d="M12 2.6a7.6 7.6 0 0 0-7.6 7.6c0 5.4 6.3 11.4 7 12a.95.95 0 0 0 1.2 0c.7-.6 7-6.6 7-12A7.6 7.6 0 0 0 12 2.6zM12 7.1a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z" />
  </Glyph>
}

/** json：结构文档（方括号 + 成员）。 */
function JsonTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <rect x="3.2" y="3.6" width="2.8" height="16.8" rx="1.4" />
    <rect x="18" y="3.6" width="2.8" height="16.8" rx="1.4" />
    <circle cx="12" cy="7.2" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="12" cy="16.8" r="1.6" />
  </Glyph>
}

/** timeseries：走势折线。全套里唯一的描边字形：细线让它在 17px 下不会被误当成实心块。 */
function TimeSeriesTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M3 18.6l4.6-5.2 3.6 3.2 4-6.2 4 4.4 1.8-2.4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </Glyph>
}

/** bloom：布隆过滤器的位阵列（蜂窝）。 */
function BloomTypeIcon({ size, className }: SolidIconProps): React.ReactElement {
  return <Glyph size={size} className={className}>
    <path d="M12 2l3.81 2.2v4.4L12 10.8 8.19 8.6V4.2z" />
    <path d="M8.19 10.8l3.81 2.2v4.4l-3.81 2.2-3.81-2.2v-4.4z" />
    <path d="M15.81 10.8l3.81 2.2v4.4l-3.81 2.2-3.81-2.2v-4.4z" />
  </Glyph>
}

/** 按 TYPE 结果取图标；类型未知（加载中、自定义模块、TYPE 失败）回退到中性 Key 图标，不猜类型。 */
export function RedisTypeIcon({ type, size, className }: SolidIconProps & { type?: string }): React.ReactElement {
  switch (redisTypeFamily(type)) {
    case 'string': return <StringTypeIcon size={size} className={className} />
    case 'hash': return <HashTypeIcon size={size} className={className} />
    case 'list': return <ListTypeIcon size={size} className={className} />
    case 'set': return <SetTypeIcon size={size} className={className} />
    case 'zset': return <ZSetTypeIcon size={size} className={className} />
    case 'stream': return <StreamTypeIcon size={size} className={className} />
    case 'bitmap': return <BitmapTypeIcon size={size} className={className} />
    case 'hyperloglog': return <HyperLogLogTypeIcon size={size} className={className} />
    case 'geo': return <GeoTypeIcon size={size} className={className} />
    case 'json': return <JsonTypeIcon size={size} className={className} />
    case 'timeseries': return <TimeSeriesTypeIcon size={size} className={className} />
    case 'bloom': return <BloomTypeIcon size={size} className={className} />
    default: return <SolidPrimaryKey size={size} className={className} />
  }
}
