import { useRef } from 'react'

/** Keep event handlers current without making unchanged display data render again. */
export function useLiveCallbacks<P extends object>(props: P): P {
  const current = useRef(props)
  current.current = props
  const handlers = useRef(new Map<PropertyKey, Function>())
  const result = { ...props }
  for (const key of Object.keys(props) as (keyof P)[]) {
    if (typeof props[key] !== 'function') continue
    if (!handlers.current.has(key)) handlers.current.set(key, (...args: unknown[]) => {
      const callback = current.current[key]
      if (typeof callback === 'function') return callback(...args)
    })
    result[key] = handlers.current.get(key) as P[keyof P]
  }
  return result
}

/** Only flat primitive arrays are compared by value; mutable display payloads use identity. */
export function sameDisplayProps<P extends object>(before: P, after: P): boolean {
  return (Object.keys({ ...before, ...after }) as (keyof P)[]).every(key => {
    const a = before[key], b = after[key]
    return Object.is(a, b) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => (value === null || typeof value !== 'object') && typeof value !== 'function' && Object.is(value, b[index])))
  })
}
