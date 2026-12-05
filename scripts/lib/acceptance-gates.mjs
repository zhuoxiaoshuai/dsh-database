import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const digest = value => createHash('sha256').update(value).digest('hex')
const stable = value => JSON.stringify(value, (_key, item) => {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
  }
  return item
})

/** Live anchors must all be OK. Archived documents are explicitly outside the gate. */
export function anchorsBlockingRows(rows) {
  return rows.filter(row => row.status !== 'OK' && row.status !== 'ARCHIVED')
}

/** Bind both the knife and the assertion. A stable find string alone is not evidence. */
export function mutationEvidenceFingerprint(check, sourceTreeSha) {
  const spec = check?.mutate ?? {}
  const specSha = digest(stable({
    file: String(spec.file ?? ''), find: String(spec.find ?? ''), replace: String(spec.replace ?? ''),
    description: String(spec.description ?? check?.mutation ?? ''),
  }))
  const assertionSha = digest(stable({
    id: String(check?.id ?? ''), dim: check?.dim ?? '', expected: check?.expected ?? '',
    mutation: check?.mutation ?? '', run: String(check?.run ?? ''), restore: String(check?.restore ?? ''),
  }))
  return { specSha, assertionSha, sourceTreeSha }
}

export function mutationEvidenceMatches(entry, check, sourceTreeSha, sourceText) {
  if (!entry || entry.supersededBy || entry.notVariant || entry.legacy === 'legacy-unverifiable' || entry.staleBypass) return false
  if (!check?.mutate?.file || typeof check.mutate.find !== 'string' || !check.mutate.find) return false
  if (entry.file !== check.mutate.file || entry.find !== check.mutate.find || entry.replace !== (check.mutate.replace ?? '')) return false
  if (typeof sourceText !== 'string' || !sourceText.includes(check.mutate.find)) return false
  const current = mutationEvidenceFingerprint(check, sourceTreeSha)
  return entry.specSha === current.specSha && entry.assertionSha === current.assertionSha && entry.sourceTreeSha === sourceTreeSha
}

const authorizationCategory = value => String(value ?? '').toLowerCase().replace(/[^a-z]/g, '')

/** Accept only structured Kafka authorization categories, never generic rejection/empty/timeout. */
export async function kafkaAuthorizationDenial(outcome, expected) {
  let value = outcome
  if (value && typeof value.then === 'function') {
    try { value = await value } catch (error) { value = error }
  }
  const candidates = []
  const collect = (item, depth = 0) => {
    if (!item || typeof item !== 'object' || depth > 3) return
    for (const key of ['code', 'name', 'type', 'category', 'errorCode', 'databaseCode']) {
      if (item[key] != null) candidates.push(authorizationCategory(item[key]))
    }
    if (item.error) collect(item.error, depth + 1)
    if (item.cause) collect(item.cause, depth + 1)
  }
  collect(value)
  const allowed = expected === 'group'
    ? new Set(['authorization', 'authorizationfailed', 'groupauthorization', 'groupauthorizationfailed'])
    : new Set(['authorization', 'authorizationfailed', 'topicauthorization', 'topicauthorizationfailed'])
  return candidates.some(category => allowed.has(category))
}

/** Same rulesVersion and normalized lock input as pack-standalone-runtime.mjs. */
export function standaloneRuntimeFingerprint(pkg, lock, { platform = process.platform, arch = process.arch, node = process.versions.node } = {}) {
  const lockData = structuredClone(lock)
  delete lockData.version
  if (lockData.packages?.['']) delete lockData.packages[''].version
  return digest(JSON.stringify({
    lock: lockData, platform, arch, node: String(node).split('.')[0], rulesVersion: 3,
  }))
}

export function validateStandaloneRuntimeManifest(manifest, pkg, lock, env = {}) {
  if (!manifest || typeof manifest !== 'object') return false
  const nodeMajor = Number(env.node ?? process.versions.node)
  const dependencies = Object.keys(pkg.dependencies ?? {}).sort()
  return manifest.schemaVersion === 1 && manifest.rulesVersion === 3
    && manifest.platform === (env.platform ?? process.platform)
    && manifest.arch === (env.arch ?? process.arch)
    && manifest.nodeMajor === Number(String(nodeMajor).split('.')[0])
    && Array.isArray(manifest.dependencies) && [...manifest.dependencies].sort().join('\0') === dependencies.join('\0')
    && manifest.fingerprint === standaloneRuntimeFingerprint(pkg, lock, env)
}

