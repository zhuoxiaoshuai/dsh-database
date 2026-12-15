import { execFileSync } from 'node:child_process'

/** Parse the newline-delimited CHANGED_FILES contract used by CI. */
export function parseChangedFiles(value) {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((file) => file.trim())
    .filter(Boolean)
}

function git(cwd, args, options = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', ...options })
}

function pathsFromNullOutput(output) {
  return output.split('\0').filter(Boolean)
}

function unique(files) {
  return [...new Set(files)]
}

/**
 * Resolve the files relevant to ownership checks.
 * - CHANGED_FILES is authoritative when present (including an explicit empty list).
 * - DIFF_BASE adds base...HEAD, tracked working-tree changes, and untracked files.
 * - With neither variable, preserve the local git-status behaviour.
 */
export function collectChangedFiles({ cwd = process.cwd(), env = process.env } = {}) {
  if (Object.hasOwn(env, 'CHANGED_FILES')) return unique(parseChangedFiles(env.CHANGED_FILES))

  if (env.DIFF_BASE) {
    const base = String(env.DIFF_BASE).trim()
    const emptyBase = /^0+$/.test(base)
    const baseRef = emptyBase
      ? git(cwd, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim()
      : base
    const committed = git(cwd, ['diff', '--name-only', '-z', ...(emptyBase ? [baseRef, 'HEAD'] : [`${baseRef}...HEAD`])])
    const tracked = git(cwd, ['diff', '--name-only', '-z', 'HEAD'])
    const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
    return unique([
      ...pathsFromNullOutput(committed),
      ...pathsFromNullOutput(tracked),
      ...pathsFromNullOutput(untracked),
    ])
  }

  const status = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const entries = status.split('\0')
  const files = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (!entry) continue
    files.push(entry.slice(3))
    // Porcelain -z emits a second pathname for rename/copy entries.
    if (/^[RC]/.test(entry.slice(0, 2))) index += 1
  }
  return unique(files)
}
