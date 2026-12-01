import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {build} from 'esbuild'
import {emitRuntime,verifyHostBoundary} from '../scripts/runtime-output-map.mjs'
import {EXPECTED_NODE_ENGINES} from '../scripts/lib/package-policy.mjs'

test('runtime output mapping ships each source once with complete relative dependencies',async()=>{
 const result=await emitRuntime(),pkg=JSON.parse(readFileSync('package.json','utf8'))
 const files=new Set(result.outputFiles.map(file=>resolve(file.path)))
 assert.equal(new Set(result.mapping.values()).size,result.mapping.size)
 for(const output of result.mapping.values()){
  assert.ok(files.has(output))
  const file=output.slice(resolve('.') .length+1).replaceAll('\\','/')
  assert.ok(pkg.files.some(entry=>entry===file||file.startsWith(entry.replace(/\/$/,'')+'/')),file+' omitted from package')
 }
 for(const [output,meta]of Object.entries(result.metafile.outputs))for(const item of meta.imports)if(item.path.startsWith('.'))assert.ok(files.has(resolve(dirname(output),item.path)),output+' -> '+item.path)
 for(const name of ['connection','redis','kafka','nacos'])assert.ok(files.has(resolve('lib/'+name+'-worker.mjs')))
 assert.ok(files.has(resolve('lib/shared/sql-lex.mjs')))
})

test('manifest targets only current DSH and keeps one canonical patch',()=>{
 const pkg=JSON.parse(readFileSync('package.json','utf8'))
 assert.equal(pkg.name,'dsh-database')
 assert.equal(pkg.engines.node,EXPECTED_NODE_ENGINES)
 assert.equal(pkg.engines.dsh,'>=0.2.2-rc.2 <0.3.0')
 assert.equal(pkg.dsh.manifestVersion,1)
 assert.equal(pkg.dsh.bundle.patch,'./cordis.patch.yml')
 assert.ok(pkg.files.includes('lib/**/*.js.map'))
 assert.ok(pkg.files.includes('lib/**/*.mjs.map'))
 assert.equal(pkg.devDependencies['@deepseek-ai/dsh-client-ui-sidebar-right'],'0.2.3-alpha.2')
 for(const section of ['devDependencies','peerDependencies'])for(const [name,version]of Object.entries(pkg[section]))if(name.startsWith('@deepseek-ai/dsh-'))assert.doesNotMatch(version,/0\.1\./)
 const lock=JSON.parse(readFileSync('package-lock.json','utf8'))
 assert.equal(lock.packages[''].engines.node,EXPECTED_NODE_ENGINES)
 for(const [path,entry]of Object.entries(lock.packages))if(path.startsWith('node_modules/@deepseek-ai/dsh-'))assert.doesNotMatch(entry.version,/^0\.1\./)
})

test('actual Host closure excludes native assembly and dynamic driver imports',async()=>{
 const result=await build({entryPoints:['src/index.ts','src/serve.ts'],bundle:true,splitting:true,write:false,metafile:true,outdir:'lib',platform:'node',format:'esm',packages:'external',sourcemap:true,define:{__PLUGIN_VERSION__:'"test"'}})
 verifyHostBoundary(result.metafile)
 assert.ok(Object.keys(result.metafile.outputs).some(file=>file.endsWith('/index.js.map')))
 assert.throws(()=>verifyHostBoundary({inputs:{},outputs:{x:{imports:[{path:'mysql2/promise',kind:'dynamic-import',external:true}]}}}),/driver leaked/)
 const entries=Object.values(result.metafile.outputs).filter(value=>value.entryPoint)
 assert.equal(entries.length,2)
})
