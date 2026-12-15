import { build } from 'esbuild'
import { resolve, delimiter, isAbsolute } from 'node:path'
export async function buildObFixtureWorker(outfile) {
  const real=resolve('src/host/data-sources/oceanbase-oracle/bridge.mjs').replaceAll('\\','/')
  const jar=resolve('lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')
  const classpath=[resolve('jdbc/target/test-classes'),jar,resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')].join(delimiter)
  await build({entryPoints:['src/host/connection-worker.mjs'],bundle:true,platform:'node',format:'esm',packages:'external',outfile,
    plugins:[{name:'fixture-package-resolution',setup(b){
      // The worker lives under OS temp, outside the workspace's node_modules tree.
      // Keep packages external, but resolve them here before relocating the bundle.
      b.onResolve({filter:/^[\w@]/},args=>isAbsolute(args.path)?undefined:{path:import.meta.resolve(args.path),external:true})
    }},{name:'test-only-jdbc',setup(b){
      b.onResolve({filter:/^\.\/bridge\.mjs$/},args=>args.importer.replaceAll('\\','/').endsWith('oceanbase-oracle/driver.mjs')?{path:'fixture',namespace:'fixture'}:undefined)
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {JdbcBridge as Real} from ${JSON.stringify(real)}; export {jdbcBindings} from ${JSON.stringify(real)}; export class JdbcBridge extends Real { constructor(){super({jar:${JSON.stringify(jar)},classpath:${JSON.stringify(classpath)},main:'local.dsh.FixtureMain'})} }`,resolveDir:resolve('.') }))
    }}]})
}
