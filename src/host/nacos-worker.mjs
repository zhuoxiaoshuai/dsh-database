import { createSourceRuntime, sourceAdapter } from './source-runtime.mjs'
import { connectionFailure } from './connection-failure.mjs'
import { nativeErrorText } from './connect-error.mjs'
import { parentPort } from 'node:worker_threads'
import { NacosHttpClient } from './data-sources/nacos/http-client.mjs'
import { ConfigurationService } from './data-sources/nacos/configuration-service.mjs'
import { discoverDatasources } from './data-sources/nacos/datasource-discovery.mjs'
import { previewConfigDatasources } from './data-sources/nacos/config-preview.mjs'
import { NamingService } from './data-sources/nacos/naming-service.mjs'
parentPort.once('message', async ({input, testOnly}) => {
  const started = Date.now()
  const safeError = error => nativeErrorText(error, 'Nacos 请求失败。')
  let client
  try {
    // 构造期就会校验 host/port/protocol 并读取 CA，必须留在 try 内：
    // 放在 try 外会让非法配置变成 worker 未捕获异常，前端只能看到「驱动初始化失败」。
    client = new NacosHttpClient({...input})
    input.password = ''
    const configurations = new ConfigurationService(client), naming = new NamingService(client)
    const initialize = async () => {
      if (client.input.password) await client.login()
      else await client.request('/v1/console/health/liveness', {text:true})
    }
    if (testOnly) await initialize()
    let health = 'ready'
    const ready = {version: '2.4.3 API', database: client.input.database || '', elapsedMs: Date.now() - started}
    const execute = async (message, context) => {
      const {controller}=context
      const signal = controller.signal
      try {
        let result
        if (['revive','reconnect'].includes(message.action)) { await client.login(signal); await client.request('/v1/console/health/liveness', {text: true, signal}); health = 'ready'; requestRuntime.report('transport','ready',undefined,(requestRuntime.resources.get('transport')?.epoch || 0)+1); result = {...ready,health} }
        else if (message.action === 'nacos-health') { await client.request('/v1/console/health/liveness', {text: true,signal}); result = {ok: true} }
        else if (message.action === 'nacos-write') result = await configurations.write(message.input, signal)
        else if (message.action === 'nacos-instance-write') result = await naming.write(message.input, signal)
        else if (message.action === 'nacos-datasource-discovery') {
          // 复用同一个 ConfigurationService，按 namespace/group 列出并读取配置；不新开客户端。
          result = await discoverDatasources({
            namespaceId: message.input.namespaceId,
            group: message.input.group,
            ...(message.input.dataIds !== undefined ? { dataIds: message.input.dataIds } : {}),
            signal,
            configs: {
              list: (input, workSignal) => configurations.read('nacos-configs', input, workSignal),
              read: (input, workSignal) => configurations.read('nacos-config', input, workSignal),
            },
          })
        }
        else if (message.action === 'nacos-config-preview') {
          result = await previewConfigDatasources({
            namespaceId: message.input.namespaceId,
            targets: message.input.targets,
            signal,
            configs: {
              list: (input, workSignal) => configurations.read('nacos-configs', input, workSignal),
              read: (input, workSignal) => configurations.read('nacos-config', input, workSignal),
            },
          })
        }
        else if (['nacos-services','nacos-service','nacos-instances'].includes(message.action)) result = await naming.read(message.action,message.input,signal)
        else result = await configurations.read(message.action,message.input,signal)
        return {result}
      } catch (e) {
        const category = connectionFailure(e)
        if (['network','authentication','configuration'].includes(category)) {health = 'degraded'; requestRuntime.report('transport','degraded',e,context.resourceEpoch)}
        const definite = ['authentication','permission','invalid','conflict','not-found'].includes(e.code)
        return {error: safeError(e), category:e.code, connectionCategory:category, effect: definite ? 'none' : undefined, phase:definite ? 'execute' : 'receipt', cancelled:signal.aborted}
      }
    }
    const requestRuntime = createSourceRuntime({deferEvents:true,port:parentPort,adapter:sourceAdapter(execute,{initialize:async ({report})=>{await initialize();report('transport','ready')},close:async()=>client.close()})})
    if (!testOnly) await requestRuntime.start()
    ready.elapsedMs=Date.now()-started
    parentPort.postMessage({ok:true,ready:true,result:{...ready,runtimeProtocol:2,health:'ready',resources:[...requestRuntime.resources.values()]}})
    requestRuntime.activate()
  } catch (e) {input.password = ''; if (client) await client.close().catch(() => {}); parentPort.postMessage({ok:false,ready:false,category:connectionFailure(e),error:nativeErrorText(e, 'Nacos 连接失败。')})}
})
