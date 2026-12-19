import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function defaultAssetsDir(): string {
  const bundled = fileURLToPath(new URL('../preview/', import.meta.url))
  if (existsSync(join(bundled, 'index.html'))) return bundled
  return fileURLToPath(new URL('./preview/', import.meta.url))
}
