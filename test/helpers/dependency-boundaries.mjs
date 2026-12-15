import assert from 'node:assert/strict'

export const nativeDriverPackages = ['mysql2', 'oracledb', 'redis', 'kafkajs', 'pg', 'mssql', 'tedious', 'mongodb']

export function inputPaths(metafile) {
  return Object.keys(metafile.inputs).map(path => path.replaceAll('\\', '/'))
}

export function packageImports(metafile) {
  const external = Object.values(metafile.inputs).flatMap(input =>
    input.imports.filter(item => item.external).map(item => item.path))
  const bundled = inputPaths(metafile).flatMap(path => {
    const packagePath = path.split(/(?:^|\/)node_modules\//)
    const name = packagePath.length > 1 && packagePath.at(-1).match(/^(?:@[^/]+\/)?[^/]+/)?.[0]
    return name ? [name] : []
  })
  return [...new Set([...external, ...bundled])]
}

export function isNativeDriver(path) {
  return path === 'node:sqlite' || nativeDriverPackages.some(name => path === name || path.startsWith(`${name}/`))
}

export function assertNoWorkerAssembly(metafile) {
  // The existing build gate checks drivers and the conventional provider filenames.
  // Cover the Worker entry points and execution registries, including Nacos's HTTP transport.
  const workerEntry = /^src\/host\/[^/]+-worker\.mjs$/
  const executionRegistry = /^src\/host\/(?:dialects\/registry|data-sources\/(?:sql-registry|redis-registry|[^/]+\/index))\.mjs$/
  const sourceTransport = /^src\/host\/data-sources\/(?:nacos\/http-client|redis\/clients)\.mjs$/
  const leaked = inputPaths(metafile).filter(path => workerEntry.test(path) || executionRegistry.test(path) || sourceTransport.test(path))
  if (packageImports(metafile).includes('node:sqlite')) leaked.push('node:sqlite')
  assert.equal(leaked.length, 0, `Worker assembly leaked into Host or SQL rules: ${leaked.join(', ')}`)
}
