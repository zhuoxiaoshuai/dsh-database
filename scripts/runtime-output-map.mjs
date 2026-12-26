import { build } from 'esbuild'
import { readdir, mkdir, writeFile } from 'node:fs/promises'
import { resolve, dirname, relative, sep } from 'node:path'

const rootFiles = ['redis-worker','kafka-worker','nacos-worker','connection-worker','connect-error','connection-failure','catalog','query','manual-sql','query-pool','session-manager','source-runtime','query-policy','browse','maintenance','maintenance-capability','dml-plan','ddl-plan','request-timeouts','cell-value']
const normalize = value => value.replaceAll('\\','/')
async function modules(directory) {
  const found=[]
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const file=directory+'/'+entry.name
    if(entry.isDirectory())found.push(...await modules(file))
    else if(entry.name.endsWith('.mjs'))found.push(file)
  }
  return found
}

/** One source identity owns one runtime output, including all shared TS dependencies. */
export async function runtimeOutputMap() {
  const seeds=[...rootFiles.map(name=>'src/host/'+name+'.mjs'),'src/host/dialects/registry.mjs',...await modules('src/host/data-sources'),...await modules('src/shared')]
  const probe=await build({entryPoints:seeds,bundle:true,write:false,metafile:true,outdir:'lib',platform:'node',format:'esm',packages:'external'})
  const map=new Map(),targets=new Set()
  for(const source of new Set([...seeds,...Object.keys(probe.metafile.inputs)])) {
    const file=normalize(relative(process.cwd(),resolve(source)))
    let output
    if(file.startsWith('src/host/shared/'))output='lib/host-shared/'+file.slice('src/host/shared/'.length)
    else if(file.startsWith('src/host/')&&file.endsWith('.mjs'))output='lib/'+file.slice('src/host/'.length)
    else if(file.startsWith('src/shared/')&&/\.(?:mjs|ts)$/.test(file))output='lib/shared/'+file.slice('src/shared/'.length).replace(/\.ts$/,'.js')
    else throw new Error('Undeclared runtime source: '+file)
    if(!resolve(output).startsWith(resolve('lib')+sep)||targets.has(output))throw new Error('Invalid or duplicate runtime output: '+output)
    map.set(resolve(file),resolve(output));targets.add(output)
  }
  return map
}

export async function emitRuntime({write=false}={}) {
  const mapping=await runtimeOutputMap(),outputFiles=[],outputs={}
  const plugin={name:'unique-runtime-path',setup(builder){builder.onResolve({filter:/^\./},args=>{
    if(!args.importer)return
    const target=mapping.get(resolve(dirname(args.importer),args.path)),owner=mapping.get(resolve(args.importer))
    if(!target||!owner)throw new Error('Unmapped runtime import: '+args.importer+' -> '+args.path)
    const specifier=normalize(relative(dirname(owner),target))
    return {path:specifier.startsWith('.')?specifier:'./'+specifier,external:true}
  })}}
  for(const extension of ['mjs','js']) {
    const entries=[...mapping].filter(([,target])=>target.endsWith('.'+extension)).map(([source,target])=>({in:source,out:normalize(relative(resolve('lib'),target)).replace(/\.(?:mjs|js)$/,'')}))
    if(!entries.length)continue
    const result=await build({entryPoints:entries,bundle:true,write:false,metafile:true,outdir:'lib',outExtension:{'.js':'.'+extension},platform:'node',format:'esm',packages:'external',plugins:[plugin]})
    outputFiles.push(...result.outputFiles);Object.assign(outputs,result.metafile.outputs)
  }
  const alias=resolve('lib/shared/sql-lex.mjs')
  outputFiles.push({path:alias,text:"export * from './sql-lex.js'\n"})
  for(const [output,meta]of Object.entries(outputs))for(const imported of meta.imports)if(imported.path.startsWith('.')) {
    const target=resolve(dirname(output),imported.path)
    if(![...mapping.values()].includes(target)&&target!==alias)throw new Error('Missing emitted dependency: '+output+' -> '+imported.path)
  }
  if(write)for(const file of outputFiles){await mkdir(dirname(file.path),{recursive:true});await writeFile(file.path,file.contents??file.text)}
  return {mapping,outputFiles,metafile:{outputs}}
}

export function verifyHostBoundary(metafile) {
  for(const input of Object.keys(metafile.inputs))if(/src\/host\/data-sources\/[^/]+\/(?:driver|catalog|maintenance|resources|bridge)\.(?:mjs|ts)$/.test(normalize(input)))throw new Error('Native execution assembly leaked into Host: '+input)
  for(const output of Object.values(metafile.outputs))for(const item of output.imports)if(/^(?:redis|mysql2|oracledb|kafkajs|pg|mssql|tedious|mongodb)(?:\/|$)/.test(item.path))throw new Error('Database driver leaked into Host: '+item.path)
}
