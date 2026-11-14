import { build } from 'esbuild'
import { readFile, writeFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { resolve, sep, dirname, relative } from 'node:path'
import { builtinModules } from 'node:module'
const generated = spawnSync(process.execPath, ['scripts/gen-database-css.cjs'], { stdio: 'inherit' })
if (generated.status !== 0) process.exit(generated.status ?? 1)
// Every shipped file is generated here; a stale lib must never reach the tarball.
await rm('lib', { recursive: true, force: true })
await mkdir('lib/preview', { recursive: true })
await mkdir('lib/shared', { recursive: true })
await mkdir('lib/dialects', { recursive: true })
import { emitRuntime, verifyHostBoundary } from './runtime-output-map.mjs'
const css = await readFile('src/client/theme.css', 'utf8') + (await readFile('src/client/style.css', 'utf8')).replace("@import './theme.css';", '')
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
function outputClosure(result, entryPoint) {
  const outputs = result.metafile.outputs
  const entry = Object.keys(outputs).find(path => outputs[path].entryPoint === entryPoint)
  if (!entry) throw new Error(`Missing bundled entry: ${entryPoint}`)
  const seen = new Set(), pending = [entry]
  while (pending.length) {
    const path = pending.pop()
    if (seen.has(path)) continue
    seen.add(path)
    for (const item of outputs[path].imports) {
      if (item.external) continue
      const dependency = Object.keys(outputs).find(candidate => resolve(candidate) === resolve(item.path))
      if (!dependency) throw new Error(`Missing output dependency: ${path} -> ${item.path}`)
      pending.push(dependency)
    }
  }
  return [...seen]
}
function verifyStandaloneDependencies(result, entryPoint) {
  for (const path of outputClosure(result, entryPoint)) {
    for (const imported of result.metafile.outputs[path].imports) {
      const name = imported.path
      if (!imported.external || name.startsWith('.') || name.startsWith('node:') || builtinModules.includes(name)) continue
      const dependency = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0]
      if (!pkg.dependencies?.[dependency]) throw new Error(`Standalone runtime import must be a production dependency: ${dependency}`)
    }
  }
}
const runtime = await build({
  entryPoints: { index: 'src/index.ts', serve: 'src/serve.ts' }, bundle: true, splitting: true,
  platform: 'node', format: 'esm', packages: 'external', outdir: 'lib',
  chunkNames: 'runtime-[hash]', define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) }, metafile: true,
})
verifyStandaloneDependencies(runtime, 'src/serve.ts')
verifyHostBoundary(runtime.metafile)
await emitRuntime({write:true})
await import('./build-ob-jdbc.mjs')
// 发布产物一律走生产模式并压缩：不设 NODE_ENV 时 esbuild 会打包 react-dom.development.js（约 890 KB），
// 压缩能把两个浏览器包各减掉一半以上。
const browserBuild = { platform: 'browser', bundle: true, minify: true, define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'dataurl' } }
await build({ ...browserBuild, entryPoints: ['src/client/index.tsx'], format: 'cjs', external: ['react', 'react-dom', 'react/jsx-runtime'], outfile: 'lib/client.js' })
const client = await readFile('lib/client.js', 'utf8')
await writeFile('lib/client.js', `window.__ModuleLoader__.load({id:"dsh-database",factory:(require)=>{var module={exports:{}};var exports=module.exports;\n${client}\nreturn module.exports;}});\n`)
await build({ ...browserBuild, entryPoints: ['preview/index.tsx'], format: 'esm', outfile: 'lib/preview/preview.js' })
await copyFile('preview/index.html', 'lib/preview/index.html')
await writeFile('lib/preview/preview.css', css)
verifyStandaloneDependencies(await build({
  entryPoints: ['src/launch.ts'], bundle: true, platform: 'node', format: 'esm', packages: 'external',
  outfile: 'lib/launch.js', banner: { js: '#!/usr/bin/env node' },
  plugins: [{ name: 'external-serve', setup(b) { b.onResolve({ filter: /^\.\/serve\.ts$/ }, () => ({ path: './serve.js', external: true })) } }], metafile: true,
}), 'src/launch.ts')
for (const path of outputClosure(runtime, 'src/serve.ts')) {
  const code = await readFile(path, 'utf8')
  if (code.includes('@deepseek-ai/dsh-tools')) throw new Error('Standalone entry depends on DSH tools')
  if (code.includes('registerDatabase')) throw new Error('Standalone entry calls plugin registration')
}
// The shipped host/client must not contain preview fixture data.
if ((await readFile('lib/client.js', 'utf8')).includes('ORD-20260912-')) throw new Error('Preview fixture leaked into host client')
console.log('Built host ESM, DSH client factory, isolated preview and standalone server.')
