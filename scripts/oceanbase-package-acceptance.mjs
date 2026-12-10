import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { resolve, join, dirname, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { standaloneRuntimeFingerprint, validateStandaloneRuntimeManifest } from './lib/acceptance-gates.mjs'

const workspace=resolve('.'),out=resolve('artifacts/oceanbase')
await mkdir(out,{recursive:true})
const npm=process.env.npm_execpath || join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js')
function run(file,args,cwd,env=process.env){
  const r=spawnSync(file,args,{cwd,env,encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:8*1024*1024})
  if(r.error||r.status!==0)throw new Error(`${file} failed: ${r.error?.message||r.stderr||r.stdout}`)
  return r.stdout
}
const packed=JSON.parse(run(process.execPath,[npm,'pack','--ignore-scripts','--json','--pack-destination',out,'--cache',join(workspace,'.npm-cache')],workspace))[0]
const tarball=join(out,packed.filename),runtime=join(out,'standalone-modules.tgz')
const isolated=await mkdtemp(join(tmpdir(),'DSH OB 中文 package '))
if(!resolve(isolated).startsWith(resolve(tmpdir())+sep)||resolve(isolated).startsWith(workspace+sep))throw new Error('Package verification must be outside the development tree')
const report={status:'FAIL',scope:'isolated npm installation and offline standalone/JDBC packaging',liveOceanBase:'NOT_RUN',installedDsh:'NOT_RUN',checks:[]}
try{
  const packageJson=JSON.parse(await readFile(join(workspace,'package.json'),'utf8'))
  const lock=JSON.parse(await readFile(join(workspace,'package-lock.json'),'utf8'))
  const runtimeManifest=JSON.parse(run('tar.exe',['-xOf',runtime,'.runtime-manifest.json'],workspace))
  assert.equal(validateStandaloneRuntimeManifest(runtimeManifest,packageJson,lock),true,'Standalone runtime manifest does not match current lock/platform')
  report.runtimeManifest={fingerprint:runtimeManifest.fingerprint,expectedFingerprint:standaloneRuntimeFingerprint(packageJson,lock),rulesVersion:runtimeManifest.rulesVersion}
  const normal=join(isolated,'normal');await mkdir(normal)
  await writeFile(join(normal,'package.json'),'{"private":true}')
  const installMode=process.env.DSH_OB_PACKAGE_OFFLINE==='1'?'--offline':'--prefer-offline'
  run(process.execPath,[npm,'install',tarball,'--omit=dev','--ignore-scripts',installMode,'--no-audit','--no-fund'],normal,{...process.env,NODE_PATH:''})
  report.npmInstallMode=installMode
  const installed=join(normal,'node_modules','dsh-db-suite')
  const standalone=join(isolated,'standalone');await mkdir(standalone)
  run('tar.exe',['-xzf',tarball,'-C',standalone],isolated)
  const standalonePackage=join(standalone,'package')
  run('tar.exe',['-xzf',runtime,'-C',standalonePackage],isolated)
  for(const [label,directory] of [['npm-install',installed],['standalone',standalonePackage]]){
    assert.equal((await stat(join(directory,'lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar'))).isFile(),true)
    const script=join(directory,'ob-package-probe.mjs')
    await writeFile(script,`
      import assert from 'node:assert/strict';
      import {JdbcBridge,javaExecutable} from './lib/data-sources/oceanbase-oracle/bridge.mjs';
      import {spawnSync} from 'node:child_process';
      import {resolve,delimiter} from 'node:path';
      const diagnostic=spawnSync(javaExecutable(),['-cp',[resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar'),resolve('lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')].join(delimiter),'local.dsh.ObBridge'],{input:'',encoding:'utf8',windowsHide:true});
      if(diagnostic.status!==0)throw new Error('Java package startup: '+diagnostic.stderr);

      import {registeredDataSources} from './lib/data-sources/sql-registry.mjs';
      assert.ok(registeredDataSources().includes('oceanbase-oracle'));
      const bridge=new JdbcBridge();const hello=await bridge.ready();await bridge.close();
      const {startStandalone}=await import('./lib/serve.js');
      const server=await startStandalone({port:0,root:'./test-home'});
      try{const r=await fetch(server.url);assert.equal(r.status,200);assert.ok((await r.text()).includes('preview.js'))}finally{await server.close()}
      console.log(JSON.stringify({java:hello.java,driver:hello.driver,registry:true,server:true}));
    `)
    const result=JSON.parse(run(process.execPath,[script],directory,{...process.env,NODE_PATH:'',npm_config_registry:'http://127.0.0.1:1'}).trim().split('\n').at(-1))
    report.checks.push({label,status:'PASS',...result})
    await writeFile(script,`
      import assert from 'node:assert/strict';import {JdbcBridge} from './lib/data-sources/oceanbase-oracle/bridge.mjs';
      await assert.rejects(new JdbcBridge().ready());
      const {startStandalone}=await import('./lib/serve.js');const s=await startStandalone({port:0,root:'./no-java-home'});await s.close();
    `)
    run(process.execPath,[script],directory,{...process.env,NODE_PATH:'',DSH_DATABASE_JAVA:join(isolated,'missing-java.exe')})
    report.checks.push({label:label+'-missing-java-only-blocks-OB',status:'PASS'})
  }
  const bytes=await readFile(tarball)
  report.tarball={path:tarball,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}
  const modules=await readFile(runtime);report.runtime={path:runtime,bytes:modules.length,sha256:createHash('sha256').update(modules).digest('hex')}
  report.status='PASS'
}finally{
  await writeFile(join(out,'package-acceptance.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))
  // mkdtemp target was checked above and never accepts user-supplied paths.
  await rm(isolated,{recursive:true,force:true})
}
