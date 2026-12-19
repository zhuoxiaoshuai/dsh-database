import { createServer } from 'node:net'
// 此端口仅供 Node TCP 探测，不进入 Chromium 加载路径，故不套用 kRestrictedPorts：
// 唯二调用方 kafka-fixture.mjs（docker --publish + KafkaJS 探测，brokers 字符串最终只被 Host 进程拨号，
// 在 installed-kafka.mjs 里也仅作为表单值 fill 进输入框）与 kafka-tls-probe.mjs（无 Playwright/Browser 依赖）。
// 端口从不作为 page.goto / fetch / WebSocket 的地址，Chromium 的受限端口名单对它不适用。
export async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
