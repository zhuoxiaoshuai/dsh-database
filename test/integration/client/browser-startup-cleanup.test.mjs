import { registerStartupCleanupCases } from '../../support/browser-startup-cleanup.mjs'

registerStartupCleanupCases([
  { name: 'workbench theme listen', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'listen', closes: ['server-close'] },
  { name: 'workbench theme launch', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'launch', closes: ['server-close'] },
  { name: 'workbench theme newPage', script: 'scripts/workbench-theme-ui-acceptance.mjs', failure: 'newPage', closes: ['browser-close', 'server-close'] },
  { name: 'region listen', script: 'scripts/region-ga01-03/index.mjs', failure: 'listen', closes: ['server-close'] },
  { name: 'region launch', script: 'scripts/region-ga01-03/index.mjs', failure: 'launch', closes: ['server-close'] },
  { name: 'region newContext', script: 'scripts/region-ga01-03/index.mjs', failure: 'newContext', closes: ['browser-close', 'server-close'] },
  { name: 'region newPage', script: 'scripts/region-ga01-03/index.mjs', failure: 'newPage', closes: ['context-close', 'browser-close', 'server-close'] },
  { name: 'whole-page navigate', script: 'scripts/ui-whole-page-acceptance.mjs', failure: 'navigate', closes: ['browser-close', 'server-close'], failureInStdout: true },
])