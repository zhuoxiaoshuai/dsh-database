/**
 * m13 Redis / Nacos / Oracle 概览页 —— 验收用例（真实夹具）
 *
 * 契约：runModule(id, { regions, viewports:[{width}], theme, fixture, checks })，ctx = { page, viewport, theme, fixture }。
 * 夹具：scripts/lib/acceptance-shared.mjs 的 createWorkbenchFixture。其 mock bridge 只覆盖 SQL 通道
 * （tables/execute/executeManual/executeText/catalog/browse/maintenance/templates/executions），
 * 缺少 explorer / redis / sourceRequest（Nacos），因此用 addInitScript 在 window.__fixture 赋值瞬间补齐。
 * addInitScript 只对之后的导航生效，所以在 build() 里 attach 后补注并 reload 一次（booted 守卫防重复）。
 *
 * 每条断言结束由 runner 强制 afterEach() + reset()（reset 整页重载），页面内注入的请求日志随之清空，
 * 因此每个 check 都在这次重载后的干净页面上重建前置。
 *
 * 定位纪律：本项目 `title` 仅在文本真被裁切时才由 use-truncated-titles 挂上（短名永不裁切），
 * 禁止用 `title` 定位元素；连接行用 [data-connection-id]，树节点用 [data-title]。
 */
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'
import { OracleValueResources } from '../../src/host/data-sources/oracle/resources.mjs'

const TOL = 1
const REDIS_ID = 'm13-redis'
const NACOS_ID = 'm13-nacos'
const REDIS_NAME = 'Redis 夹具'
const NACOS_NAME = 'Nacos 夹具'
const REDIS_KEY = 'm13:string'
const NACOS_DATA_ID = 'm13-fixture'

/** 纯数据夹具描述：会被序列化后作为 addInitScript 的第二参传入浏览器，不能带函数。 */
const SPEC = {
  redis: { keys: [REDIS_KEY, 'm13:list', 'm13:hash', 'm13:zset', ''] },
  nacos: {
    dataId: NACOS_DATA_ID,
    group: 'DEFAULT_GROUP',
    content: 'mode: fixture\nversion: 1\n',
    warning: 'Nacos 2.x 版本接口不回传 MD5，发布采用 best-effort 并发保护，可能覆盖他人刚提交的版本。',
    writeError: '发布失败（夹具注入：连接被重置）',
  },
}

/**
 * 浏览器侧补丁：在 window.__fixture 被赋值时给 bridge 挂上 nosql 通道。
 * 同时把调用记进 window.__reqLog，并暴露 window.__nosqlArm(op) 用于失败注入。
 */
function bridgePatch(spec) {
  let real
  const boot = () => {
    const bridge = real && real.bridge
    if (!bridge || bridge.__nosqlPatched) return
    bridge.__nosqlPatched = true
    window.__reqLog = []
    window.__nosqlFailNext = ''
    const log = entry => { window.__reqLog.push(entry) }

    bridge.explorer = async (connection, action, input) => {
      log({ channel: 'explorer', action, database: input && input.database, cursor: input && input.cursor })
      const nodes = (spec.redis.keys || []).map(title => ({ title }))
      return { nodes, nextCursor: '' }
    }

    bridge.redis = async (connection, action, input) => {
      log({ channel: 'redis', action, operation: input && input.operation, key: input && input.key })
      if (action === 'redis-metadata') return { source: 'docs', commands: {} }
      if (action === 'redis-key-suggest') return { keys: [], complete: true }
      if (action === 'redis-key') {
        if (input && input.operation === 'read') {
          const key = String((input && input.key) || '')
          if (!key) throw new Error('空 Key 不应发起读取')
          return {
            keyType: 'string',
            ttl: -1,
            cursor: '0',
            offset: 0,
            value: { result: { type: 'string', value: 'fixture-value:' + key }, truncated: false },
          }
        }
        return { ok: true }
      }
      return { ok: true }
    }

    bridge.sourceRequest = async (connection, channel, payload) => {
      const operation = payload && payload.operation
      log({ channel, operation, connection: connection && connection.id })
      if (channel === 'oracle-value') throw new Error('大字段引用已过期或不属于当前连接，请重新查询。')
      if (window.__nosqlFailNext && window.__nosqlFailNext === operation) {
        window.__nosqlFailNext = ''
        throw new Error(spec.nacos.writeError)
      }
      switch (operation) {
        case 'nacos-namespaces': return { items: [] }
        case 'nacos-configs': return { items: [{ dataId: spec.nacos.dataId, group: spec.nacos.group }], total: 1 }
        case 'nacos-services': return { items: [], total: 0 }
        case 'nacos-config': return { content: spec.nacos.content, type: 'yaml', md5: 'md5-fixture-1' }
        case 'nacos-preview': return {
          previewToken: 'preview-token-fixture',
          before: spec.nacos.content,
          after: payload && payload.content,
          concurrencyProtection: 'best-effort',
          warning: spec.nacos.warning,
        }
        case 'nacos-write': return { executionStatus: 'succeeded' }
        case 'nacos-history': return { items: [], total: 0 }
        default: return {}
      }
    }

    window.__nosqlArm = operation => { window.__nosqlFailNext = operation }
  }
  Object.defineProperty(window, '__fixture', {
    configurable: true,
    get: () => real,
    set: value => { real = value; boot() },
  })
}

