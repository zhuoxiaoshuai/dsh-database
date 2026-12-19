import test from 'node:test'
import assert from 'node:assert/strict'
import { missingFixtureDom, selectChecks } from '../../../scripts/verify-modules/_runner.mjs'

const CHECKS = [
  { id: 'steady', migrationOnly: false },
  { id: 'migration', migrationOnly: true },
]

test('fixture-dom self-check: missing or invisible selectors are reported as failures', async () => {
  // 未声明 fixtureDom 时不检查任何东西。
  assert.deepEqual(await missingFixtureDom({}, undefined), [])
  assert.deepEqual(await missingFixtureDom({}, []), [])
  // 页面不可用时不能静默放行：返回全部选择器，交由调用方判红。
  assert.deepEqual(await missingFixtureDom({}, ['.db-primary']), ['.db-primary'])
  assert.deepEqual(await missingFixtureDom(null, ['.a', '.b']), ['.a', '.b'])
})

test('all checks run by default; migration-only checks are skipped when requested', () => {
  assert.deepEqual(selectChecks(CHECKS).map(check => check.id), ['steady', 'migration'])
  assert.deepEqual(selectChecks(CHECKS, { skipMigration: true }).map(check => check.id), ['steady'])
})
