import test from 'node:test'
import assert from 'node:assert/strict'
import { anchorsBlockingRows } from '../../../scripts/lib/acceptance-gates.mjs'

test('anchors strict gate rejects every non-OK live status', () => {
  const rows = ['OK', 'DRIFT', 'MISMATCH', 'NO-FRAGMENT', 'FILE-MISSING', 'ARCHIVED'].map(status => ({ status }))
  assert.deepEqual(anchorsBlockingRows(rows).map(row => row.status), ['DRIFT', 'MISMATCH', 'NO-FRAGMENT', 'FILE-MISSING'])
  assert.deepEqual(anchorsBlockingRows([{ status: 'OK' }, { status: 'ARCHIVED' }]), [])
})
