/**
 * 站点资源构建：打包真实工作台为纯静态演示，并复制产品截图。
 * 用法：node site/build-demo.mjs
 */
import { build } from 'esbuild'
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)

const generated = spawnSync(process.execPath, ['scripts/gen-database-css.cjs'], { stdio: 'inherit' })
if (generated.status !== 0) process.exit(generated.status ?? 1)

await mkdir('site/demo', { recursive: true })
await mkdir('site/shots', { recursive: true })

await build({
  entryPoints: ['site/demo-entry.tsx'],
  outfile: 'site/demo/app.js',
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome80'],
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'dataurl' },
  logLevel: 'info',
})

for (const name of await readdir('docs/screenshots')) {
  if (name.endsWith('.png')) await copyFile(`docs/screenshots/${name}`, `site/shots/${name}`)
}

const bundle = await stat('site/demo/app.js')
console.log(`demo bundle: ${(bundle.size / 1024).toFixed(1)} KiB`)