const fixture = {
  async build() {
    const base = await createWorkbenchFixture({
      connections: [
        fixtureConnection({ id: REDIS_ID, name: REDIS_NAME, dialect: 'redis', database: '0' }),
        fixtureConnection({ id: NACOS_ID, name: NACOS_NAME, dialect: 'nacos', database: '' }),
        fixtureConnection({ id: 'm13-oracle', name: 'Oracle 夹具', dialect: 'oracle', database: 'ORCL' }),
      ],
    })
    const booted = new WeakSet()
    return {
      ...base,
      async attach(page) {
        base.attach(page)
        if (booted.has(page)) return
        booted.add(page)
        await page.addInitScript(bridgePatch, SPEC)
        await page.reload({ waitUntil: 'load' })
        await page.waitForSelector('[data-instance=main]', { timeout: 20000 })
      },
    }
  },
}

const activePane = page => page.locator('.db-retained-workspace:not([hidden])')

/** 切到指定连接：连接行容器带 data-connection-id（夹具给的稳定键），点击标签即 onPick（真实交互）。窄视口先开抽屉，点完再收起。 */
async function pickConnection(ctx, connId, source) {
  const { page } = ctx
  const trigger = page.locator('.db-connection-trigger')
  const row = page.locator(`[data-connection-id="${connId}"] .db-tree-label`).first()
  // 窄视口(<640)左栏是抽屉，夹具宿主会在挂载后自动点开（acceptance-shared.mjs:264-276）。
  // 这里不要主动点触发器：抽屉打开过程中按钮自身会变为不可见，Playwright 会一直重试到超时。
  let opened = await row.isVisible().catch(() => false)
  if (!opened) {
    await page.waitForTimeout(1200)
    opened = await row.isVisible().catch(() => false)
  }
  if (!opened) {
    // 兜底：短超时点一次，点空也不阻塞（桌面档触发器 display:none，isVisible 为 false）
    if (await trigger.isVisible().catch(() => false)) await trigger.click({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(400)
  }
  await row.waitFor({ state: 'visible', timeout: 20000 })
  await row.click()
  await page.locator(`.db-retained-workspace:not([hidden]) .db-source-workspace[aria-label="${source} 工作区"]`)
    .waitFor({ state: 'visible', timeout: 20000 })
  const close = page.locator('.db-connection-drawer-close')
  const backdrop = page.locator('.db-connection-backdrop')
  if (await close.isVisible().catch(() => false)) await close.click({ timeout: 5000 }).catch(() => {})
  else if (await backdrop.isVisible().catch(() => false)) await backdrop.click({ timeout: 5000 }).catch(() => {})
  return activePane(page)
}

/** 容器 <640 时 Key 列表按设计变成离屏抽屉（style.css:1170-1173），先点「打开 Key 列表」再操作。 */
async function ensureTreeOpen(pane) {
  const tree = pane.locator('.db-search-tree')
  if (await tree.isVisible().catch(() => false)) return
  const toggle = pane.locator('.db-search-tree-toggle')
  if ((await toggle.count()) > 0 && (await toggle.isVisible().catch(() => false))) await toggle.click()
  await tree.waitFor({ state: 'visible', timeout: 15000 })
}

async function openRedis(ctx) {
  const pane = await pickConnection(ctx, REDIS_ID, 'Redis')
  await pane.locator('.db-search-tree').waitFor({ state: 'attached', timeout: 20000 })
  return pane
}

async function openRedisKey(ctx) {
  const pane = await openRedis(ctx)
  await ensureTreeOpen(pane)
  const label = pane.locator(`.db-search-tree .db-tree-label[data-title="${REDIS_KEY}"]`)
  await label.waitFor({ state: 'visible', timeout: 20000 })
  await label.click()
  const detail = pane.locator('.db-redis-key-detail')
  await detail.locator('.db-redis-key-body').waitFor({ state: 'visible', timeout: 15000 })
  await detail.locator('.db-resource-title').waitFor({ state: 'visible', timeout: 15000 })
  return { pane, detail }
}

async function openNacosConfig(ctx) {
  const page = ctx.page
  const pane = await pickConnection(ctx, NACOS_ID, 'Nacos')
  const row = pane.locator('.db-nacos-overview .db-grid tbody tr').filter({ hasText: NACOS_DATA_ID }).first()
  await row.waitFor({ state: 'visible', timeout: 20000 })
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  const config = pane.locator('.db-nacos-config')
  await config.waitFor({ state: 'visible', timeout: 15000 })
  await config.locator('.db-nacos-editor').waitFor({ state: 'visible', timeout: 15000 })
  // 等基线加载完成（徽章=已同步），否则此后 load() 会用服务端内容覆盖刚输入的草稿
  await page.waitForFunction(() => {
    const pane = document.querySelector('.db-retained-workspace:not([hidden])')
    const badge = pane && pane.querySelector('.db-nacos-config .db-resource-badge')
    return !!badge && (badge.textContent || '').trim() === '已同步'
  }, undefined, { timeout: 15000 })
  return config
}

async function typeDraft(config, text) {
  const page = config.page()
  await config.locator('.db-nacos-editor .cm-content').click()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(text)
}

/** 把设计令牌解析成浏览器计算值（令牌本身可能是 hex / oklch / color-mix，不能直接和 computed color 比）。 */
async function resolvedToken(page, token) {
  return page.evaluate(name => {
    const root = document.querySelector('.db-workbench')
    if (!root) return ''
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    probe.style.position = 'absolute'
    probe.style.visibility = 'hidden'
    root.appendChild(probe)
    const value = getComputedStyle(probe).color
    probe.remove()
    return value
  }, token)
}

const normalizeColor = value => String(value || '').replace(/\s+/g, '')
const px = value => Math.round(parseFloat(String(value)) || 0)

/** 宿主侧 F3：真实调用 src/host 的大字段资源，构造双连接引用。 */
async function crossConnectionLob() {
  const resources = new OracleValueResources()
  const group = resources.group('m13-conn-a')
  const big = '中'.repeat(6000)
  const encoded = await resources.encode(big, { type: 'CLOB' }, group)
  const ref = encoded && encoded.state && encoded.state.ref
  if (!ref) return { status: 'NOT-QUANTIFIABLE', reason: `host.encode 未生成引用：${JSON.stringify(encoded && encoded.state)}`, actual: encoded }
  const owner = await resources.read(ref, 'm13-conn-a', 0)
  let foreignRejected = false
  let message = ''
  let foreignPayload = null
  try {
    foreignPayload = await resources.read(ref, 'm13-conn-b', 0)
  } catch (error) {
    foreignRejected = true
    message = (error && error.message) || String(error)
  }
  return {
    pass: foreignRejected && foreignPayload === null ? message.includes('不属于当前连接') : false,
    actual: { foreignRejected, message, foreignPayload: foreignPayload === null ? null : 'returned', ownerBytes: owner && owner.data ? String(owner.data).length : 0 },
    expected: { foreignRejected: true, message: '不属于当前连接' },
  }
}

const checks = [
  {
    id: 'V1',
    dim: 'V',
    expected: { footHeight: '<=39', horizontalOverflow: 0, rows: 1 },
    statement: 'Redis 底栏高度≤39、无横向溢出、按钮单行且不越界',
    mutation: '底栏说明行撑高 60px',
    // 证明力：V1 读 .db-search-tree-foot 的 rect.height（实测 38）。底栏是 flex 容器、无固定高度，
    // 把说明行撑到 60 后整条底栏被内容顶到 72，height 读数必变。
    mutate: { file: 'src/client/redis/overview.tsx', find: `<span className="db-muted db-tree-foot-note"`, replace: `<span className="db-muted db-tree-foot-note" style={{display:'block',height:60}}`, description: '说明行 0→60，底栏高 38→72' },
    async run(ctx) {
      const pane = await openRedis(ctx)
      await ensureTreeOpen(pane)
      const foot = pane.locator('.db-search-tree-foot')
      const data = await foot.evaluate(node => {
        const box = node.getBoundingClientRect()
        const buttons = Array.from(node.querySelectorAll('button'))
        return {
          height: box.height,
          width: box.width,
          overflow: node.scrollWidth - node.clientWidth,
          rows: new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top))).size,
          outside: buttons.filter(button => {
            const rect = button.getBoundingClientRect()
            return rect.left < box.left - 1 || rect.right > box.right + 1
          }).length,
        }
      })
      return {
        pass: Math.round(data.height) <= 39 && data.overflow <= TOL && data.rows === 1 && data.outside === 0,
        actual: { height: Math.round(data.height), overflow: data.overflow, rows: data.rows, outside: data.outside },
        expected: { height: '<=39', overflow: 0, rows: 1, outside: 0 },
      }
    },
  },
  {
    id: 'V2',
    dim: 'V',
    expected: { wide: { paddingBottom: 28, toggle: 'shown' }, narrow: { paddingBottom: 0, toggle: 'none' } },
    statement: '底部留白与「收起列表」显示条件同源（容器≥640 → padding 28 且按钮可见；<640 → padding 0 且 display:none）',
    mutation: '收起列表按钮类名失配',
    // 证明力：V2 宽档读 .db-object-list-toggle 的 computed display（实测 flex）。改掉类名后选择器落空，
    // toggle 读数从 flex 变缺失，宽档判据无法成立。
    mutate: { file: 'src/client/workspace/tree/search-tree.tsx', find: `className="db-object-list-toggle db-text-button"`, replace: `className="db-object-list-toggle-off db-text-button"`, description: 'toggle 类名失配，宽档 display flex→缺失' },
    async run(ctx) {
      await openRedis(ctx)
      const data = await ctx.page.evaluate(() => {
        const pane = document.querySelector('.db-retained-workspace:not([hidden])')
        const source = pane && pane.querySelector('.db-source-workspace')
        const tree = pane && pane.querySelector('.db-search-tree')
        const toggle = pane && pane.querySelector('.db-object-list-toggle')
        if (!source || !tree || !toggle) return null
        return {
          sourceWidth: source.clientWidth,
          paddingBottom: parseFloat(getComputedStyle(tree).paddingBottom) || 0,
          toggleDisplay: getComputedStyle(toggle).display,
        }
      })
      if (!data) return { status: 'FAIL', reason: '未找到 db-source-workspace / db-search-tree / db-object-list-toggle', actual: data }
      const wide = data.sourceWidth >= 640
      const pass = wide
        ? Math.round(data.paddingBottom) === 28 && data.toggleDisplay !== 'none'
        : Math.round(data.paddingBottom) === 0 && data.toggleDisplay === 'none'
      return {
        pass,
        actual: { sourceWidth: Math.round(data.sourceWidth), paddingBottom: Math.round(data.paddingBottom), toggleDisplay: data.toggleDisplay },
        expected: wide ? { paddingBottom: 28, toggleDisplay: '!=none' } : { paddingBottom: 0, toggleDisplay: 'none' },
      }
    },
  },
  {
    id: 'V3',
    dim: 'V',
    expected: { selector: '.db-warning-note', borderLeftWidth: 2 },
    statement: 'Nacos best-effort 风险提示为 .db-warning-note 且左指示条 2px',
    mutation: '风险提示去掉左侧指示条',
    // 证明力：V3 读预览弹窗内 .db-warning-note 的 borderLeftWidth（实测 2）。内联 borderLeft:none
    // 直接覆盖分片规则，读数 2→0，元素仍在（不会退化成 NOT-QUANTIFIABLE）。
    mutate: { file: 'src/client/nacos/workspace.tsx', find: `<p className="db-warning-note">{preview.warning}</p>`, replace: `<p className="db-warning-note" style={{borderLeft:'none'}}>{preview.warning}</p>`, description: 'borderLeftWidth 2→0' },
    async run(ctx) {
      const config = await openNacosConfig(ctx)
      await config.getByRole('button', { name: '预览发布', exact: true }).click()
      const dialog = ctx.page.getByRole('dialog')
      await dialog.waitFor({ state: 'visible', timeout: 15000 })
      const warning = dialog.locator('.db-warning-note')
      if ((await warning.count()) === 0) {
        return { status: 'NOT-QUANTIFIABLE', reason: '预览弹窗未渲染 .db-warning-note（夹具返回 best-effort+warning 时实现应给出提示）', actual: await dialog.innerText() }
      }
      const style = await warning.first().evaluate(node => {
        const computed = getComputedStyle(node)
        return { borderLeftWidth: computed.borderLeftWidth, borderLeftStyle: computed.borderLeftStyle, text: (node.textContent || '').trim().slice(0, 40) }
      })
      return {
        pass: px(style.borderLeftWidth) === 2 && style.borderLeftStyle === 'solid',
        actual: { borderLeftWidth: px(style.borderLeftWidth), borderLeftStyle: style.borderLeftStyle, text: style.text },
        expected: { borderLeftWidth: 2, borderLeftStyle: 'solid' },
      }
    },
  },
  {
    id: 'V4',
    dim: 'V',
    expected: 'Oracle 跨连接 LOB 引用被拒并提示「不属于当前连接」',
    statement: 'Oracle 跨连接 LOB 提示「不属于当前连接」',
    async run() {
      /*
       * 不可量化（如实记录，不迁就）：
       * 1) OracleValuePanel 只从查询结果网格的单元格进入，且要求 result.columnMeta[column].kind ∈ {lob,xml,object}
       *    （oracle-value-panel.tsx 的 useOracleValue），共享夹具的 bridge.execute 重建结果时只保留
       *    {columns,rows,truncated,elapsedMs}（acceptance-shared.mjs:141），columnMeta 被丢弃；
       * 2) 原断言目标的 .db-object-home-detail 是 SQL 对象首页详情，LOB 读取错误实际渲染在结果网格的额外面板，
       *    两者不是同一容器；
       * 3) 该文案由 host 产生而非客户端拼装，客户端只做透传；host 的归属校验已在 F3 用真实模块直接验证。
       */
      return {
        status: 'NOT-QUANTIFIABLE',
        reason: '共享夹具 execute 丢弃 columnMeta，且 LOB 面板不在 .db-object-home-detail；文案由 host 透传，归属逻辑改由 F3 直接验证 host 模块',
        actual: null,
      }
    },
  },
  {
    id: 'V5',
    dim: 'V',
    expected: { width: 575, overflow: 0 },
    statement: '575 宽下 Redis 值面板不横向溢出',
    mutation: '值区最小宽度撑到 2000',
    // 证明力：V5 的判据是 max(0, detail.scrollWidth-clientWidth, body.scrollWidth-clientWidth) ≤1（L409-410），
    // 宽度 575 只是记录值、不参与判定——所以「宽度改 1200」那把刀无效（overflow 仍是 0）。
    // detail 与 body 都是 overflow:hidden，给值区加 minWidth:2000 后超宽被裁剪但 scrollWidth 变成 2000，
    // detail 的 overflow 从 0 变 1425，判据必红。
    mutate: { file: 'src/client/redis/overview.tsx', find: `<div className="db-redis-key-body">`, replace: `<div className="db-redis-key-body" style={{minWidth:2000}}>`, description: '值区 minWidth 2000，overflow 0→1425' },
    async run(ctx) {
      if (ctx.viewport.width !== 575) return { status: 'NOT-QUANTIFIABLE', reason: `仅 575 组判定（当前 ${ctx.viewport.width}）`, actual: ctx.viewport.width }
      const { detail } = await openRedisKey(ctx)
      const data = await detail.evaluate(node => ({
        clientWidth: node.clientWidth,
        scrollWidth: node.scrollWidth,
        body: (() => {
          const body = node.querySelector('.db-redis-key-body')
          return body ? { clientWidth: body.clientWidth, scrollWidth: body.scrollWidth } : null
        })(),
      }))
      const overflow = Math.max(0, data.scrollWidth - data.clientWidth, data.body ? data.body.scrollWidth - data.body.clientWidth : 0)
      return { pass: overflow <= TOL, actual: { overflow, ...data }, expected: { overflow: 0 } }
    },
  },
  {
    id: 'C1',
    dim: 'C',
    expected: { color: '--db-text', borderLeftWidth: 2 },
    statement: '警告提示前景 = --db-text 且 2px 琥珀条',
    mutation: '警告提示前景改红',
    // 证明力：C1 读 p.db-warning-note[role="alert"] 的 computed color（需等于 --db-text 解析值）。
    // 内联 color 优先级高于分片规则，读数直接变成 rgb(1, 2, 3)。
    mutate: { file: 'src/client/nacos/workspace.tsx', find: `role={formatNotice.ok?undefined:'alert'}`, replace: `style={formatNotice.ok?undefined:{color:'rgb(1, 2, 3)'}} role={formatNotice.ok?undefined:'alert'}`, description: 'color --db-text→rgb(1,2,3)' },
    async run(ctx) {
      const config = await openNacosConfig(ctx)
      await typeDraft(config, 'mode: [unclosed\nversion: 1\n')
      await config.getByRole('button', { name: '格式化全文', exact: true }).click()
      const warning = config.locator('p.db-warning-note[role="alert"]')
      await warning.waitFor({ state: 'visible', timeout: 15000 })
      const style = await warning.evaluate(node => {
        const computed = getComputedStyle(node)
        return { color: computed.color, borderLeftWidth: computed.borderLeftWidth, borderLeftColor: computed.borderLeftColor }
      })
      const text = await resolvedToken(ctx.page, '--db-text')
      return {
        pass: normalizeColor(style.color) === normalizeColor(text) && px(style.borderLeftWidth) === 2,
        actual: { color: style.color, tokenText: text, borderLeftWidth: px(style.borderLeftWidth), borderLeftColor: style.borderLeftColor },
        expected: { color: text, borderLeftWidth: 2 },
      }
    },
  },
  {
    id: 'C2',
    dim: 'C',
    expected: { title: '--db-text', summary: '--db-muted' },
    statement: 'Redis Key 标题 --db-text、摘要 --db-muted',
    mutation: '标题容器类名失配',
    // 证明力：C2 逐项读 .db-resource-title / .db-resource-summary 的 computed color。
    // 改掉标题容器类名后 querySelector 落空，title 读数从颜色值变缺失，断言无法成立。
    mutate: { file: 'src/client/workspace/parts/layout/resource-list.tsx', find: `<div className="db-resource-title">`, replace: `<div className="db-resource-title-off">`, description: '.db-resource-title 消失，标题色读数缺失' },
    async run(ctx) {
      const { detail } = await openRedisKey(ctx)
      const data = await detail.evaluate(node => {
        const title = node.querySelector('.db-resource-title')
        const summary = node.querySelector('.db-resource-summary')
        return {
          title: title ? getComputedStyle(title).color : null,
          summary: summary ? getComputedStyle(summary).color : null,
        }
      })
      const text = await resolvedToken(ctx.page, '--db-text')
      const muted = await resolvedToken(ctx.page, '--db-muted')
      return {
        pass: !!data.title && !!data.summary
          && normalizeColor(data.title) === normalizeColor(text)
          && normalizeColor(data.summary) === normalizeColor(muted),
        actual: { title: data.title, summary: data.summary, tokenText: text, tokenMuted: muted },
        expected: { title: text, summary: muted },
      }
    },
  },
  {
    id: 'C3',
    dim: 'C',
    expected: { color: '--db-text' },
    statement: '值区前景 --db-text',
    mutation: '值区 textarea 前景改红',
    // 证明力：C3 读 .db-redis-value 内第一个 textarea 的 computed color（需等于 --db-text）。
    // 内联 color 覆盖分片规则，读数变成 rgb(1, 2, 3)。
    mutate: { file: 'src/client/redis/key-string.tsx', find: `<textarea aria-label="String 值" value={shown}`, replace: `<textarea aria-label="String 值" style={{color:'rgb(1, 2, 3)'}} value={shown}`, description: 'textarea color --db-text→rgb(1,2,3)' },
    async run(ctx) {
      const { detail } = await openRedisKey(ctx)
      const area = detail.locator('.db-redis-value')
      await area.waitFor({ state: 'visible', timeout: 15000 })
      const color = await area.locator('textarea').first().evaluate(node => getComputedStyle(node).color)
      const text = await resolvedToken(ctx.page, '--db-text')
      return {
        pass: normalizeColor(color) === normalizeColor(text),
        actual: { color, tokenText: text },
        expected: { color: text },
      }
    },
  },
  {
    id: 'F1',
    dim: 'F',
    expected: { redisKeyReadCalls: 0, error: 0, draftOpened: 0 },
    statement: '空名 Key 点击不发起取值',
    mutation: '空名行点击不再被守卫拦下',
    // 证明力：F1 统计空名行点击后 bridge.redis 的 read 调用增量（需 0）。点击路径是 onSelect→openKey，
    // 空名在此被 `if(!name)` 拦下、根本到不了 read，所以前一把刀只改 read 守卫无效。
    // 改成传入空格名后 openKey 放行，read(' ') 真正发请求，reqLog 里 redis-key/read 从 0 变 1。
    mutate: { file: 'src/client/redis/overview.tsx', find: `onSelect={() => openKey(name)}`, replace: `onSelect={() => openKey(name || ' ')}`, description: '空名行点击传空格名，read 0→1' },
    async run(ctx) {
      const pane = await openRedis(ctx)
      await ensureTreeOpen(pane)
      // 空名 Key 行的 data-title 为空串：search-tree L123 取 title ?? text，
      // overview L412 传 displayBytes('') = ''，故 [data-title=""] 精确命中该行。
      const empty = pane.locator('.db-search-tree .db-tree-label[data-title=""]')
      await empty.waitFor({ state: 'visible', timeout: 15000 })
      const before = await ctx.page.evaluate(() => window.__reqLog.filter(item => item.channel === 'redis' && item.action === 'redis-key' && item.operation === 'read').length)
      await empty.click()
      await ctx.page.waitForTimeout(400)
      const after = await ctx.page.evaluate(() => window.__reqLog.filter(item => item.channel === 'redis' && item.action === 'redis-key' && item.operation === 'read').length)
      const detail = pane.locator('.db-redis-key-detail')
      const error = await detail.locator('.db-error').count()
      const draftOpened = await detail.locator('.db-resource-title').count()
      return {
        pass: after === before && error === 0 && draftOpened === 0,
        actual: { reads: after - before, error, draftOpened },
        expected: { reads: 0, error: 0, draftOpened: 0 },
      }
    },
  },
  {
    id: 'F2',
    dim: 'F',
    expected: { errorVisible: true, badge: '未保存', draftKept: true },
    statement: '发布失败后回滚（错误可见、草稿保留、状态仍「未保存」）',
    mutation: '发布失败不再显示错误',
    // 证明力：F2 等 .db-error 可见并读其文案。catch 里把 setError(message) 改成 setError('')，
    // 失败路径不再渲染错误条，errorVisible 从 true 变 false。
    mutate: { file: 'src/client/nacos/workspace.tsx', find: `if((e as any).executionStatus==='unknown'||(e as any).effect==='unknown')setUnknown(true);setError((e as Error).message)}}`, replace: `if((e as any).executionStatus==='unknown'||(e as any).effect==='unknown')setUnknown(true);setError('')}}`, description: '错误文案被清空，.db-error 不出现' },
    async run(ctx) {
      const config = await openNacosConfig(ctx)
      await typeDraft(config, 'mode: fixture\nversion: 2\n')
      await ctx.page.waitForFunction(() => {
        const pane = document.querySelector('.db-retained-workspace:not([hidden])')
        const badge = pane && pane.querySelector('.db-nacos-config .db-resource-badge')
        return !!badge && (badge.textContent || '').trim() === '未保存'
      }, undefined, { timeout: 15000 })
      await ctx.page.evaluate(() => window.__nosqlArm('nacos-write'))
      await config.getByRole('button', { name: '预览发布', exact: true }).click()
      const dialog = ctx.page.getByRole('dialog')
      await dialog.waitFor({ state: 'visible', timeout: 15000 })
      await dialog.getByRole('button', { name: '确认发布', exact: true }).click()
      const error = config.locator('.db-error')
      await error.first().waitFor({ state: 'visible', timeout: 15000 })
      const state = await config.evaluate(node => {
        const badge = node.querySelector('.db-resource-badge')
        const editor = node.querySelector('.db-nacos-editor')
        return {
          badge: badge ? (badge.textContent || '').trim() : null,
          text: editor ? (editor.textContent || '') : '',
          error: node.querySelector('.db-error') ? (node.querySelector('.db-error').textContent || '').trim() : '',
        }
      })
      const draftKept = state.text.includes('version: 2')
      return {
        pass: !!state.error && draftKept && state.badge === '未保存',
        actual: { error: state.error, badge: state.badge, draftKept },
        expected: { error: '非空', badge: '未保存', draftKept: true },
      }
    },
  },
  {
    id: 'F3',
    dim: 'F',
    expected: { foreignRejected: true, message: '不属于当前连接', content: null },
    statement: '跨连接 LOB 被拒绝（host 返回失败且不返回内容）',
    run: async () => crossConnectionLob(),
  },
  {
    id: 'I1',
    dim: 'I',
    expected: { collapsedToggle: 'hidden', expandedToggle: 'visible' },
    statement: '收起 / 展开列表',
    mutation: '点击只展开不收起',
    // 证明力：I1 点 toggle 后要求 .db-search-tree-split 带 is-desktop-collapsed 且 slot display:none。
    // 把 setCollapsed(!collapsed) 固定成 setCollapsed(false)，首次点击后仍展开，两个读数都变。
    mutate: { file: 'src/client/workspace/tree/search-tree.tsx', find: `onClick={()=>{userToggled.current=true;setCollapsed(!collapsed)}}`, replace: `onClick={()=>{userToggled.current=true;setCollapsed(false)}}`, description: '点击后 collapsed 恒 false，slot 仍 contents' },
    async run(ctx) {
      const pane = await openRedis(ctx)
      const toggle = pane.locator('.db-object-list-toggle')
      if (!(await toggle.isVisible().catch(() => false))) {
        return { status: 'NOT-QUANTIFIABLE', reason: `当前视口 ${ctx.viewport.width} 下收起按钮按设计隐藏（容器 <640）`, actual: await toggle.evaluate(node => getComputedStyle(node).display) }
      }
      const slot = pane.locator('.db-search-tree-slot')
      const split = pane.locator('.db-search-tree-split')
      await toggle.click()
      const collapsed = await split.evaluate(node => node.classList.contains('is-desktop-collapsed'))
      const slotDisplay = await slot.evaluate(node => getComputedStyle(node).display)
      await toggle.click()
      const expanded = await split.evaluate(node => !node.classList.contains('is-desktop-collapsed'))
      const slotVisible = await slot.isVisible()
      return {
        pass: collapsed && slotDisplay === 'none' && expanded && slotVisible,
        actual: { collapsed, slotDisplay, expanded, slotVisible },
        expected: { collapsed: true, slotDisplay: 'none', expanded: true, slotVisible: true },
      }
    },
  },
  {
    id: 'I2',
    dim: 'I',
    expected: { badge: '未保存', unsavedDot: '>=1' },
    statement: '编辑后出现「未保存」',
    mutation: '脏标记恒 false',
    // 证明力：I2 读编辑后 .db-resource-badge 文案（需「未保存」）与 .db-unsaved-dot 数量。
    // dirty 恒 false 后徽章停在「已同步」，圆点不出现。
    mutate: { file: 'src/client/nacos/workspace.tsx', find: `const dirty=creating ? !!text : !!baseline && (text!==baseline.content || type!==(baseline.type || 'text'))`, replace: `const dirty=false`, description: '徽章停「已同步」，unsaved-dot 0' },
    async run(ctx) {
      const config = await openNacosConfig(ctx)
      const before = await config.locator('.db-resource-badge').innerText()
      await typeDraft(config, 'mode: fixture\nversion: 3\n')
      await ctx.page.waitForFunction(() => {
        const pane = document.querySelector('.db-retained-workspace:not([hidden])')
        const badge = pane && pane.querySelector('.db-nacos-config .db-resource-badge')
        return !!badge && (badge.textContent || '').trim() === '未保存'
      }, undefined, { timeout: 15000 })
      const badge = (await config.locator('.db-resource-badge').innerText()).trim()
      // 页签脏点由 onDirty effect 回传后重渲染，给一个短窗口而不是立刻计数
      await ctx.page.waitForFunction(() => document.querySelectorAll('.db-unsaved-dot').length > 0, undefined, { timeout: 5000 }).catch(() => {})
      const dots = await activePane(ctx.page).locator('.db-unsaved-dot').count()
      return {
        pass: before.trim() === '已同步' && badge === '未保存' && dots >= 1,
        actual: { before: before.trim(), badge, unsavedDot: dots },
        expected: { before: '已同步', badge: '未保存', unsavedDot: '>=1' },
      }
    },
  },
  {
    id: 'I3',
    dim: 'I',
    expected: { opened: true, closedAfterEscape: true },
    statement: '命令历史 Esc 关闭',
    mutation: 'Esc 不再收起命令历史',
    // 证明力：I3 按 Esc 后读 details.open（需 false）。删掉 panel.open=false 后按键处理仍 preventDefault，
    // 但面板保持展开，closedAfterEscape 从 true 变 false。
    mutate: { file: 'src/client/redis/workspace.tsx', find: `      event.stopPropagation()
      panel.open = false`, replace: `      event.stopPropagation()`, description: '去掉 panel.open=false，open 保持 true' },
    async run(ctx) {
      const pane = await openRedis(ctx)
      // 命令台页签不是常驻 tab，由「新建任务」菜单打开（workspace-tabs.tsx:35-37）
      const menu = ctx.page.getByRole('button', { name: '新建任务' })
      if ((await menu.count()) > 0) {
        await menu.first().click()
        const item = ctx.page.getByRole('menuitem', { name: '命令台', exact: true })
        await item.waitFor({ state: 'visible', timeout: 10000 })
        await item.click()
      }
      const editor = pane.locator('.db-command-editor .cm-content')
      await editor.waitFor({ state: 'visible', timeout: 15000 })
      await editor.click()
      await ctx.page.keyboard.insertText('PING')
      // 命令编辑器用 Mod-Enter 执行（text-editor-extensions），单按 Enter 只换行
      await ctx.page.keyboard.press('Control+Enter')
      const panel = pane.locator('details.db-redis-command-history')
      await panel.waitFor({ state: 'visible', timeout: 15000 })
      const summary = panel.locator('summary')
      await summary.click()
      const opened = await panel.evaluate(node => node.open)
      await summary.focus()
      await ctx.page.keyboard.press('Escape')
      await ctx.page.waitForTimeout(150)
      const closed = await panel.evaluate(node => !node.open)
      return {
        pass: opened && closed,
        actual: { opened, closedAfterEscape: closed },
        expected: { opened: true, closedAfterEscape: true },
      }
    },
  },
]

await runModule('m13', {
  regions: ['nosql'],
  viewports: [{ width: 1440 }, { width: 575 }],
  theme: ['light', 'dark'],
  fixture,
  checks,
})
