/**
 * m13 Redis / Nacos / Oracle 概览页 —— 验收用例草稿
 *
 * 状态：DRAFT。执行器 scripts/verify-modules/_runner.mjs 由 m00 交付，当前不存在，本文件不可直接运行。
 * 契约：.trae/documents/ui-verification/stage-c/E-每模块验收句.md §0 / §14（14 条：V5 / C3 / F3 / I3）。
 * 入口：npm run verify:m13（package.json 条目由 m00 统一登记）。
 *
 * 假定 ctx 形状（m00 落地时对齐）：
 *   ctx.page            Playwright Page
 *   ctx.viewport        '1440' | '575'（runner 遍历）
 *   ctx.theme           'light' | 'dark'（runner 遍历）
 *   ctx.openSource(id)  打开数据源工作区（'redis' | 'nacos'）
 *   ctx.requests        宿主调用记录 [{ source, method }]（可选，仅供 F1 旁证）
 *   ctx.failNext(call)  写操作失败注入（F2 需要，未提供时该条记 NOT-QUANTIFIABLE）
 *
 * 夹具需求：
 *   - Redis：可写实例，db0 预置 m13:string（200 字符长值）、m13:list、m13:hash、m13:zset、空名 Key
 *   - Nacos：可写实例，预置 m13-fixture 配置；版本接口不返回 md5（触发 best-effort 风险提示）
 *   - Oracle：仅 V4 / F3 需要；没有可写实例时记 NOT-QUANTIFIABLE 并写明原因，不计绿
 *
 * 坐标系：矩形与计算样式一律取 getBoundingClientRect / getComputedStyle；
 * 颜色期望值取运行时的设计 token（--db-text / --db-warn / --db-muted），不手抄实现实测值。
 */
import { runModule } from './_runner.mjs'

const TOKEN_ROOT = '.db-workbench'
const TOL = 1

const round = value => Math.round(Number(value) || 0)
const normalizeColor = value => String(value || '').replace(/\s+/g, '').toLowerCase()

/** 读取运行时的设计 token 解析值。 */
const token = (page, name) => page.evaluate(([root, key]) => {
  const node = document.querySelector(root)
  return node ? getComputedStyle(node).getPropertyValue(key).trim() : ''
}, [TOKEN_ROOT, name])

/** 读取元素的计算样式白名单 + 矩形，避免把整份 CSSStyleDeclaration 传回 Node。 */
const metrics = (locator, props) => locator.evaluate((node, keys) => {
  const style = getComputedStyle(node)
  const rect = node.getBoundingClientRect()
  return {
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
    clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
    clientHeight: node.clientHeight, scrollHeight: node.scrollHeight,
    style: Object.fromEntries(keys.map(key => [key, style[key]])),
  }
}, props)

/** 打开 Nacos 夹具配置页并等待真正落地（避免在空白工作区上断言）。 */
async function openNacosFixture(ctx) {
  await ctx.openSource('nacos')
  const config = ctx.page.locator('.db-search-tree [data-resource-id="m13-fixture"]')
  if (await config.count()) await config.first().click()
  else await ctx.page.getByTitle('m13-fixture').first().click()
  await ctx.page.locator('.db-resource-badge').first().waitFor({ state: 'visible' })
}

/** 打开 Redis 夹具 Key，返回详情区句柄。 */
async function openRedisKey(ctx, name) {
  await ctx.openSource('redis')
  await ctx.page.locator('.db-search-tree').getByText(name, { exact: true }).first().click()
  const detail = ctx.page.locator('.db-redis-key-detail')
  await detail.waitFor({ state: 'visible' })
  return detail
}

