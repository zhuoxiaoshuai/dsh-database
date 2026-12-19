import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'
await build({ entryPoints: ['tools/kafka-preview/preview.tsx'], bundle: true, format: 'esm', outdir: 'tools/kafka-preview/out', entryNames: 'bundle', loader: { '.css': 'css' } })
writeFileSync('tools/kafka-preview/out/index.html', '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="bundle.css"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="bundle.js"></script></body></html>')
console.log('built')
