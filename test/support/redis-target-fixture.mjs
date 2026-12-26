import { waitForCondition } from './wait-for.mjs'
import { existsSync, readFileSync } from 'node:fs'

export const REDIS_TARGET_MARKER_DEADLINE = 'redis-target marker deadline'

export function markerRecords(marker) {
  const raw = existsSync(marker) ? readFileSync(marker, 'utf8') : ''
  try {
    const records = raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
    return { raw, records }
  } catch (error) {
    error.markerRaw = raw
    throw error
  }
}

export async function waitForRedisMarker(marker, { count = 1, timeoutMs = 5000, worker } = {}) {
  let raw = ''
  try {
    return await waitForCondition(() => {
      try {
        const snapshot = markerRecords(marker)
        raw = snapshot.raw
        return snapshot.records.length >= count
      } catch (error) {
        // A missing or partially appended line is not yet a dispatched record.
        if (error.code === 'ENOENT' || error instanceof SyntaxError) {
          raw = error.markerRaw ?? ''
          return false
        }
        throw error
      }
    }, { timeoutMs, message: REDIS_TARGET_MARKER_DEADLINE })
  } catch (error) {
    if (error.message !== REDIS_TARGET_MARKER_DEADLINE) throw error
    error.diagnostic = { marker, raw, workerThreadId: worker?.threadId }
    error.message += `; marker=${marker}; raw=${JSON.stringify(raw)}; workerThreadId=${worker?.threadId ?? 'unknown'}`
    throw error
  }
}

export const waitForRedis = check => waitForCondition(check, { timeoutMs: 5000, message: 'redis-target fixture deadline' })
