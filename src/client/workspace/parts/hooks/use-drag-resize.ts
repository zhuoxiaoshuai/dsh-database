import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'

type DragResize = (start: React.PointerEvent, current: PointerEvent) => void

export function useDragResize(onMove: DragResize, onEnd?: () => void): (event: React.PointerEvent) => void {
  const onMoveRef = useRef(onMove)
  const onEndRef = useRef(onEnd)
  const cleanupRef = useRef<() => void>(() => {})
  onMoveRef.current = onMove
  onEndRef.current = onEnd

  useEffect(() => () => cleanupRef.current(), [])

  return useCallback((event: React.PointerEvent) => {
    event.preventDefault()
    cleanupRef.current()
    const start = event
    const onDrag = onMoveRef.current
    let done = false
    function cleanup(): void {
      if (done) return
      done = true
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      onEndRef.current?.()
    }
    function move(current: PointerEvent): void {
      // 指针在窗口外松开时浏览器不再派发 pointerup，用 buttons 兜底收尾，避免回到窗口后继续跟随。
      if (current.buttons === 0) {
        cleanup()
        return
      }
      onDrag(start, current)
    }
    cleanupRef.current = cleanup
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }, [])
}
