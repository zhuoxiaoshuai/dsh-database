import { spawnSync } from 'node:child_process'
import { mkdir, copyFile, stat, cp, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const jar = 'jdbc/target/oceanbase-bridge.jar'
// --optional / DSH_SKIP_OB_JDBC=1：缺 JDK、Maven 或预置依赖时跳过而不是让整条 npm test 失败。
// OceanBase Oracle 是候选数据源，只有它的用例需要这份桥接产物。
const optional = process.argv.includes('--optional') || process.env.DSH_SKIP_OB_JDBC === '1'
const skip = reason => {
  console.warn(`[build-ob-jdbc] 跳过 OceanBase JDBC 桥接：${reason}。仅 OB 相关用例受影响；需要时安装 JDK + Maven 后运行 npm run build:ob-jdbc。`)
  process.exit(0)
}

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
  if (result.error || result.status !== 0) {
    const reason = '未找到可用的 JDK/Maven 或 Maven 构建失败'
    if (optional) skip(reason)
    throw new Error('JDBC bridge build failed; install a JDK and Maven for development. ' + (result.error?.message || ''))
  }
}
const builtJar = await stat(jar).catch(() => null)
if (!builtJar?.size) {
  if (optional) skip('桥接产物缺失或为空')
  throw new Error('Empty JDBC bridge artifact')
}
const driver = await stat('artifacts/maven/com/oceanbase/oceanbase-client/2.4.11/oceanbase-client-2.4.11.jar').catch(() => null)
if (!driver?.size) {
  if (optional) skip('缺少 artifacts/maven 中的 oceanbase-client 依赖')
  throw new Error('Missing oceanbase-client dependency in artifacts/maven; run npm run build:ob-jdbc with network access')
}
await mkdir('lib/data-sources/oceanbase-oracle', { recursive: true })
await copyFile(jar, 'lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')
await copyFile('artifacts/maven/com/oceanbase/oceanbase-client/2.4.11/oceanbase-client-2.4.11.jar', 'lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')
await cp('jdbc/licenses', 'lib/data-sources/oceanbase-oracle/licenses', { recursive: true })
