import { spawnSync } from 'node:child_process'
import { mkdir, copyFile, stat, cp, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const jar = 'jdbc/target/oceanbase-bridge.jar'

async function newestMtime (target) {
  const info = await stat(target).catch(() => null)
  if (!info) return 0
  if (info.isFile()) return info.mtimeMs
  let newest = 0
  for (const entry of await readdir(target, { withFileTypes: true })) {
    newest = Math.max(newest, await newestMtime(resolve(target, entry.name)))
  }
  return newest
}

// 增量构建：桥接产物比 pom/源码新时跳过 Maven，本机重复 npm run build 不必每次等打包。
// 干净 clone 没有 target/（已在 jdbc/.gitignore 中忽略），首次构建仍需要 JDK + Maven。
const built = await newestMtime(jar)
const sources = Math.max(await newestMtime('jdbc/pom.xml'), await newestMtime('jdbc/src'))
if (!built || built < sources) {
  const args = ['-B', '-ntp', `-Dmaven.repo.local=${resolve('artifacts/maven')}`, '-f', 'jdbc/pom.xml', 'package']
  const quoted = value => "'" + value.replaceAll("'", "''") + "'"
  const windowsCommand = `& 'mvn.cmd' ${args.map(quoted).join(' ')}; exit $LASTEXITCODE`
  const result = process.platform === 'win32'
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsCommand, 'utf16le').toString('base64')], { stdio: 'inherit', windowsHide: true })
    : spawnSync('mvn', args, { stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0) throw new Error('JDBC bridge build failed; install a JDK and Maven for development. ' + (result.error?.message || ''))
}
if (!(await stat(jar)).size) throw new Error('Empty JDBC bridge artifact')
await mkdir('lib/data-sources/oceanbase-oracle', { recursive: true })
await copyFile(jar, 'lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')
await copyFile('artifacts/maven/com/oceanbase/oceanbase-client/2.4.11/oceanbase-client-2.4.11.jar', 'lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')
await cp('jdbc/licenses', 'lib/data-sources/oceanbase-oracle/licenses', { recursive: true })
