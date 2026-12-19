import { chromium } from 'playwright'
import { isAbsolute } from 'node:path'

/** One browser selection policy for acceptance scripts; launch failures remain visible. */
export function launchBrowser(options = {}) {
  const selected = process.env.DSH_TEST_BROWSER?.trim()
  const { channel, executablePath, ...rest } = options
  const target = selected
    ? (isAbsolute(selected) || /[\\/]|\.exe$/i.test(selected) ? { executablePath: selected } : { channel: selected })
    : executablePath ? { executablePath } : channel ? { channel } : {}
  return chromium.launch({ headless: true, ...rest, ...target })
}