export function extractNacosVersion(payload) {
  const value = typeof payload === 'string' ? JSON.parse(payload) : payload
  if (value?.version !== '2.4.3') throw new Error(`Nacos server version mismatch: expected 2.4.3, received ${JSON.stringify(value?.version)}`)
  return value.version
}

/** Built-in Node glob expansion with npm-files-compatible directory recursion. */
export async function expandPackageFiles(root, patterns) {
  const base = await fs.promises.realpath(root)
  const output = new Set()
  const add = async absolute => {
    const relative = path.relative(base, absolute)
    if (!relative || relative === 'package.json') return
    if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`Package file escaped root: ${relative}`)
    const info = await fs.promises.lstat(absolute)
    if (info.isSymbolicLink()) throw new Error(`Package files must not contain symlinks: ${relative}`)
    if (info.isDirectory()) {
      for (const entry of await fs.promises.readdir(absolute)) await add(path.join(absolute, entry))
    } else if (info.isFile()) {
      output.add(relative.split(path.sep).join('/'))
    }
  }
  for (const raw of patterns) {
    if (typeof raw !== 'string' || !raw || raw.includes('\\') || path.posix.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
      throw new Error(`Invalid package files pattern: ${raw}`)
    }
    if (raw.split('/').includes('..')) throw new Error(`Package files pattern must stay relative: ${raw}`)
    for (const match of fs.globSync(raw, { cwd: base })) await add(path.join(base, match))
  }
  return [...output].sort()
}

/** Fingerprint the actual build inputs plus Git's tracked/untracked worktree identity. */
export function standaloneSourceIdentity(root) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
  const head = git(['rev-parse', 'HEAD'])
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const status = git(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const files = []
  const walk = absolute => {
    const info = fs.lstatSync(absolute)
    if (info.isSymbolicLink()) throw new Error(`Standalone source symlink is not supported: ${absolute}`)
    if (info.isDirectory()) {
      for (const entry of fs.readdirSync(absolute).sort()) walk(path.join(absolute, entry))
    } else if (info.isFile()) {
      files.push(path.relative(root, absolute).split(path.sep).join('/'))
    }
  }
  for (const name of ['package.json', 'package-lock.json', 'pnpm-workspace.yaml', 'src', 'lib', 'scripts', 'test']) {
    const absolute = path.join(root, name)
    if (fs.existsSync(absolute)) walk(absolute)
  }
  for (const entry of fs.readdirSync(root).sort()) if (/^tsconfig.*\.json$/.test(entry)) walk(path.join(root, entry))
  const relatives = [...new Set(files)].sort()
  const hash = createHash('sha256')
  for (const relative of relatives) hash.update(relative).update('\0').update(fs.readFileSync(path.join(root, relative))).update('\0')
  return {
    head, branch,
    worktreeSha: digest(status),
    sourceSha: hash.digest('hex'),
    sourceFileCount: relatives.length,
  }
}

export function validateStandaloneArtifactManifest(manifest, current) {
  if (manifest?.schemaVersion !== 1 || manifest.plugin?.id !== 'database') throw new Error('Standalone manifest schema/plugin mismatch')
  if (manifest.plugin.version !== current.version) throw new Error(`Standalone plugin version mismatch: ${manifest.plugin.version} != ${current.version}`)
  if (!['exe', 'tgz'].includes(manifest.artifact?.kind)) throw new Error('Standalone manifest artifact must be exe or tgz')
  if (!/^[a-f0-9]{64}$/.test(manifest.artifact.sha256 ?? '')) throw new Error('Standalone manifest SHA256 missing')
  if (manifest.artifact.sha256 !== current.artifact.sha256) throw new Error('Standalone artifact SHA256 mismatch')
  if (!Number.isSafeInteger(manifest.artifact.bytes) || manifest.artifact.bytes < 0) throw new Error('Standalone manifest byte count missing')
  if (manifest.artifact.bytes !== current.actualBytes) throw new Error('Standalone artifact byte count mismatch')
  for (const key of ['head', 'branch', 'worktreeSha', 'sourceSha', 'sourceFileCount']) {
    if (manifest.source?.[key] == null || manifest.source[key] !== current.source?.[key]) throw new Error(`Standalone source/worktree fingerprint mismatch: ${key}`)
  }
  return { plugin: { ...manifest.plugin }, artifact: { ...manifest.artifact }, source: { ...manifest.source } }
}
