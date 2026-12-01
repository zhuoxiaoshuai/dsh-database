import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDirectRun } from './host/is-direct-run.ts'
import { startStandalone, type StandaloneOptions, type StandaloneServer } from './serve.ts'

export type DshProfile = 'web' | 'desktop'

export function parseLaunchArgs(argv: readonly string[]): { standalone: boolean } {
  const args = argv.filter(arg => arg !== '--')
  const unknown = args.filter(arg => arg !== '--standalone')
  if (unknown.length) throw new Error(`未知参数：${unknown.join(' ')}`)
  return { standalone: args.includes('--standalone') }
}

export function detectDshProfiles(options: { env?: NodeJS.ProcessEnv; home?: string; exists?: (path: string) => boolean } = {}): DshProfile[] {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const exists = options.exists ?? existsSync
  const found: DshProfile[] = []
  const add = (profile: DshProfile) => { if (!found.includes(profile)) found.push(profile) }
  const appdata = env.APPDATA?.trim()
  if (appdata && exists(join(appdata, 'dsh-desktop', 'harness', 'profiles', 'web', 'package.json'))) add('web')
  if (exists(join(home, '.dsh', 'profiles', 'web', 'package.json'))) add('web')
  if (exists(join(home, '.dsh', 'profiles', 'desktop', 'package.json'))) add('desktop')
  return found
}

type Semver = { core: [number, number, number]; prerelease: string[] }

function parseSemver(value: string): Semver | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value)
  if (!match) return undefined
  const prerelease = match[4]?.split('.') || []
  if (prerelease.some(part => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) return undefined
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease }
}

function compareSemver(left: Semver, right: Semver): number {
  for (let index = 0; index < 3; index += 1) {
    const diff = left.core[index] - right.core[index]
    if (diff !== 0) return diff
  }
  if (!left.prerelease.length || !right.prerelease.length) return left.prerelease.length === right.prerelease.length ? 0 : left.prerelease.length ? -1 : 1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index], b = right.prerelease[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    const aNumber = /^\d+$/.test(a), bNumber = /^\d+$/.test(b)
    if (aNumber && bNumber) return a.length === b.length ? (a < b ? -1 : 1) : a.length - b.length
    if (aNumber !== bNumber) return aNumber ? -1 : 1
    return a < b ? -1 : 1
  }
  return 0
}

export function resolvePluginTarball(env: NodeJS.ProcessEnv = process.env, directories: readonly string[] = []): string {
  const explicit = env.DSH_DATABASE_TGZ?.trim()
  if (explicit) return explicit
  let best: { path: string; version: Semver } | undefined
  for (const directory of directories) {
    if (!existsSync(directory)) continue
    const matches = readdirSync(directory).filter(name => /^dsh-database-(.+)\.tgz$/i.test(name)).sort()
    for (const name of matches) {
      const version = parseSemver(name.slice('dsh-database-'.length, -'.tgz'.length))
      if (!version) continue
      // Strictly newer only: equal versions keep the earlier directory, then filename order.
      if (!best || compareSemver(version, best.version) > 0) best = { path: join(directory, name), version }
    }
  }
  if (!best) throw new Error('未找到 dsh-database 安装包（.tgz）。')
  return best.path
}

export function installDshPlugin(profiles: readonly DshProfile[], tarball: string): Promise<void> {
  if (/["\r\n\0]/.test(tarball)) return Promise.reject(new Error('安装包路径无效。'))
  return profiles.reduce((chain, profile) => chain.then(() => new Promise<void>((resolvePromise, reject) => {
    const windows = process.platform === 'win32'
    // cmd needs to launch the DSH .cmd shim. Expanding a quoted environment value
    // preserves spaces and shell characters without interpolating the path as code.
    const child = spawn(windows ? 'cmd.exe' : 'dsh', windows
      ? ['/d', '/v:off', '/s', '/c', `"dsh plugin --profile ${profile} add "%DSH_DATABASE_INSTALL_TGZ%""`]
      : ['plugin', '--profile', profile, 'add', tarball], {
      stdio: 'inherit',
      windowsHide: true,
      windowsVerbatimArguments: windows,
      ...(windows ? { env: { ...process.env, DSH_DATABASE_INSTALL_TGZ: tarball } } : {}),
    })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) resolvePromise()
      else reject(new Error(`dsh plugin --profile ${profile} add failed (${code})`))
    })
  })), Promise.resolve())
}

export function openBrowser(url: string): void {
  const windows = process.platform === 'win32'
  const command = windows ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const child = spawn(command, windows ? ['/c', 'start', '', url] : [url], { detached: true, stdio: 'ignore', windowsHide: true })
  child.once('error', () => { console.error(`无法打开浏览器，请手动访问 ${url}`) })
  child.unref()
}

export interface LaunchIo {
  args?: readonly string[]
  env?: NodeJS.ProcessEnv
  home?: string
  exists?: (path: string) => boolean
  directories?: readonly string[]
  installPlugin?: (profiles: readonly DshProfile[], tarball: string) => Promise<void>
  resolveTarball?: () => string
  start?: (options: StandaloneOptions) => Promise<StandaloneServer>
  openBrowser?: (url: string) => void
  log?: (message: string) => void
}

export async function runLaunch(io: LaunchIo = {}): Promise<{ mode: 'plugin' | 'standalone'; url?: string; close?: () => Promise<void> }> {
  const args = parseLaunchArgs(io.args ?? [])
  const log = io.log ?? (message => console.log(message))
  if (!args.standalone) {
    const profiles = detectDshProfiles({ env: io.env, home: io.home, exists: io.exists })
    if (profiles.length) {
      const tarball = (io.resolveTarball ?? (() => resolvePluginTarball(io.env, io.directories ?? [process.cwd()])))()
      await (io.installPlugin ?? installDshPlugin)(profiles, tarball)
      log('已安装到 DSH。请重启 dsh web 或 Desktop 后，从对话侧栏打开数据库。')
      return { mode: 'plugin' }
    }
  }
  const started = await (io.start ?? startStandalone)({ env: io.env })
  log(`访问地址：${started.url}`)
  ;(io.openBrowser ?? openBrowser)(started.url)
  return { mode: 'standalone', url: started.url, close: () => started.close() }
}

if (isDirectRun(import.meta.url)) {
  runLaunch({
    args: process.argv.slice(2),
    directories: [fileURLToPath(new URL('..', import.meta.url)), process.cwd()],
  }).then(result => {
    if (result.mode !== 'standalone' || !result.close) return
    const shutdown = () => { void result.close?.().finally(() => process.exit(0)) }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  }).catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
