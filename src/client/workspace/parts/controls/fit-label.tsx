import React, { useLayoutEffect, useRef } from 'react'

/**
 * 定宽按钮里的自适应文案（用户 2026-11-23 裁决）。
 *
 * 背景：运行按钮在「运行 / 执行选中 / 停止」三态间切换，四字文案把按钮撑宽，
 * 把命令条右侧整段横向顶开。改成定宽后，文字必须自己让位：
 * 自然宽度超过可用宽度就按比例缩字号，下限 `min`；宽度永远不涨。
 *
 * 量法：先退回 CSS 基准字号（12 / 窄档 11）量一次自然宽度，再用「可用宽度 / 自然宽度」
 * 算缩放比。只写 DOM 内联字号、不走 state，避免「缩过的字号被当基准」逐轮变小。
 */
export function FitLabel({ text, min = 9 }: { text: string; min?: number }): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const label = ref.current
    const host = label?.parentElement
    if (!label || !host) return
    const fit = () => {
      if (!label.isConnected) return
      label.style.fontSize = ''
      const base = parseFloat(getComputedStyle(label).fontSize) || 12
      const natural = label.getBoundingClientRect().width
      const style = getComputedStyle(host)
      // clientWidth 含内距不含边框：可用宽度就是内容盒宽度。
      const available = host.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
      if (!natural || available <= 0) return
      // 留 0.5px 余量：四字等宽字正好等于可用宽度时，浏览器取整后仍可能被裁掉一点。
      const size = natural <= available ? base : Math.min(base, Math.max(min, Math.floor(base * (available - 0.5) / natural * 10) / 10))
      label.style.fontSize = `${size}px`
    }
    fit()
    // 容器定宽时尺寸不会变，但窄档断点会把基准字号从 12 换成 11，窗口变化也要复算。
    const observer = new ResizeObserver(fit)
    observer.observe(host)
    window.addEventListener('resize', fit)
    void document.fonts?.ready.then(fit)
    return () => { observer.disconnect(); window.removeEventListener('resize', fit) }
  }, [text, min])
  return <span ref={ref} className="db-fit-label" style={{ display: 'block', flex: 'none', whiteSpace: 'nowrap' }}>{text}</span>
}