await runModule('m13', {
  regions: [],
  viewports: ['1440', '575'],
  theme: ['light', 'dark'],
  fixture: {
    redis: { db: 0, keys: ['m13:string', 'm13:list', 'm13:hash', 'm13:zset', ''] },
    nacos: { dataId: 'm13-fixture', group: 'DEFAULT_GROUP', content: 'mode: fixture\nversion: 1\n' },
    oracle: { optional: true, table: 'M13_CLOB', column: 'PAYLOAD' },
  },
  checks: [
    {
      id: 'V1', dim: 'V',
      expected: 'Redis 底栏高度 ≤39、scrollWidth ≤ clientWidth+1、底栏内按钮同处一行且不越界',
      designRef: 'E §14 V1（已裁决；控件 25 复用全局刻度）',
      // 变异：去掉 .db-tree-foot-note 的收缩限制 → 文本把按钮挤出底栏 → overflow>1 或按钮越界，本项红。
      run: async ({ page }) => {
        const foot = page.locator('.db-search-tree-foot')
        await foot.waitFor({ state: 'visible' })
        const box = await foot.evaluate(node => {
          const rect = node.getBoundingClientRect()
          return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, height: rect.height, clientWidth: node.clientWidth, scrollWidth: node.scrollWidth }
        })
        const buttons = await foot.locator('button').evaluateAll(nodes => nodes.map(node => {
          const rect = node.getBoundingClientRect()
          return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }
        }))
        const rows = new Set(buttons.map(item => round(item.top)))
        const inside = buttons.every(item => item.top >= box.y - TOL && item.bottom <= box.bottom + TOL && item.left >= box.x - TOL && item.right <= box.right + TOL)
        const actual = { height: round(box.height), overflow: box.scrollWidth - box.clientWidth, buttonRows: rows.size, buttonsInside: inside, buttons: buttons.length }
        return { actual, pass: actual.height <= 39 + TOL && actual.overflow <= TOL && actual.buttonRows === 1 && actual.buttonsInside }
      },
    },
    {
      id: 'V2', dim: 'V',
      expected: '搜索树底部留白与「收起列表」显示条件同源：split ≥640 → padding 28 且按钮可见；<640 → padding 0 且按钮 display:none',
      designRef: 'E §14 V2（已裁决）',
      // 变异：把 padding 规则从容器查询里挪出 → 窄抽屉出现 28px 空白带，本项红。
      run: async ({ page }) => {
        const data = await page.evaluate(() => {
          const split = document.querySelector('.db-search-tree-split')
          const tree = document.querySelector('.db-search-tree')
          const toggle = document.querySelector('.db-object-list-toggle')
          if (!split || !tree || !toggle) return null
          return {
            splitWidth: Math.round(split.getBoundingClientRect().width),
            padding: Math.round(parseFloat(getComputedStyle(tree).paddingBottom) || 0),
            toggleDisplay: getComputedStyle(toggle).display,
          }
        })
        if (!data) return { status: 'FAIL', actual: null, pass: false }
        const wide = data.splitWidth >= 640
        const pass = wide ? data.padding === 28 && data.toggleDisplay !== 'none' : data.padding === 0 && data.toggleDisplay === 'none'
        return { actual: data, expected: wide ? { padding: 28, toggleDisplay: '≠none' } : { padding: 0, toggleDisplay: 'none' }, pass }
      },
    },
    {
      id: 'V3', dim: 'V',
      expected: 'Nacos 配置发布/删除的 best-effort 并发风险提示渲染为 .db-warning-note，且带 2px 左指示条',
      designRef: 'E §14 V3（已裁决；项目记忆「Nacos best-effort 风险提示升级为 db-warning-note」）',
      // 变异：把提示换回 .db-info-note → 选择器命中失败，本项红。
      run: async ctx => {
        await openNacosFixture(ctx)
        await ctx.page.getByRole('button', { name: '预览发布' }).click()
        const dialog = ctx.page.getByRole('dialog')
        await dialog.waitFor({ state: 'visible' })
        const warning = dialog.locator('.db-warning-note')
        if (!(await warning.count())) {
          return { status: 'NOT-QUANTIFIABLE', reason: '夹具未触发 best-effort（版本接口返回了 md5 或实例不可用），无法产出该提示', pass: false }
        }
        const data = await metrics(warning.first(), ['borderLeftWidth', 'borderLeftStyle'])
        return { actual: data.style, pass: round(data.style.borderLeftWidth) === 2 && data.style.borderLeftStyle !== 'none' }
      },
    },
    {
      id: 'V4', dim: 'V',
      expected: 'Oracle 值面板对跨连接 LOB 引用显示「不属于当前连接」',
      designRef: 'E §14 V4（已裁决；源内文案以 host 返回为准）',
      // 变异：文案回退为「不属于当前会话」→ 文本断言红。
      run: async ctx => {
        await ctx.openSource('oracle')
        const message = ctx.page.locator('.db-object-home-detail .db-error, .db-object-home-detail [role="alert"]')
        const text = await message.first().textContent().catch(() => null)
        if (!text) return { status: 'NOT-QUANTIFIABLE', reason: '无 Oracle 可写实例 / 无 CLOB 夹具，跨连接 LOB 引用无法构造', pass: false }
        return { actual: text.trim(), pass: text.includes('不属于当前连接') }
      },
    },
    {
      id: 'V5', dim: 'V',
      expected: '575 宽下 Redis 值面板不横向溢出：详情区与值区 scrollWidth ≤ clientWidth+1',
      designRef: 'E §14 V5（已裁决）',
      // 变异：给值区加 white-space:pre 且不用内部滚动 → scrollWidth 溢出，本项红。
      run: async ctx => {
        if (ctx.viewport !== '575') return { status: 'SKIP', reason: '仅 575 组判定', pass: true }
        const detail = await openRedisKey(ctx, 'm13:string')
        const detailMetric = await metrics(detail, [])
        const bodyMetric = await metrics(detail.locator('.db-redis-key-body'), [])
        const actual = {
          detailOverflow: detailMetric.scrollWidth - detailMetric.clientWidth,
          bodyOverflow: bodyMetric.scrollWidth - bodyMetric.clientWidth,
        }
        return { actual, pass: actual.detailOverflow <= TOL && actual.bodyOverflow <= TOL }
      },
    },
    {
      id: 'C1', dim: 'C',
      expected: '警告类提示前景 = --db-text（非 color-mix 降档色），并保留 2px 琥珀左指示条',
      designRef: 'E §14 C1-C3（已裁决；项目记忆「.db-warning-note 前景恢复为 --db-text」）',
      // 变异：前景改成 color-mix(--db-text 60%, transparent) → 颜色不相等，本项红。
      run: async ctx => {
        await openNacosFixture(ctx)
        // 用前端可复现的校验警告（无效 YAML → 格式化失败）拿到 .db-warning-note，不依赖服务端并发状态。
        await ctx.page.locator('.db-nacos-editor').click()
        await ctx.page.keyboard.press('Control+A')
        await ctx.page.keyboard.type('mode: [unclosed\n')
        await ctx.page.getByRole('button', { name: '格式化全文' }).click()
        const warning = ctx.page.locator('.db-warning-note').first()
        await warning.waitFor({ state: 'visible' })
        const text = await token(ctx.page, '--db-text')
        const data = await metrics(warning, ['color', 'borderLeftWidth', 'borderLeftColor'])
        return { actual: { ...data.style, '--db-text': text }, pass: normalizeColor(data.style.color) === normalizeColor(text) && round(data.style.borderLeftWidth) === 2 }
      },
    },
    {
      id: 'C2', dim: 'C',
      expected: 'Redis Key 名标题前景 = --db-text，类型/TTL 摘要 = --db-muted',
      designRef: 'E §14 C1-C3（已裁决）',
      // 变异：标题色降到 --db-muted → 与 token 不相等，本项红。
      run: async ctx => {
        await openRedisKey(ctx, 'm13:string')
        const text = await token(ctx.page, '--db-text')
        const muted = await token(ctx.page, '--db-muted')
        const title = await metrics(ctx.page.locator('.db-redis-key-detail .db-resource-title').first(), ['color'])
        const summary = await metrics(ctx.page.locator('.db-redis-key-detail .db-resource-summary').first(), ['color'])
        const actual = { title: title.style.color, summary: summary.style.color, '--db-text': text, '--db-muted': muted }
        return { actual, pass: normalizeColor(actual.title) === normalizeColor(text) && normalizeColor(actual.summary) === normalizeColor(muted) }
      },
    },
    {
      id: 'C3', dim: 'C',
      expected: 'Redis 值区文本前景 = --db-text（textarea 与只读 pre 一致）',
      designRef: 'E §14 C1-C3（已裁决）',
      // 变异：值区使用 --db-muted → 颜色不等，本项红。
      run: async ctx => {
        const detail = await openRedisKey(ctx, 'm13:string')
        const text = await token(ctx.page, '--db-text')
        const value = detail.locator('.db-redis-value textarea, .db-redis-value .db-redis-key-pre').first()
        const data = await metrics(value, ['color'])
        return { actual: { color: data.style.color, '--db-text': text }, pass: normalizeColor(data.style.color) === normalizeColor(text) }
      },
    },
    {
      id: 'F1', dim: 'F',
      expected: '树中空名行被点击时不发起取值：详情区不出现「正在读取 Key…」或错误，且宿主无 key 读取调用',
      designRef: 'E §14 F1（已裁决）',
      // 变异：删掉 read()/openKey() 的空名守卫 → 详情区出现加载态，本项红。
      run: async ({ page, requests }) => {
        await page.locator('.db-search-tree').waitFor({ state: 'visible' })
        const index = await page.evaluate(() => {
          const rows = Array.from(document.querySelectorAll('.db-search-tree button'))
          return rows.findIndex(node => (node.textContent || '').trim() === '')
        })
        if (index < 0) return { status: 'NOT-QUANTIFIABLE', reason: '夹具未能产出空名 Key 行', pass: false }
        const before = Array.isArray(requests) ? requests.filter(item => /key.*read|read.*key/i.test(`${item.source}.${item.method}`)).length : null
        await page.locator('.db-search-tree button').nth(index).click()
        const detail = page.locator('.db-redis-key-detail')
        await page.waitForTimeout(300)
        const loading = await detail.getByText('正在读取 Key…').count()
        const error = await detail.locator('.db-error, [role="alert"]').count()
        const after = Array.isArray(requests) ? requests.filter(item => /key.*read|read.*key/i.test(`${item.source}.${item.method}`)).length : null
        const expected = { loading: 0, error: 0, readCalls: before }
        const actual = { loading, error, readCalls: after }
        return { actual, expected, pass: loading === 0 && error === 0 && (before === null || after === before) }
      },
    },
    {
      id: 'F2', dim: 'F',
      expected: '配置发布失败后回滚：错误可见、草稿内容保留、状态仍为「未保存」、不出现成功态',
      designRef: 'E §14 F2（已裁决）',
      // 变异：失败分支里清空草稿或把状态置为已同步 → 本项红。
      run: async ctx => {
        if (typeof ctx.failNext !== 'function') return { status: 'NOT-QUANTIFIABLE', reason: 'runner 未提供写操作失败注入（ctx.failNext）', pass: false }
        await openNacosFixture(ctx)
        const editor = ctx.page.locator('.db-nacos-editor')
        await editor.click()
        await ctx.page.keyboard.press('Control+A')
        await ctx.page.keyboard.type('mode: fixture\nversion: 2\n')
        ctx.failNext('nacos.publish')
        await ctx.page.getByRole('button', { name: '预览发布' }).click()
        await ctx.page.getByRole('dialog').getByRole('button', { name: '确认发布' }).click()
        await ctx.page.locator('.db-error, [role="alert"]').first().waitFor({ state: 'visible' })
        const badge = (await ctx.page.locator('.db-resource-badge').first().textContent() || '').trim()
        const kept = (await editor.textContent() || '').includes('version: 2')
        const actual = { badge, draftKept: kept }
        return { actual, pass: kept && badge === '未保存' }
      },
    },
    {
      id: 'F3', dim: 'F',
      expected: '跨连接 LOB 引用被拒绝：host 返回失败且不返回内容',
      designRef: 'E §14 F3（已裁决；项目记忆「LOB 归属键统一 connection.id」）',
      // 变异：归属键退回 conversationId → 拒绝失效，本项红。
      run: async ctx => {
        if (!ctx.oracleRef) return { status: 'NOT-QUANTIFIABLE', reason: '无 Oracle 双连接夹具，无法构造跨连接 LOB 引用', pass: false }
        const result = await ctx.oracleRef('M13_CLOB', 'PAYLOAD', { fromOtherConnection: true })
        return { actual: result, pass: result.ok === false && !result.value }
      },
    },
    {
      id: 'I1', dim: 'I',
      expected: '点击「收起列表」后列表隐藏，再点「展开列表」恢复',
      designRef: 'E §14 I1（已裁决）',
      // 变异：把 toggle 的 onClick 去掉 → class 不变，本项红。
      run: async ctx => {
        await ctx.openSource('redis')
        const split = ctx.page.locator('.db-search-tree-split')
        const toggle = ctx.page.locator('.db-object-list-toggle')
        await toggle.click()
        const collapsed = await split.evaluate(node => node.classList.contains('is-desktop-collapsed'))
        const hidden = await ctx.page.locator('.db-search-tree-slot').evaluate(node => getComputedStyle(node).display === 'none')
        await toggle.click()
        const expanded = await split.evaluate(node => !node.classList.contains('is-desktop-collapsed'))
        return { actual: { collapsed, hidden, expanded }, pass: collapsed && hidden && expanded }
      },
    },
    {
      id: 'I2', dim: 'I',
      expected: '编辑 Nacos 配置后出现「未保存」标记（资源状态 + 页签脏点）',
      designRef: 'E §14 I2（已裁决）',
      // 变异：dirty 恒 false → 标记不出现，本项红。
      run: async ctx => {
        await openNacosFixture(ctx)
        const editor = ctx.page.locator('.db-nacos-editor')
        const before = (await ctx.page.locator('.db-resource-badge').first().textContent() || '').trim()
        await editor.click()
        await ctx.page.keyboard.press('Control+A')
        await ctx.page.keyboard.type('mode: fixture\nversion: 9\n')
        await ctx.page.waitForTimeout(100)
        const after = (await ctx.page.locator('.db-resource-badge').first().textContent() || '').trim()
        const dot = await ctx.page.locator('.db-unsaved-dot').count()
        return { actual: { before, after, dot }, pass: after === '未保存' && dot > 0 }
      },
    },
    {
      id: 'I3', dim: 'I',
      expected: '命令历史面板展开后按 Esc 关闭，且焦点仍在面板内（不误关外层）',
      designRef: 'E §14 I3（已裁决）',
      // 变异：删掉 details 的 onKeyDown → Esc 后 open 仍为 true，本项红。
      run: async ctx => {
        await ctx.openSource('redis')
        await ctx.page.getByRole('tab', { name: '命令台' }).click()
        await ctx.page.locator('.db-command-editor').click()
        await ctx.page.keyboard.type('PING')
        await ctx.page.keyboard.press('Enter')
        const panel = ctx.page.locator('details.db-redis-command-history')
        await panel.waitFor({ state: 'visible' })
        await panel.locator('summary').click()
        const opened = await panel.evaluate(node => node.open)
        await ctx.page.keyboard.press('Escape')
        const closed = await panel.evaluate(node => !node.open)
        return { actual: { opened, closed }, pass: opened && closed }
      },
    },
  ],
})
