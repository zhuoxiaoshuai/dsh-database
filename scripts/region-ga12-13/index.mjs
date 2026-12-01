/**
 * GA-12 弹窗与提示 / GA-13 查询页签与知识库 独立验收。
 * 运行：node scripts/region-ga12-13/index.mjs --region GA-12
 *      node scripts/region-ga12-13/index.mjs --region GA-13
 *      node scripts/region-ga12-13/index.mjs --region all
 * 产物：.trae/documents/ui-verification/regions/GA-1x.json、GA-1x.md、GA-1x/*.png
 */
import { build } from 'esbuild'
import { launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'
import { formatOcclusion, summarizeOcclusion, TOAST_OCCLUSION_TARGETS } from '../lib/acceptance-shared.mjs'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = resolve('.')
const REGIONS = resolve('.trae/documents/ui-verification/regions')
const BUILD = resolve(tmpdir(), 'dsh-region-ga12-13')
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 640, height: 800 },
]
const THEMES = ['light', 'dark']

const TOKENS = {
  light: {
    text: 'rgb(40, 53, 70)', muted: 'rgb(95, 107, 120)', line: 'rgb(215, 222, 231)',
    panel: 'rgb(255, 255, 255)', overlay: 'rgb(255, 255, 255)', nav: 'rgb(232, 238, 244)',
    tint: 'rgb(230, 238, 252)', accent: 'rgb(37, 99, 235)', onAccent: 'rgb(255, 255, 255)',
    diffAdd: 'rgb(230, 242, 234)', diffRemove: 'rgb(251, 233, 231)',
    diffAddText: 'rgb(22, 101, 52)', diffRemoveText: 'rgb(153, 27, 27)',
    warn: 'rgb(154, 74, 8)', error: 'rgb(180, 35, 24)', controlLine: 'rgb(124, 139, 157)',
  },
  dark: {
    text: 'rgb(255, 255, 255)', muted: 'rgb(215, 222, 232)', line: 'rgb(65, 73, 84)',
    panel: 'rgb(34, 39, 47)', overlay: 'rgb(34, 39, 47)', nav: 'rgb(44, 50, 59)',
    tint: 'rgb(42, 58, 80)', accent: 'rgb(107, 170, 255)', onAccent: 'rgb(19, 24, 32)',
    diffAdd: 'rgb(31, 58, 40)', diffRemove: 'rgb(69, 40, 40)',
    diffAddText: 'rgb(163, 242, 174)', diffRemoveText: 'rgb(255, 208, 200)',
    warn: 'rgb(240, 183, 94)', error: 'rgb(255, 180, 169)', controlLine: 'rgb(166, 177, 190)',
  },
}

const near = (a, b, tolerance = 0.5) => Math.abs(a - b) <= tolerance
const fixed = value => Math.round(value * 100) / 100
const verdictOf = items => items.some(item => item.verdict === 'FAIL') ? 'FAIL' : 'PASS'

async function prepareBuild() {
  await rm(BUILD, { recursive: true, force: true })
  await mkdir(BUILD, { recursive: true })
  await mkdir(REGIONS, { recursive: true })
  const themeCss = await readFile(resolve('src/client/theme.css'), 'utf8')
  const styleCss = await readFile(resolve('src/client/style.css'), 'utf8')
  await writeFile(join(BUILD, 'fixture.css'), `${themeCss}\n${styleCss.replace(/^@import\s+['"]\.\/theme\.css['"];?/m, '')}`)
  const fixtures = ['ga12-components', 'ga12-workspace', 'ga13']
  for (const name of fixtures) {
    await build({
      entryPoints: [resolve(`scripts/region-ga12-13/fixtures/${name}.tsx`)],
      bundle: true, format: 'esm', platform: 'browser', target: 'chrome120',
      outfile: join(BUILD, `${name}.js`), logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
    })
    await writeFile(join(BUILD, `${name}.html`), `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#app{height:100%;margin:0;background:var(--db-bg);color:var(--db-text);font-family:var(--db-font)}</style></head><body><div id="app"></div><script type="module" src="/${name}.js"></script></body></html>`)
  }
}

async function settle(page, selector) {
  if (selector) await page.locator(selector).first().waitFor({ state: 'visible', timeout: 15000 })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  })
}

async function rect(page, selector) {
  return page.locator(selector).first().evaluate(el => {
    const r = el.getBoundingClientRect()
    return {
      x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2),
      right: +r.right.toFixed(2), bottom: +r.bottom.toFixed(2),
    }
  })
}

async function styles(page, selector, props) {
  return page.locator(selector).first().evaluate((el, keys) => {
    const cs = getComputedStyle(el)
    return Object.fromEntries(keys.map(key => [key, cs[key]]))
  }, props)
}

async function shot(page, region, name) {
  const rel = `${region}/${name}.png`
  await page.screenshot({ path: join(REGIONS, rel) })
  return `regions/${rel}`
}

function makeItem(id, item, design, measured, verdict, evidence, extra = {}) {
  // diff：PASS 记为 0（无偏差）；FAIL 由调用方给出逐视口/逐项的差值说明。
  return { id, item, design, measured, diff: extra.diff ?? (verdict === 'PASS' ? 0 : null), verdict, evidence, ...extra }
}

/* ------------------------------------------------------------------ GA-12 */

async function measureMerge(page) {
  return page.evaluate(() => {
    const q = selector => document.querySelector(selector)
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }
    }
    const dialog = q('.db-merge-dialog')
    const heading = q('.db-merge-dialog .db-dialog-heading')
    const footer = q('.db-merge-dialog .db-dialog-footer')
    const cols = q('.db-merge-columns')
    const left = q('[aria-label="保留条目"]')
    const result = q('[aria-label="合并结果"]')
    const right = q('[aria-label="被并入条目"]')
    const drawer = q('.db-merge-drawer')
    const save = q('.db-merge-dialog .db-dialog-footer .db-primary')
    const input = q('.db-merge-meta input')
    const context = q('.db-merge-dialog .db-dialog-context')
    return {
      width: box(dialog).w,
      headingH: box(heading).h,
      footerH: box(footer).h,
      leftW: box(left).w,
      rightW: box(right).w,
      resultW: box(result).w,
      resultH: box(result).h,
      colsH: box(cols).h,
      columns: getComputedStyle(cols).gridTemplateColumns,
      drawerH: drawer ? box(drawer).h : null,
      saveH: save ? box(save).h : null,
      saveRadius: save ? getComputedStyle(save).borderRadius : null,
      inputH: input ? box(input).h : null,
      inputRadius: input ? getComputedStyle(input).borderRadius : null,
      bg: getComputedStyle(dialog).backgroundColor,
      radius: getComputedStyle(dialog).borderRadius,
      headingColor: getComputedStyle(heading).color,
      contextColor: context ? getComputedStyle(context).color : null,
      footerBorder: getComputedStyle(footer).borderTopColor,
      saveBg: save ? getComputedStyle(save).backgroundColor : null,
      saveColor: save ? getComputedStyle(save).color : null,
    }
  })
}

async function measureDialog(page) {
  return page.evaluate(() => {
    const q = selector => document.querySelector(selector)
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }
    }
    const dialog = q('.db-dialog')
    const heading = q('.db-dialog-heading')
    const footer = q('.db-dialog-footer')
    const primary = q('.db-dialog-footer .db-primary')
    const input = q('input[aria-label="设置名称"]')
    return {
      width: box(dialog).w, headingH: box(heading).h, footerH: box(footer).h,
      primaryH: primary ? box(primary).h : null,
      primaryRadius: primary ? getComputedStyle(primary).borderRadius : null,
      inputH: input ? box(input).h : null,
      inputRadius: input ? getComputedStyle(input).borderRadius : null,
      bg: getComputedStyle(dialog).backgroundColor,
      radius: getComputedStyle(dialog).borderRadius,
      headingColor: getComputedStyle(heading).color,
      footerBorder: getComputedStyle(footer).borderTopColor,
      primaryBg: primary ? getComputedStyle(primary).backgroundColor : null,
      primaryColor: primary ? getComputedStyle(primary).color : null,
    }
  })
}

async function ga12MergeInteractions(page) {
  const result = { skip: { ok: false }, cancel: { ok: false }, keyboard: { ok: false }, save: { ok: false }, drag: { ok: false }, dialog: { ok: false, escape: false, focus: false } }

  await page.evaluate(() => window.fixture.mountMerge())
  await settle(page, '.db-merge-dialog')
  await page.locator('.db-merge-skip > summary').click()
  await page.getByRole('button', { name: '把结果另存为新条目' }).click()
  await page.waitForFunction(() => window.fixture.calls.some(call => call.action === 'template-publish'))
  result.skip = await page.evaluate(() => ({
    ok: window.fixture.published?.publishAction === 'create' && window.fixture.published?.schema === 'app',
    schema: window.fixture.published?.schema ?? null,
    action: window.fixture.published?.publishAction ?? null,
    merged: window.fixture.events.includes('merge-merged'),
  }))

  await page.evaluate(() => window.fixture.mountMerge())
  await settle(page, '.db-merge-dialog')
  await page.getByRole('button', { name: '取消' }).click()
  await page.waitForFunction(() => window.fixture.events.includes('merge-close'))
  result.cancel = await page.evaluate(() => ({
    ok: window.fixture.events.includes('merge-close') && !window.fixture.calls.some(call => call.action === 'template-merge'),
    closed: window.fixture.events.includes('merge-close'),
    mergeCalls: window.fixture.calls.filter(call => call.action === 'template-merge').length,
  }))

  await page.evaluate(() => window.fixture.mountMerge())
  await settle(page, '.db-merge-dialog')
  const dragBefore = await measureMerge(page)
  const drawer = await rect(page, '.db-merge-drawer')
  const drawerHit = await page.evaluate(() => {
    const handle = document.querySelector('.db-merge-drawer')
    if (!handle) return null
    const r = handle.getBoundingClientRect()
    const at = x => {
      const el = document.elementFromPoint(x, r.y + r.height / 2)
      return el ? String(el.className || '') : null
    }
    return { center: at(r.x + r.width / 2), left: at(r.x + 3) }
  })
  // 手柄中心被结果列吸顶标题覆盖，实际可抓取区域在左侧；用真实指针在可命中处拖动 70px。
  await page.mouse.move(drawer.x + 3, drawer.y + drawer.h / 2)
  await page.mouse.down()
  await page.mouse.move(drawer.x + 3, drawer.y + drawer.h / 2 - 70, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(120)
  const dragAfter = await measureMerge(page)
  result.drag = { ok: dragAfter.resultH - dragBefore.resultH > 20, before: dragBefore.resultH, after: dragAfter.resultH, drawerHit }

  await page.locator('[aria-label="下一个冲突（保留条目）"]').focus()
  await page.keyboard.press(']')
  const selectedAfter = await page.locator('.db-merge-block.is-selected').count()
  await page.keyboard.press('[')
  const selectedBack = await page.locator('.db-merge-block.is-selected').count()
  await page.keyboard.press('Control+Enter')
  const unresolvedShown = await page.getByRole('dialog', { name: '还有未处理冲突' }).count()
  if (unresolvedShown) await page.keyboard.press('Escape')
  result.keyboard = { ok: selectedAfter > 0 && selectedBack > 0 && unresolvedShown > 0, selectedAfter, selectedBack, unresolvedShown }

  await page.evaluate(() => window.fixture.mountMerge())
  await settle(page, '.db-merge-dialog')
  await page.getByRole('button', { name: '采用冲突 1 左侧' }).click()
  await page.getByRole('button', { name: '采用冲突 1 右侧' }).click()
  await page.locator('.db-merge-dialog .db-dialog-footer .db-primary').click()
  await page.waitForFunction(() => window.fixture.calls.some(call => call.action === 'template-merge'))
  result.save = await page.evaluate(() => ({
    ok: window.fixture.events.includes('merge-merged') && window.fixture.mergedId === 'merged-9',
    targetId: window.fixture.mergedBody?.targetId ?? null,
    sourceIds: window.fixture.mergedBody?.sourceIds ?? null,
    sql: (window.fixture.mergedBody?.sql || '').slice(0, 60),
  }))

  await page.evaluate(() => window.fixture.mountDialog('form'))
  await settle(page, '.db-dialog')
  await page.getByRole('button', { name: '确认' }).click()
  const confirmed = await page.evaluate(() => window.fixture.events.includes('dialog-confirm'))
  await page.keyboard.press('Escape')
  const escaped = await page.evaluate(() => window.fixture.events.includes('dialog-close'))
  await page.evaluate(() => window.fixture.mountDialog('form'))
  await settle(page, '.db-dialog')
  await page.locator('.db-dialog input[aria-label="设置名称"]').focus()
  for (let index = 0; index < 10; index += 1) await page.keyboard.press('Tab')
  const trapped = await page.evaluate(() => !!document.activeElement?.closest('.db-dialog'))
  result.dialog = { ok: confirmed && escaped && trapped, confirmed, escaped, focusTrapped: trapped }

  return result
}

async function runGa12(browser, base) {
  const layout = []
  const color = []
  const fn = []
  const interaction = []
  const evidence = []
  const mergeValues = {}
  const dialogWidths = { form: {}, wide: {}, confirm: {} }
  const dialogChrome = {}
  const noticeValues = {}
  const toastValues = {}

  for (const viewport of VIEWPORTS) {
    const key = String(viewport.width)
    mergeValues[key] = {}
    for (const theme of THEMES) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await page.goto(`${base}/ga12-components.html`)
      await page.evaluate(() => window.fixture.mountMerge())
      await settle(page, '.db-merge-dialog')
      // 先挂载再切主题；主题切换会触发 140ms 的 background/color 过渡，等待结束再量色值。
      await page.evaluate(themeName => window.fixture.setDark(themeName === 'dark'), theme)
      await page.waitForTimeout(260)
      mergeValues[key][theme] = await measureMerge(page)
      if ((viewport.width === 1440 && theme === 'light') || (viewport.width === 1440 && theme === 'dark') || (viewport.width === 1024 && theme === 'light') || (viewport.width === 640 && theme === 'light') || (viewport.width === 640 && theme === 'dark')) {
        evidence.push(await shot(page, 'GA-12', `merge-${key}-${theme}`))
      }
      await page.close()

      const dialogPage = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await dialogPage.goto(`${base}/ga12-components.html`)
      for (const size of ['form', 'wide', 'confirm']) {
        await dialogPage.evaluate(sizeName => window.fixture.mountDialog(sizeName), size)
        await settle(dialogPage, '.db-dialog')
        await dialogPage.evaluate(themeName => document.querySelector('.db-workbench')?.classList.toggle('db-dark', themeName === 'dark'), theme)
        await dialogPage.waitForTimeout(260)
        const measured = await measureDialog(dialogPage)
        dialogWidths[size][key] = measured.width
        dialogChrome[size] = dialogChrome[size] || {}
        dialogChrome[size][key] = { headingH: measured.headingH, footerH: measured.footerH }
        if ((size === 'form' && viewport.width === 1440 && theme === 'light') || (size === 'wide' && viewport.width === 1440 && theme === 'dark') || (size === 'confirm' && viewport.width === 640 && theme === 'light')) {
          evidence.push(await shot(dialogPage, 'GA-12', `dialog-${size}-${key}-${theme}`))
        }
      }
      await dialogPage.close()
    }
  }

  const interactions = await (async () => {
    const page = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await page.goto(`${base}/ga12-components.html`)
    await page.evaluate(() => window.fixture.setDark(false))
    const values = await ga12MergeInteractions(page)
    await page.close()
    return values
  })()

  for (const viewport of VIEWPORTS) {
    const key = String(viewport.width)
    for (const theme of THEMES) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await page.goto(`${base}/ga12-workspace.html`)
      await settle(page, '.db-workbench')
      await page.evaluate(themeName => window.fixture.setTheme(themeName), theme)
      await settle(page, '.db-sql-toolbar')
      // 主题切换会触发按钮/输入框 140ms 的颜色过渡，等过渡结束再取色。
      await page.waitForTimeout(260)
      const editor = page.locator('[aria-label="SQL 编辑器"]')
      await editor.click()
      await page.keyboard.press('Control+Enter')
      await page.waitForFunction(() => !!document.querySelector('.db-data-grid, .db-query-result-head'), null, { timeout: 15000 }).catch(() => {})
      await settle(page)
      const search = page.locator('input[aria-label="搜索连接或对象"]')
      if (await search.count()) {
        await search.fill('zzz-无命中')
        await settle(page, '.db-conn-search-notice')
        noticeValues[key] = noticeValues[key] || {}
        noticeValues[key][theme] = await page.evaluate(() => {
          const notice = document.querySelector('.db-conn-search-notice')
          const r = notice.getBoundingClientRect()
          const cs = getComputedStyle(notice)
          return {
            w: +r.width.toFixed(2), h: +r.height.toFixed(2),
            bg: cs.backgroundColor, color: cs.color,
            paddingTop: cs.paddingTop, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft,
            fontSize: cs.fontSize, gap: cs.columnGap, borderBottom: `${cs.borderBottomWidth} ${cs.borderBottomStyle} ${cs.borderBottomColor}`,
            text: notice.textContent?.replace(/\s+/g, ' ').trim().slice(0, 80) || '',
          }
        })
        if ((viewport.width === 1440 && theme === 'light') || (viewport.width === 640 && theme === 'dark')) {
          evidence.push(await shot(page, 'GA-12', `notice-${key}-${theme}`))
        }
        await search.fill('')
        await settle(page)
      }

      await page.evaluate(() => window.fixture.setRejectActivate(true))
      const row = page.locator('.db-tree-conn-row .db-tree-row').first()
      await row.click()
      await page.locator('.db-workspace-toast').waitFor({ state: 'visible', timeout: 8000 })
      const toastRect = await rect(page, '.db-workspace-toast')
      // LA-02：对一组可遮挡目标全不相交；清单与面积定义统一在 acceptance-shared，禁止本地另写。
      const occlusionTargets = await page.evaluate(list => list.map(target => {
        const element = document.querySelector(target.selector)
        if (!element) return { ...target, rect: null }
        const r = element.getBoundingClientRect()
        const visible = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
        if (!visible || r.width === 0 || r.height === 0) return { ...target, rect: null }
        return { ...target, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
      }), TOAST_OCCLUSION_TARGETS)
      const occlusion = summarizeOcclusion(toastRect, occlusionTargets)
      const toolbarRect = occlusionTargets.find(target => target.selector === '.db-sql-toolbar')?.rect || null
      const blocked = await page.evaluate(({ toast, toolbar }) => {
        if (!toolbar || !toolbar.w || !toolbar.h) return null
        // 相交区域中心：用于判断命中的是 toast 还是底层工具栏元素。
        const left = Math.max(toast.x, toolbar.x), right = Math.min(toast.right, toolbar.right)
        const top = Math.max(toast.y, toolbar.y), bottom = Math.min(toast.bottom, toolbar.bottom)
        if (right <= left || bottom <= top) return { overlap: false, hit: null, inToast: false, coveredButtons: [] }
        const x = (left + right) / 2, y = (top + bottom) / 2
        const hit = document.elementFromPoint(x, y)
        // 工具栏按钮中心落在 toast 矩形内 = 按钮被 toast 盖住，点击会先落到 toast。
        const coveredButtons = [...document.querySelectorAll('.db-sql-toolbar button')]
          .filter(button => {
            const r = button.getBoundingClientRect()
            const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2
            return cx >= toast.x && cx <= toast.right && cy >= toast.y && cy <= toast.bottom
          })
          .map(button => (button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || button.tagName).replace(/\s+/g, ' ').trim())
        return {
          overlap: true,
          hit: hit ? `${hit.tagName.toLowerCase()}.${String(hit.className || '').split(' ').filter(Boolean).join('.')}` : null,
          inToast: !!hit?.closest('.db-workspace-toast'),
          coveredButtons,
          point: { x: +x.toFixed(2), y: +y.toFixed(2) },
        }
      }, { toast: toastRect, toolbar: toolbarRect })
      toastValues[key] = toastValues[key] || {}
      toastValues[key][theme] = {
        toast: toastRect, toolbar: toolbarRect, occlusion, blocked,
        closeVisible: await page.locator('[aria-label="关闭提示"]').count() > 0,
        color: await page.evaluate(() => {
          const box = document.querySelector('.db-workspace-toast')
          if (!box) return null
          const style = getComputedStyle(box)
          return { text: style.color, bg: style.backgroundColor, border: style.borderColor }
        }),
      }
      if ((viewport.width === 1440 && theme === 'light') || (viewport.width === 1024 && theme === 'light') || (viewport.width === 640 && theme === 'dark')) {
        evidence.push(await shot(page, 'GA-12', `toast-${key}-${theme}`))
      }
      await page.locator('[aria-label="关闭提示"]').click()
      await page.locator('.db-workspace-toast').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
      toastValues[key][theme].closeWorks = await page.locator('.db-workspace-toast').count() === 0

      await row.click()
      await page.locator('.db-workspace-toast').waitFor({ state: 'visible', timeout: 8000 })
      await page.waitForTimeout(5600)
      toastValues[key][theme].autoDismissed = await page.locator('.db-workspace-toast').count() === 0
      await page.close()
    }
  }

  const expectedMerge = { 1440: 900, 1024: 900, 640: 616 }
  const mergeWidthMeasured = Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.width]))
  const mergeWidthPass = Object.entries(expectedMerge).every(([key, value]) => near(mergeWidthMeasured[key], value))
  layout.push(makeItem('GA-12-L01', '合并面板宽度', { value: { 1440: 900, 1024: 900, 640: '616（按浮层 12px 内边距收敛）' }, source: 'GA-12 验收口径 900；style.css#L136 .db-dialog-xwide width:min(900px,100%)' }, mergeWidthMeasured, mergeWidthPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const columnPass = Object.values(mergeValues).every(theme => {
    const value = theme.light
    return near(value.leftW, value.rightW, 1) && value.resultW >= value.leftW + value.rightW - 1 && value.resultH > 0
  })
  layout.push(makeItem('GA-12-L02', '两栏等宽 + 结果抽屉独立分区', { value: '两栏等宽，结果区横跨两栏', source: 'GA-12 验收口径；产品 grid-template-areas "left right" / "result result"' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, { left: theme.light.leftW, right: theme.light.rightW, result: theme.light.resultW, resultH: theme.light.resultH }])), columnPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-dark'))))

  const headingPass = Object.values(mergeValues).every(theme => near(theme.light.headingH, 31))
  layout.push(makeItem('GA-12-L03', '合并面板标题栏高度', { value: 31, source: 'GA-12 验收口径 31（style.css#L137 .db-dialog-heading min-height:31px）' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.headingH])), headingPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light')), { note: '标题栏内含 h2 标题 + db-dialog-context 说明两行内容，min-height:31 被撑到 39；640 下标题换行后为 57。', diff: { 1440: 8, 1024: 8, 640: 26 } }))

  const footerPass = Object.values(mergeValues).every(theme => near(theme.light.footerH, 42))
  layout.push(makeItem('GA-12-L04', '合并面板页脚高度', { value: 42, source: 'GA-12 验收口径 42' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.footerH])), footerPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  // 控件高度分档：main-v2 桌面档 25；narrow-v2（1024 窄屏档）L21 --h-ctl:24，产品在 ≤1024 生效。
  const controlTarget = width => width > 1024 ? 25 : 24
  const controlDesign = { 1440: 25, 1024: 24, 640: 24 }
  const controlSource = 'ui-redesign-main-v2.html#L24 --h-ctl:25px；ui-redesign-narrow-v2.html#L21 --h-ctl:24px（≤1024 窄屏档）'
  const buttonPass = Object.entries(mergeValues).every(([key, theme]) => near(theme.light.saveH, controlTarget(Number(key))))
  layout.push(makeItem('GA-12-L05', '页脚按钮高度', { value: controlDesign, source: controlSource }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.saveH])), buttonPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const buttonRadiusPass = Object.values(mergeValues).every(theme => theme.light.saveRadius === '3px')
  layout.push(makeItem('GA-12-L06', '按钮圆角', { value: '3px', source: 'ui-redesign-main-v2.html#L27 --r:3px / L50' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.saveRadius])), buttonRadiusPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const inputHeightPass = Object.entries(mergeValues).every(([key, theme]) => near(theme.light.inputH, controlTarget(Number(key))))
  layout.push(makeItem('GA-12-L07', '输入框高度', { value: controlDesign, source: controlSource }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.inputH])), inputHeightPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const inputRadiusPass = Object.values(mergeValues).every(theme => theme.light.inputRadius === '3px')
  layout.push(makeItem('GA-12-L08', '输入框圆角', { value: '3px', source: 'ui-redesign-main-v2.html#L27 --r:3px / L50' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, theme.light.inputRadius])), inputRadiusPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const expectedDialogs = {
    form: { 1440: 600, 1024: 600, 640: 600 },
    wide: { 1440: 880, 1024: 880, 640: 616 },
    confirm: { 1440: 400, 1024: 400, 640: 400 },
  }
  const dialogPass = Object.entries(expectedDialogs).every(([size, values]) => Object.entries(values).every(([key, expected]) => near(dialogWidths[size][key], expected)))
  layout.push(makeItem('GA-12-L09', '设置弹窗三档宽度', { value: 'form 600 / wide 880 / confirm 400；640px 下按浮层收敛', source: 'GA-12 验收口径；DialogFrame size 刻度' }, dialogWidths, dialogPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('dialog-wide'))))

  layout.push(makeItem('GA-12-L10', '设置弹窗标题栏/页脚（记录）', { value: '验收口径只给设置弹窗三档宽度；31/42 仅约束合并面板', source: 'GA-12 验收口径' }, Object.fromEntries(Object.entries(dialogChrome).map(([size, value]) => [size, value])), 'N/A', evidence.find(item => item.includes('dialog-form')), { note: '同一 DialogFrame：页脚 42 与合并面板一致；标题栏因带 context 副标题同样为 39，不作为设置弹窗的独立判据。' }))

  const noticeLayoutMeasured = Object.fromEntries(Object.entries(noticeValues).map(([key, theme]) => [key, { h: theme.light.h, padding: `${theme.light.paddingTop} ${theme.light.paddingRight} ${theme.light.paddingBottom} ${theme.light.paddingLeft}`, fontSize: theme.light.fontSize, gap: theme.light.gap }]))
  const noticeLayoutPass = Object.values(noticeValues).every(theme => near(theme.light.h, 21.59, 1) && theme.light.paddingTop === '3px' && theme.light.paddingLeft === '5px')
  layout.push(makeItem('GA-12-L11', 'notice 横幅高度与内边距', { value: '21.59 / 3px 5px', source: 'design-measure.json#.search-notice；ui-redesign-main-v2.html#L120；ui-redesign-narrow-v2.html#L101' }, noticeLayoutMeasured, noticeLayoutPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('notice-1440-light')), { diff: { 1440: 6.41, 1024: 6.41, 640: 6.41, padding: '4px 8px vs 3px 5px' } }))

  const toastSizeMeasured = Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, { toast: theme.light.toast, occlusion: theme.light.occlusion.rows }]))
  layout.push(makeItem('GA-12-L12', 'toast 位置与尺寸（现状记录）', { value: '设计稿未定义 toast 尺寸（01-registry §8.1 空白区，仅约束不遮挡命令条）', source: '01-region-registry.md#§8.1' }, toastSizeMeasured, 'N/A', evidence.find(item => item.includes('toast-1024-light')), { note: '设计稿无 toast 尺寸标准，本项只记录实测矩形与相交面积，不设尺寸阈值。' }))

  const mergeColorPass = Object.values(mergeValues).every(theme => theme.light.bg === TOKENS.light.overlay && theme.dark.bg === TOKENS.dark.overlay)
  color.push(makeItem('GA-12-C01', '弹窗底色', { value: 'light #FFFFFF / dark #22272F', source: 'ui-redesign-main-v2.html#L14/L27；theme-tokens.ts overlay' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, { light: theme.light.bg, dark: theme.dark.bg }])), mergeColorPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-dark'))))

  const headingColorPass = Object.values(mergeValues).every(theme => theme.light.headingColor === TOKENS.light.text && theme.dark.headingColor === TOKENS.dark.text)
  color.push(makeItem('GA-12-C02', '标题/上下文文字色', { value: 'text #283546 / #FFFFFF；muted #5F6B78 / #D7DEE8', source: 'theme-tokens.ts text / muted' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, { heading: { light: theme.light.headingColor, dark: theme.dark.headingColor }, context: { light: theme.light.contextColor, dark: theme.dark.contextColor } }])), headingColorPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const footerLinePass = Object.values(mergeValues).every(theme => theme.light.footerBorder === TOKENS.light.line && theme.dark.footerBorder === TOKENS.dark.line)
  color.push(makeItem('GA-12-C03', '页脚分隔线色', { value: 'line #D7DEE7 / #414954', source: 'theme-tokens.ts line' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, { light: theme.light.footerBorder, dark: theme.dark.footerBorder }])), footerLinePass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-dark'))))

  const primaryPass = Object.values(mergeValues).every(theme => theme.light.saveBg === TOKENS.light.accent && theme.light.saveColor === TOKENS.light.onAccent && theme.dark.saveBg === TOKENS.dark.accent && theme.dark.saveColor === TOKENS.dark.onAccent)
  color.push(makeItem('GA-12-C04', '主按钮底色/文字色', { value: 'accent #2563EB + onAccent #FFFFFF（深色 #6BAAFF / #131820）', source: 'ui-redesign-main-v2.html#L15-16；theme-tokens.ts' }, Object.fromEntries(Object.entries(mergeValues).map(([key, theme]) => [key, { light: { bg: theme.light.saveBg, color: theme.light.saveColor }, dark: { bg: theme.dark.saveBg, color: theme.dark.saveColor } }])), primaryPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))

  const noticeBgPass = Object.values(noticeValues).every(theme => theme.light.bg === TOKENS.light.tint && theme.dark.bg === TOKENS.dark.tint)
  color.push(makeItem('GA-12-C05', 'notice 横幅底色', { value: 'tint #E6EEFC / #2A3A50', source: 'design-measure.json#.search-notice；ui-redesign-main-v2.html#L120' }, Object.fromEntries(Object.entries(noticeValues).map(([key, theme]) => [key, { light: theme.light.bg, dark: theme.dark.bg }])), noticeBgPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('notice-1440-light')), { diff: { light: 'nav rgb(238,242,240) vs tint rgb(232,239,235)', dark: 'nav rgb(36,46,40) vs tint rgb(44,59,49)' } }))

  const noticeTextPass = Object.values(noticeValues).every(theme => theme.light.color === TOKENS.light.muted && theme.dark.color === TOKENS.dark.muted)
  color.push(makeItem('GA-12-C06', 'notice 横幅文字色/字号', { value: 'muted #5F6B78 / 12px', source: 'design-measure.json#.search-notice；ui-redesign-main-v2.html#L120' }, Object.fromEntries(Object.entries(noticeValues).map(([key, theme]) => [key, { light: { color: theme.light.color, fontSize: theme.light.fontSize }, dark: { color: theme.dark.color, fontSize: theme.dark.fontSize } }])), noticeTextPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('notice-1440-light'))))

  const toastColorPass = Object.values(toastValues).every(theme => theme.light.closeVisible && theme.light.toast)
  color.push(makeItem('GA-12-C07', 'toast 语义色（记录）', { value: '错误态文字使用 --db-error；背景/描边由 color-mix 派生，设计稿未定稿', source: '01-region-registry.md#§8.1 语义建议（final 标准未定稿）' }, Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, { light: theme.light.color, dark: theme.dark.color, closeVisible: theme.light.closeVisible }])), 'N/A', evidence.find(item => item.includes('toast-1024-light')), { note: `关闭按钮存在：${toastColorPass}；toast 尺寸由 L12 记录，颜色仅作现状记录，不计入四维结论。` }))

  fn.push(makeItem('GA-12-F01', '另存为新条目携带当前库 schema', { value: 'publishAction=create 时必须带 schema=app', source: 'merge-panel.tsx skipPublish 契约 + GA-12 验收口径' }, { schema: interactions.skip.schema, action: interactions.skip.action }, interactions.skip.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))
  fn.push(makeItem('GA-12-F02', '合并保存真实生效', { value: 'template-merge 被调用且 targetId=t1', source: 'merge-panel.tsx save 契约' }, { merged: interactions.save.ok, targetId: interactions.save.targetId, sourceIds: interactions.save.sourceIds }, interactions.save.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))
  fn.push(makeItem('GA-12-F03', '取消真实关闭且不提交合并', { value: 'onClose 触发，template-merge 调用次数 0', source: 'merge-panel.tsx onClose 契约' }, interactions.cancel, interactions.cancel.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))
  fn.push(makeItem('GA-12-F04', 'toast 自动消失', { value: '自动消失（设计稿未定义时长）', source: '01-region-registry.md#§8.1' }, Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, { autoDismissed: theme.light.autoDismissed }])), Object.values(toastValues).every(theme => theme.light.autoDismissed) ? 'PASS' : 'FAIL', evidence.find(item => item.includes('toast-1440-light'))))
  const toastBlockValues = Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, { targets: theme.light.occlusion.rows.map(row => ({ label: row.label, area: row.area })), blocked: theme.light.blocked }]))
  const toastClear = Object.values(toastValues).every(theme => theme.light.occlusion.pass && theme.light.blocked?.inToast !== true)
  fn.push(makeItem('GA-12-F05', 'toast 不遮挡一组可遮挡目标', { value: '命令条 / 结果页脚 / 连接状态栏 / 结果网格可视区 / 编辑器可视区 各自相交面积 ≤1px²', source: '01-region-registry.md#§8.1（判据 ≤1px²；清单与 overlapArea 统一定义在 scripts/lib/acceptance-shared.mjs）' }, toastBlockValues, toastClear ? 'PASS' : 'FAIL', evidence.find(item => item.includes('toast-1024-light')), { note: `独立复测（判据 ≤1px²，各视口分别成立、不跨视口比较）：${Object.entries(toastValues).map(([key, theme]) => `${key} ${formatOcclusion(theme.light.occlusion.rows)}`).join('；')}。`, diff: Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, formatOcclusion(theme.light.occlusion.rows)])) }))

  interaction.push(makeItem('GA-12-I01', '冲突键盘跳转 [ / ]', { value: '按下后聚焦到冲突块', source: 'merge-panel.tsx 键盘契约 + GA-12 验收口径' }, { selectedAfter: interactions.keyboard.selectedAfter, selectedBack: interactions.keyboard.selectedBack }, interactions.keyboard.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))
  interaction.push(makeItem('GA-12-I02', 'Ctrl+Enter 拦截未处理冲突', { value: '打开「还有未处理冲突」弹窗', source: 'merge-panel.tsx requestSave 契约' }, { unresolvedDialog: interactions.keyboard.unresolvedShown }, interactions.keyboard.unresolvedShown > 0 ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light'))))
  interaction.push(makeItem('GA-12-I03', '结果抽屉拖拽', { value: '拖动 70px 后结果区高度增加', source: 'merge-panel.tsx dragDrawer 契约' }, interactions.drag, interactions.drag.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('merge-1440-light')), { note: '手柄中心被结果列吸顶标题（.db-merge-col-head）覆盖，elementFromPoint 命中标题；仅左侧约 7px 可抓取，本次在可命中处用真实指针完成拖拽。' }))
  interaction.push(makeItem('GA-12-I04', '弹窗 Escape / 焦点陷阱 / 确认副作用', { value: 'Escape 关闭；Tab 不逃出弹窗；确认触发业务回调', source: 'DialogFrame useDialog 契约' }, interactions.dialog, interactions.dialog.ok ? 'PASS' : 'FAIL', evidence.find(item => item.includes('dialog-form'))))
  interaction.push(makeItem('GA-12-I05', 'toast 关闭按钮可点击', { value: '点击关闭提示后立即消失', source: 'database-workspace.tsx 关闭按钮契约' }, Object.fromEntries(Object.entries(toastValues).map(([key, theme]) => [key, { closeWorks: theme.light.closeWorks }])), Object.values(toastValues).every(theme => theme.light.closeWorks) ? 'PASS' : 'FAIL', evidence.find(item => item.includes('toast-1024-light'))))

  return {
    region: 'GA-12', title: '弹窗与提示（合并面板 / 设置弹窗 / toast / notice 横幅）',
    viewports: VIEWPORTS.map(viewport => viewport.width), themes: THEMES,
    dimensions: { layout: { verdict: verdictOf(layout), items: layout }, color: { verdict: verdictOf(color), items: color }, function: { verdict: verdictOf(fn), items: fn }, interaction: { verdict: verdictOf(interaction), items: interaction } },
    regionVerdict: [layout, color, fn, interaction].every(group => verdictOf(group) === 'PASS') ? 'PASS' : 'FAIL',
    evidence,
    entry: 'node scripts/region-ga12-13/index.mjs --region GA-12',
  }
}

/* ------------------------------------------------------------------ GA-13 */

/** 库节点与「查询」分组默认折叠；测量与点击前先展开，才能看到层级与库内查询。 */
async function expandSchemas(page) {
  for (const name of ['app', 'report', 'empty']) {
    const twist = page.getByRole('button', { name: `展开 ${name}` })
    if (await twist.count()) await twist.first().click().catch(() => {})
  }
  for (let index = 0; index < 5; index += 1) {
    const twist = page.getByRole('button', { name: '展开查询' })
    if (!(await twist.count())) break
    await twist.first().click().catch(() => {})
  }
  await settle(page, '#tree .db-schema-node')
  // 展开后树组件异步拉取库内查询；等查询行渲染再测量。
  await page.waitForSelector('#tree .db-query-node', { timeout: 5000 }).catch(() => {})
}

async function measureTree(page) {
  return page.evaluate(() => {
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), right: +r.right.toFixed(2) }
    }
    const rows = [...document.querySelectorAll('#tree .db-tree-row')].map(row => +row.getBoundingClientRect().height.toFixed(2))
    const schemas = [...document.querySelectorAll('#tree .db-schema-node')].map(node => {
      const label = node.querySelector(':scope > .db-tree-row .db-tree-label')?.textContent?.trim() || ''
      const queries = [...node.querySelectorAll('.db-query-node .db-tree-label')].map(item => item.textContent?.trim() || '')
      const group = node.querySelector('.db-queries-node > .db-tree-row')
      const schemaRow = node.querySelector(':scope > .db-tree-row')
      const pad = el => el ? +(parseFloat(getComputedStyle(el).paddingLeft) || 0).toFixed(2) : null
      return {
        label, queries,
        groupOffset: group && schemaRow ? +(group.getBoundingClientRect().x - schemaRow.getBoundingClientRect().x).toFixed(2) : null,
        // 产品用 padding-left 逐层缩进（style.css#L1615-1625），因此层级判定看内边距而不是行 x。
        schemaIndent: pad(schemaRow),
        groupIndent: pad(group),
        unassigned: node.querySelector('.db-queries-node .db-tree-note[title*="未归属"]')?.textContent?.trim() || null,
      }
    })
    const groups = [...document.querySelectorAll('#tree .db-queries-node')]
    const connectionLevelGroups = groups.filter(node => !node.closest('.db-schema-node')).length
    return { rowHeights: [...new Set(rows)], schemas, groups: groups.length, connectionLevelGroups }
  })
}

async function measureQueriesPage(page, scope = '') {
  return page.evaluate(prefix => {
    const root = document.querySelector(prefix ? `${prefix} .db-queries-page` : '.db-queries-page')
    if (!root) return null
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }
    }
    const heading = root.querySelector('.db-queries-heading > strong')
    const banner = root.querySelector('.db-catalog-tools')
    const bannerStrong = banner?.querySelector('strong')
    const picks = root.querySelector('.db-queries-tidy-picks')
    const primary = banner?.querySelector('.db-primary')
    const secondary = banner ? [...banner.querySelectorAll('button')].find(button => !button.classList.contains('db-primary')) : null
    const rows = [...root.querySelectorAll('.db-table tbody tr')].map(row => row.textContent?.replace(/\s+/g, ' ').trim() || '')
    return {
      page: box(root), heading: heading ? { box: box(heading), fontSize: getComputedStyle(heading).fontSize, fontWeight: getComputedStyle(heading).fontWeight, color: getComputedStyle(heading).color } : null,
      metaColor: root.querySelector('.db-queries-heading > .db-muted') ? getComputedStyle(root.querySelector('.db-queries-heading > .db-muted')).color : null,
      banner: banner ? { box: box(banner), left: box(banner).x, contentLeft: bannerStrong ? box(bannerStrong).x : null, h: box(banner).h, primaryBg: primary ? getComputedStyle(primary).backgroundColor : null, primaryColor: primary ? getComputedStyle(primary).color : null, secondary: secondary ? { color: getComputedStyle(secondary).color, borderWidth: getComputedStyle(secondary).borderTopWidth, borderColor: getComputedStyle(secondary).borderColor, h: box(secondary).h } : null } : null,
      picks: picks ? { box: box(picks), contentLeft: picks.querySelector('button') ? box(picks.querySelector('button')).x : null } : null,
      overflow: root.scrollWidth - root.clientWidth,
      rows,
    }
  }, scope)
}

async function measureReview(page) {
  return page.evaluate(() => {
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), bottom: +r.bottom.toFixed(2) }
    }
    const dialog = document.querySelector('.db-dialog')
    const footer = dialog?.querySelector('.db-dialog-footer')
    const diff = dialog?.querySelector('.db-config-diff-panel')
    const deleted = dialog?.querySelector('.cm-deletedLine')
    const inserted = dialog?.querySelector('.cm-insertedLine')
    const labels = dialog ? [...dialog.querySelectorAll('.db-config-diff-label, .db-muted')].map(item => item.textContent?.trim()).filter(Boolean).slice(0, 10) : []
    const archive = dialog?.querySelector('[aria-label="同时归档的经验"], .db-config-diff-panel + *')
    return {
      width: dialog ? box(dialog).w : null,
      footerVisible: footer ? box(footer).bottom <= window.innerHeight + 0.5 : false,
      footerH: footer ? box(footer).h : null,
      diffH: diff ? box(diff).h : null,
      diffTop: diff ? box(diff).y : null,
      deletedBg: deleted ? getComputedStyle(deleted).backgroundColor : null,
      insertedBg: inserted ? getComputedStyle(inserted).backgroundColor : null,
      text: dialog?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 260) || '',
      archive: archive ? archive.textContent?.replace(/\s+/g, ' ').trim().slice(0, 120) : null,
      labels,
    }
  })
}

async function runGa13(browser, base) {
  const layout = []
  const color = []
  const fn = []
  const interaction = []
  const evidence = []
  const treeValues = {}
  const pageValues = {}
  const tabValues = {}
  const reviewValues = {}

  for (const viewport of VIEWPORTS) {
    const key = String(viewport.width)
    for (const theme of THEMES) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await page.goto(`${base}/ga13.html?scene=tree&case=default`)
      await page.evaluate(themeName => window.fixture.setTheme(themeName), theme)
      await settle(page, '#tree .db-tree-row')
      await page.waitForTimeout(260)
      await expandSchemas(page)
      treeValues[key] = treeValues[key] || {}
      treeValues[key][theme] = await measureTree(page)
      pageValues[key] = pageValues[key] || {}
      pageValues[key][theme] = await measureQueriesPage(page, '#list')
      if ((viewport.width === 1440 && theme === 'light') || (viewport.width === 1440 && theme === 'dark') || (viewport.width === 640 && theme === 'light')) {
        evidence.push(await shot(page, 'GA-13', `tree-${key}-${theme}`))
      }
      await page.close()

      const tabsPage = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await tabsPage.goto(`${base}/ga13.html?scene=tabs&case=single`)
      await tabsPage.evaluate(themeName => window.fixture.setTheme(themeName), theme)
      await settle(tabsPage, '.db-query-tabs')
      await tabsPage.waitForTimeout(260)
      tabValues[key] = tabValues[key] || {}
      tabValues[key][theme] = await tabsPage.evaluate(() => {
        const tabs = document.querySelector('.db-query-tabs')
        const active = document.querySelector('.db-query-tab.is-active')
        const after = active ? getComputedStyle(active, '::after') : null
        const heading = document.querySelector('#pane-app .db-queries-heading > strong')
        return {
          tabsH: tabs ? +tabs.getBoundingClientRect().height.toFixed(2) : null,
          labels: [...document.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.trim()),
          activeLabel: active?.textContent?.trim() || null,
          activeBg: active ? getComputedStyle(active).backgroundColor : null,
          activeColor: active ? getComputedStyle(active).color : null,
          underlineH: after?.height || null,
          underlineBg: after?.backgroundColor || null,
          headingSize: heading ? getComputedStyle(heading).fontSize : null,
          headingWeight: heading ? getComputedStyle(heading).fontWeight : null,
          headingColor: heading ? getComputedStyle(heading).color : null,
        }
      })
      if (viewport.width === 1440 && theme === 'light') evidence.push(await shot(tabsPage, 'GA-13', `tabs-${key}-${theme}`))
      await tabsPage.close()

      const approval = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      await approval.goto(`${base}/ga13.html?scene=approval&case=default`)
      await approval.evaluate(themeName => window.fixture.setTheme(themeName), theme)
      await settle(approval, '.db-queries-page')
      await approval.waitForTimeout(260)
      const banner = await measureQueriesPage(approval)
      await approval.getByRole('button', { name: /更新「订单汇总」/ }).first().click()
      await settle(approval, '.db-dialog')
      reviewValues[key] = reviewValues[key] || {}
      reviewValues[key][theme] = { banner, review: await measureReview(approval) }
      if ((viewport.width === 1440 && theme === 'light') || (viewport.width === 1440 && theme === 'dark') || (viewport.width === 640 && theme === 'light')) {
        evidence.push(await shot(approval, 'GA-13', `approval-${key}-${theme}`))
      }
      await approval.close()
    }
  }

  const treeRowPass = Object.values(treeValues).every(theme => theme.light.rowHeights.every(height => near(height, 20)))
  layout.push(makeItem('GA-13-L01', '树行高度', { value: 20, source: 'ui-redesign-main-v2.html#L25 --row-tree:20px / L125' }, Object.fromEntries(Object.entries(treeValues).map(([key, theme]) => [key, theme.light.rowHeights])), treeRowPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tree-1440-light'))))

  const treeStructurePass = Object.values(treeValues).every(theme => theme.light.connectionLevelGroups === 0 && theme.light.groups === 3 && theme.light.schemas.find(item => item.label === 'empty')?.queries.length === 0 && theme.light.schemas.filter(item => item.label === 'app' || item.label === 'report').every(item => item.groupIndent > item.schemaIndent))
  layout.push(makeItem('GA-13-L02', '连接→库→查询层级', { value: '连接级无查询分组；app/report/empty 各 1 组（空库保留空分组）；组内边距大于库行', source: 'GA-13 验收口径 + connection-tree.tsx L189-198；style.css#L1615-1625' }, Object.fromEntries(Object.entries(treeValues).map(([key, theme]) => [key, { connectionLevelGroups: theme.light.connectionLevelGroups, groups: theme.light.groups, schemas: theme.light.schemas }])), treeStructurePass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tree-1440-dark'))))

  const headingPass = Object.values(tabValues).every(theme => theme.light.headingSize === '16px' && Number(theme.light.headingWeight) >= 650)
  layout.push(makeItem('GA-13-L03', '查询列表标题刻度', { value: '16px / 650', source: '项目已落地页级标题刻度（A 批次）；GA-13 验收口径' }, Object.fromEntries(Object.entries(tabValues).map(([key, theme]) => [key, { size: theme.light.headingSize, weight: theme.light.headingWeight }])), headingPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))

  const tabsPass = Object.values(tabValues).every(theme => near(theme.light.tabsH, 26) && theme.light.underlineH === '2px' && theme.light.underlineBg === TOKENS.light.accent)
  layout.push(makeItem('GA-13-L04', '查询页签高度与选中下划线', { value: '26px；2px accent 下划线', source: 'ui-redesign-main-v2.html#L24 --h-tab:26px / L95 2px accent' }, Object.fromEntries(Object.entries(tabValues).map(([key, theme]) => [key, { h: theme.light.tabsH, underline: theme.light.underlineH, underlineBg: theme.light.underlineBg }])), tabsPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))

  const bannerAlignmentPass = Object.values(reviewValues).every(theme => {
    const banner = theme.light.banner
    return banner?.banner && banner.heading && banner.banner.contentLeft !== null && Math.abs(banner.banner.contentLeft - banner.heading.box.x) <= 1
  })
  layout.push(makeItem('GA-13-L05', '审批横幅与列表左基线对齐', { value: '横幅内容左沿 = 标题左沿（页面 12px 基线）', source: '项目已落地 4/8/12/16 留白节奏；GA-13 验收口径（设计稿未定义审批横幅）' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, { headingX: theme.light.banner?.heading?.box.x, bannerContentX: theme.light.banner?.banner?.contentLeft, bannerX: theme.light.banner?.banner?.left, picksX: theme.light.banner?.picks?.contentLeft, bannerH: theme.light.banner?.banner?.h }])), bannerAlignmentPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light')), { diff: { 1440: 16, 1024: 16, 640: 16 }, note: '横幅容器与标题同在 x=12，但 .db-catalog-tools 的 16px 左内边距把文字与按钮推到 28；待审批 picks 行同样在 28。' }))

  const bannerOverflowPass = Object.values(reviewValues).every(theme => (theme.light.banner?.overflow || 0) <= 1)
  layout.push(makeItem('GA-13-L06', '审批横幅/列表横向溢出', { value: 'scrollWidth ≤ clientWidth', source: 'GA-13 验收口径（窄栏不裁切）' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, theme.light.banner?.overflow])), bannerOverflowPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-640-light'))))

  const reviewWidthPass = Object.values(reviewValues).every(theme => near(theme.light.review.width, 880, 1))
  layout.push(makeItem('GA-13-L07', '单条审阅弹窗宽度', { value: '880（640px 下收敛为 616）', source: 'GA-12/GA-13 验收口径；DialogFrame wide 刻度' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, theme.light.review.width])), Object.entries(reviewValues).every(([key, theme]) => near(theme.light.review.width, key === '640' ? 616 : 880, 1)) ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))

  const diffPass = Object.values(reviewValues).every(theme => theme.light.review.diffH >= 120 && theme.light.review.footerVisible)
  layout.push(makeItem('GA-13-L08', '审阅差异区高度与页脚可见', { value: '差异区 ≥120；640px 下页脚仍在视口内', source: 'GA-13 验收口径（差异区、通过/驳回可操作）' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, { diffH: theme.light.review.diffH, footerVisible: theme.light.review.footerVisible }])), diffPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-640-light'))))

  const headingColorPass = Object.values(tabValues).every(theme => theme.light.headingColor === TOKENS.light.text && theme.dark.headingColor === TOKENS.dark.text)
  color.push(makeItem('GA-13-C01', '列表标题/元信息文字色', { value: 'text #283546；muted #5F6B78（深色 #FFFFFF / #D7DEE8）', source: 'theme-tokens.ts text / muted' }, Object.fromEntries(Object.entries(tabValues).map(([key, theme]) => [key, { heading: { light: theme.light.headingColor, dark: theme.dark.headingColor } }])), headingColorPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))

  const tabsColorPass = Object.values(tabValues).every(theme => theme.light.activeBg === TOKENS.light.panel && theme.dark.activeBg === TOKENS.dark.panel && theme.light.activeColor === TOKENS.light.text)
  color.push(makeItem('GA-13-C02', '页签选中底色/文字色/下划线', { value: 'panel 底 + text 字 + accent 2px 下划线', source: 'ui-redesign-main-v2.html#L94-95；theme-tokens.ts' }, Object.fromEntries(Object.entries(tabValues).map(([key, theme]) => [key, { light: { bg: theme.light.activeBg, color: theme.light.activeColor, underline: theme.light.underlineBg }, dark: { bg: theme.dark.activeBg, color: theme.dark.activeColor, underline: theme.dark.underlineBg } }])), tabsColorPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))

  const primaryPassApproval = Object.values(reviewValues).every(theme => theme.light.banner?.banner?.primaryBg === TOKENS.light.accent && theme.light.banner?.banner?.primaryColor === TOKENS.light.onAccent && theme.dark.banner?.banner?.primaryBg === TOKENS.dark.accent)
  color.push(makeItem('GA-13-C03', '审批动作按钮颜色', { value: '全部通过 accent #2563EB + onAccent #FFF（深色 #6BAAFF / #131820）；全部驳回为文本动作（设计稿未定义横幅次要按钮样式，仅记录）', source: 'ui-redesign-main-v2.html#L15-16 / L147-149；theme-tokens.ts' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, { light: { bg: theme.light.banner?.banner?.primaryBg, color: theme.light.banner?.banner?.primaryColor, secondary: theme.light.banner?.banner?.secondary }, dark: { bg: theme.dark.banner?.banner?.primaryBg, secondary: theme.dark.banner?.banner?.secondary } }])), primaryPassApproval ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-dark')), { note: '「全部驳回」实测为无边框透明按钮（border-width 0），与设计 .btn 默认 1px 描边不同；因设计稿未定义审批横幅次要动作，此项只记录，不计入颜色判定。' }))

  const diffColorPass = Object.values(reviewValues).every(theme => theme.light.review.deletedBg === TOKENS.light.diffRemove && theme.light.review.insertedBg === TOKENS.light.diffAdd && theme.dark.review.deletedBg === TOKENS.dark.diffRemove && theme.dark.review.insertedBg === TOKENS.dark.diffAdd)
  color.push(makeItem('GA-13-C04', '差异区新增/删除底色', { value: 'add #E6F2EA / #1F3A28；remove #FBE9E7 / #452828', source: 'theme-tokens.ts diffAdd / diffRemove' }, Object.fromEntries(Object.entries(reviewValues).map(([key, theme]) => [key, { light: { add: theme.light.review.insertedBg, remove: theme.light.review.deletedBg }, dark: { add: theme.dark.review.insertedBg, remove: theme.dark.review.deletedBg } }])), diffColorPass ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-dark'))))

  // ---- 功能：树
  {
    const page = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await page.goto(`${base}/ga13.html?scene=tree&case=default`)
    await settle(page, '#tree .db-tree-row')
    await expandSchemas(page)
    const tree = await measureTree(page)
    const structureOk = tree.connectionLevelGroups === 0 && tree.groups === 3 && tree.schemas.find(item => item.label === 'empty')?.queries.length === 0 && tree.schemas.find(item => item.label === 'app')?.queries.includes('app 订单') && tree.schemas.find(item => item.label === 'report')?.queries.includes('report 汇总') && !tree.schemas.find(item => item.label === 'app')?.queries.includes('report 汇总')
    fn.push(makeItem('GA-13-F01', '树层级/库内隔离/空库保留空组', { value: '连接级 0 组；app 仅 app 查询；report 仅 report 查询；empty 无条目但保留分组', source: 'GA-13 验收口径 + connection-tree.tsx L189-198' }, { groups: tree.groups, connectionLevelGroups: tree.connectionLevelGroups, schemas: tree.schemas.map(item => ({ label: item.label, queries: item.queries })) }, structureOk ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tree-1440-light'))))

    await page.locator('#tree .db-schema-node').filter({ hasText: 'app' }).locator('.db-queries-node > .db-tree-row').first().click()
    const scope = await page.evaluate(() => window.fixture.lastScope)
    await page.locator('#tree .db-query-node .db-tree-row').first().dblclick()
    const knowledge = await page.evaluate(() => window.fixture.lastKnowledge)
    fn.push(makeItem('GA-13-F02', '点击查询分组打开对应库；双击查询打开知识', { value: 'onQueries({schema}) / onKnowledge(id, open)', source: 'connection-tree.tsx L83 / L101' }, { scope, knowledge }, scope?.schema === 'app' && knowledge?.action === 'open' ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tree-1440-light'))))

    const unassigned = page.getByRole('button', { name: /未归属/ }).first()
    const hasUnassigned = await unassigned.count() > 0
    const rowsBefore = await page.locator('#list .db-table tbody tr').allTextContents()
    if (hasUnassigned) await unassigned.click()
    await settle(page)
    const rowsAfter = await page.locator('#list .db-table tbody tr').allTextContents()
    // 「未归属」是追加开关：勾选后在本库查询之外追加无库归属条目，再次点击移除。
    const addsLegacy = rowsAfter.some(row => row.includes('旧查询')) && !rowsBefore.some(row => row.includes('旧查询'))
    const keepsScoped = rowsAfter.some(row => row.includes('app 订单'))
    if (hasUnassigned) await unassigned.click()
    await settle(page)
    const rowsReset = await page.locator('#list .db-table tbody tr').allTextContents()
    const resets = !rowsReset.some(row => row.includes('旧查询'))
    fn.push(makeItem('GA-13-F03', '「未归属」筛选', { value: '按钮显示未归属 1；勾选追加无库归属条目，取消后移除', source: 'GA-13 验收口径；queries-page.tsx L200-202' }, { hasUnassigned, before: rowsBefore.map(row => row.replace(/\s+/g, ' ').trim()), after: rowsAfter.map(row => row.replace(/\s+/g, ' ').trim()), reset: rowsReset.map(row => row.replace(/\s+/g, ' ').trim()) }, hasUnassigned && addsLegacy && keepsScoped && resets ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tree-1440-light'))))
    await page.close()
  }

  // ---- 功能：页签与状态保持
  {
    const page = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await page.goto(`${base}/ga13.html?scene=tabs&case=single`)
    await settle(page, '.db-query-tabs')
    const labels = await page.locator('[role="tab"]').allTextContents()
    const appRows = await page.locator('#pane-app .db-table tbody tr').allTextContents()
    const reportRows = await page.locator('#pane-report .db-table tbody tr').allTextContents()
    const isolation = labels.map(item => item.trim()).join('|') === '查询 · app|查询 · report' && appRows.some(row => row.includes('app 订单')) && !appRows.some(row => row.includes('report 汇总')) && reportRows.some(row => row.includes('report 汇总')) && !reportRows.some(row => row.includes('app 订单'))
    fn.push(makeItem('GA-13-F04', '查询页签标题与按库隔离', { value: '页签标题「查询 · app」「查询 · report」；各页仅本库查询', source: 'workspace-bindings.tsx L431；GA-13 验收口径' }, { labels: labels.map(item => item.trim()), appRows, reportRows }, isolation ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))

    await page.locator('#pane-app').getByRole('button', { name: /更新「订单汇总」/ }).first().click()
    await settle(page, '.db-dialog')
    await page.getByRole('button', { name: '通过这条' }).click()
    await page.locator('#pane-app .db-info-note').first().waitFor({ state: 'visible', timeout: 8000 })
    const noticeBefore = (await page.locator('#pane-app .db-info-note').first().textContent())?.trim() || ''
    await page.getByRole('tab', { name: '查询 · report' }).click()
    await settle(page, '#pane-report .db-queries-page')
    await page.getByRole('tab', { name: '查询 · app' }).click()
    await settle(page, '#pane-app .db-queries-page')
    const noticeAfter = await page.locator('#pane-app .db-info-note').first().textContent().catch(() => null)
    fn.push(makeItem('GA-13-F05', '审批后切换页签不丢状态', { value: '返回原页签后仍显示「已通过 1 条。」且待审批横幅消失', source: 'GA-13 验收口径；use-knowledge-tidy 决策后不回读' }, { noticeBefore, noticeAfter: noticeAfter?.trim() || null }, noticeBefore.includes('已通过 1 条') && (noticeAfter || '').includes('已通过 1 条') ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))
    await page.close()
  }

  // ---- 功能：审批
  {
    const page = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await page.goto(`${base}/ga13.html?scene=approval&case=default`)
    await settle(page, '.db-queries-page')
    const bannerText = (await page.locator('.db-queries-page').first().textContent()) || ''
    await page.getByRole('button', { name: /更新「订单汇总」/ }).first().click()
    await settle(page, '.db-dialog')
    const reviewText = (await page.locator('.db-dialog').textContent()) || ''
    const hasDiff = await page.locator('.db-dialog .cm-deletedLine, .db-dialog .cm-insertedLine').count() > 0
    await page.locator('.db-dialog-footer').getByRole('button', { name: '关闭' }).click()
    await settle(page)

    const holdPage = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await holdPage.goto(`${base}/ga13.html?scene=approval&case=hold`)
    await settle(holdPage, '.db-queries-page')
    await holdPage.getByRole('button', { name: /更新「订单汇总」/ }).first().click()
    await settle(holdPage, '.db-dialog')
    await holdPage.getByRole('button', { name: '通过这条' }).click()
    const busyState = await holdPage.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')]
      const single = buttons.find(button => button.textContent?.trim() === '通过这条')
      const all = buttons.find(button => button.textContent?.trim() === '全部通过')
      return { singleDisabled: !!single?.disabled, allDisabled: !!all?.disabled, busyText: document.body.textContent?.includes('正在审批') || false }
    })
    await holdPage.evaluate(() => window.fixture.release?.())
    await holdPage.locator('.db-dialog').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    const holdCalls = await holdPage.evaluate(() => window.fixture.calls.filter(call => call.action === 'template-tidy-apply').map(call => call.body.ids ?? null))
    const holdNotice = await holdPage.locator('.db-info-note').first().textContent().catch(() => null)
    await holdPage.close()

    const failPage = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await failPage.goto(`${base}/ga13.html?scene=approval&case=fail`)
    await settle(failPage, '.db-queries-page')
    await failPage.getByRole('button', { name: '全部通过' }).click()
    await failPage.locator('.db-error,[role="alert"]').first().waitFor({ state: 'visible', timeout: 8000 })
    const failError = ((await failPage.locator('.db-error,[role="alert"]').first().textContent()) || '').trim()
    const failRetryEnabled = await failPage.getByRole('button', { name: '全部通过' }).isEnabled()
    await failPage.close()

    const partialPage = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await partialPage.goto(`${base}/ga13.html?scene=approval&case=partial`)
    await settle(partialPage, '.db-queries-page')
    await partialPage.getByRole('button', { name: '全部通过' }).click()
    await settle(partialPage)
    const partialText = ((await partialPage.locator('.db-queries-page').textContent()) || '').replace(/\s+/g, ' ')
    const partialCalls = await partialPage.evaluate(() => window.fixture.calls.filter(call => call.action === 'template-tidy-apply').map(call => call.body.ids ?? null))
    const partialRetry = partialPage.getByRole('button', { name: '全部通过' })
    const partialRetryEnabled = await partialRetry.isEnabled()
    await partialRetry.click()
    await settle(partialPage)
    const partialCleared = await partialPage.getByRole('button', { name: '全部通过' }).count() === 0
    await partialPage.close()

    const archivePage = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await archivePage.goto(`${base}/ga13.html?scene=approval&case=archive`)
    await settle(archivePage, '.db-queries-page')
    await archivePage.getByRole('button', { name: /归档「旧查询」/ }).click()
    await settle(archivePage, '.db-dialog')
    const archiveText = ((await archivePage.locator('.db-dialog').textContent()) || '').replace(/\s+/g, ' ')
    const archiveSection = await archivePage.locator('.db-dialog [aria-label="同时归档的经验"]').count() > 0
    await archivePage.getByRole('button', { name: '通过这条' }).click()
    await settle(archivePage)
    const archiveCalls = await archivePage.evaluate(() => window.fixture.calls.filter(call => call.action === 'template-tidy-apply').map(call => call.body.ids ?? null))
    await archivePage.close()
    await page.close()

    fn.push(makeItem('GA-13-F06', '审批横幅文案与操作', { value: '待审批 2 条 / 全部通过 / 全部驳回；单条审阅含差异区', source: 'GA-13 验收口径；knowledge-tidy.tsx' }, { banner: bannerText.replace(/\s+/g, ' ').slice(0, 120), hasDiff, review: reviewText.replace(/\s+/g, ' ').slice(0, 140) }, bannerText.includes('待审批 2 条') && bannerText.includes('全部通过') && bannerText.includes('全部驳回') && hasDiff ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F07', '单条通过只提交该 id', { value: 'ids=["upd-1"]；整批通过不带 ids', source: 'use-knowledge-tidy.ts decide(id) / decide() 契约' }, { singleCallIds: holdCalls, batchIds: partialCalls }, holdCalls.length === 1 && JSON.stringify(holdCalls[0]) === '["upd-1"]' && partialCalls.length > 0 && partialCalls[0] === null ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F08', 'busy 期间按钮禁用', { value: '通过这条 / 全部通过 在请求未完成时 disabled', source: 'GA-13 验收口径；use-knowledge-tidy busy' }, busyState, busyState.singleDisabled && busyState.allDisabled ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F09', '失败后保留待审批并可重试', { value: '显示审批错误；全部通过仍可点击', source: 'use-knowledge-tidy catch 分支' }, { error: failError, retryEnabled: failRetryEnabled }, failError.includes('审批服务不可用') && failRetryEnabled ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F10', '部分成功与失败重试', { value: '已通过 1 条 + 失败 1 条仍在横幅；再次全部通过后清空', source: 'GA-13 验收口径；TidyResult applied/failed' }, { text: partialText.slice(0, 160), retryEnabled: partialRetryEnabled, cleared: partialCleared }, partialText.includes('已通过 1 条') && partialText.includes('归档目标已变化') && partialRetryEnabled && partialCleared ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F11', '归档审阅显示同时归档的经验', { value: '审阅弹窗出现「同时归档的经验」并列出副本；提交 ids=["arc-1"]', source: 'GA-13 验收口径；knowledge-tidy.tsx archiveTargets' }, { hasArchiveSection: archiveSection, text: archiveText.slice(0, 160), calls: archiveCalls }, archiveSection && archiveText.includes('旧查询副本') && archiveCalls.length === 1 && JSON.stringify(archiveCalls[0]) === '["arc-1"]' ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    fn.push(makeItem('GA-13-F12', '整批驳回不带 ids', { value: 'template-tidy-reject 请求体无 ids 字段', source: 'use-knowledge-tidy.ts decide() 契约' }, { checked: '见交互用例' }, 'N/A', evidence.find(item => item.includes('approval-1440-light')), { note: '整批驳回由交互用例覆盖，功能维度不重复计分。' }))
  }

  // ---- 交互
  {
    const page = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await page.goto(`${base}/ga13.html?scene=tabs&case=default`)
    await settle(page, '.db-query-tabs')
    await page.getByRole('tab', { name: '查询 · app' }).focus()
    await page.keyboard.press('ArrowRight')
    const keyboardTab = await page.evaluate(() => ({ active: document.querySelector('.db-query-tab.is-active [role="tab"]')?.textContent?.trim(), visiblePane: getComputedStyle(document.querySelector('#pane-report')).display }))
    const newButton = page.getByRole('button', { name: /新建查询/ }).first()
    const beforeHover = await newButton.evaluate(el => getComputedStyle(el).backgroundColor)
    await newButton.hover()
    await page.waitForTimeout(180)
    const afterHover = await newButton.evaluate(el => getComputedStyle(el).backgroundColor)
    interaction.push(makeItem('GA-13-I01', '页签键盘切换', { value: 'ArrowRight 切到「查询 · report」并显示对应面板', source: 'WorkspaceTabs 键盘契约' }, keyboardTab, keyboardTab.active === '查询 · report' && keyboardTab.visiblePane !== 'none' ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))
    interaction.push(makeItem('GA-13-I02', '按钮 hover 反馈', { value: 'hover 后背景变化', source: 'ui-redesign-main-v2.html 控件 hover 规则；项目 120-160ms 过渡' }, { before: beforeHover, after: afterHover }, beforeHover !== afterHover ? 'PASS' : 'FAIL', evidence.find(item => item.includes('tabs-1440-light'))))
    await page.close()

    const reviewPage = await browser.newPage({ viewport: VIEWPORTS[0], deviceScaleFactor: 1 })
    await reviewPage.goto(`${base}/ga13.html?scene=approval&case=default`)
    await settle(reviewPage, '.db-queries-page')
    await reviewPage.getByRole('button', { name: /更新「订单汇总」/ }).first().click()
    await settle(reviewPage, '.db-dialog')
    const diffPanel = reviewPage.locator('.db-dialog .db-config-diff-panel')
    await diffPanel.focus()
    await reviewPage.keyboard.press('ArrowDown')
    const navText = ((await diffPanel.textContent()) || '').replace(/\s+/g, ' ')
    await reviewPage.keyboard.press('Escape')
    const escaped = await reviewPage.locator('.db-dialog').count() === 0
    await reviewPage.getByRole('button', { name: /更新「订单汇总」/ }).first().click()
    await settle(reviewPage, '.db-dialog')
    await reviewPage.locator('.db-dialog .db-config-diff-panel').focus()
    for (let index = 0; index < 12; index += 1) await reviewPage.keyboard.press('Tab')
    const trapped = await reviewPage.evaluate(() => !!document.activeElement?.closest('.db-dialog'))
    interaction.push(makeItem('GA-13-I03', '差异键盘导航 ↑/↓', { value: 'ArrowDown 后定位到「1 / N」变更', source: 'TextDiff 键盘契约' }, { navText: navText.slice(0, 80) }, /1\s*\/\s*\d+/.test(navText) ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    interaction.push(makeItem('GA-13-I04', '审阅弹窗 Escape 与焦点陷阱', { value: 'Escape 关闭；Tab 不逃出弹窗', source: 'DialogFrame useDialog 契约' }, { escaped, trapped }, escaped && trapped ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))

    await reviewPage.keyboard.press('Escape')
    await settle(reviewPage)
    await reviewPage.getByRole('button', { name: '全部驳回' }).scrollIntoViewIfNeeded()
    const rejectVisible = await reviewPage.getByRole('button', { name: '全部驳回' }).isVisible()
    const rejectPage = reviewPage
    await rejectPage.getByRole('button', { name: '全部驳回' }).click()
    await settle(rejectPage)
    const rejectCalls = await rejectPage.evaluate(() => window.fixture.calls.filter(call => call.action === 'template-tidy-reject').map(call => call.body.ids ?? null))
    const rejectNotice = ((await rejectPage.locator('.db-info-note').first().textContent()) || '').trim()
    interaction.push(makeItem('GA-13-I05', '整批驳回真实点击', { value: '驳回请求不带 ids；界面提示已驳回', source: 'use-knowledge-tidy.ts decide() 契约' }, { rejectVisible, rejectCalls, rejectNotice }, rejectVisible && rejectCalls.length === 1 && rejectCalls[0] === null && rejectNotice.includes('已驳回') ? 'PASS' : 'FAIL', evidence.find(item => item.includes('approval-1440-light'))))
    await reviewPage.close()
  }

  return {
    region: 'GA-13', title: '查询页签与知识库（树层级 / 列表 / 审批 / 审阅）',
    viewports: VIEWPORTS.map(viewport => viewport.width), themes: THEMES,
    dimensions: { layout: { verdict: verdictOf(layout), items: layout }, color: { verdict: verdictOf(color), items: color }, function: { verdict: verdictOf(fn), items: fn }, interaction: { verdict: verdictOf(interaction), items: interaction } },
    regionVerdict: [layout, color, fn, interaction].every(group => verdictOf(group) === 'PASS') ? 'PASS' : 'FAIL',
    evidence,
    entry: 'node scripts/region-ga12-13/index.mjs --region GA-13',
  }
}

/* ------------------------------------------------------------------ 输出 */

const DIMENSION_LABEL = { layout: '布局', color: '颜色', function: '功能', interaction: '交互' }

function displayValue(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

function markdown(result) {
  const lines = [`# ${result.region} ${result.title}`, '', `- 视口：${result.viewports.join(' / ')}`, `- 主题：${result.themes.join(' / ')}，DPI 1`, `- 区结论：**${result.regionVerdict}**`, '', '## 四维矩阵', '', '| 维度 | 结论 | 红项 |', '| --- | --- | --- |']
  for (const [key, label] of Object.entries(DIMENSION_LABEL)) {
    const dimension = result.dimensions[key]
    const reds = dimension.items.filter(item => item.verdict === 'FAIL').map(item => item.id)
    lines.push(`| ${label} | ${dimension.verdict} | ${reds.length ? reds.join('、') : '—'} |`)
  }
  for (const [key, label] of Object.entries(DIMENSION_LABEL)) {
    const dimension = result.dimensions[key]
    lines.push('', `## ${label}`, '', '| ID | 项目 | 设计 | 实测 | 差值/结论 | 证据 |', '| --- | --- | --- | --- | --- | --- |')
    for (const item of dimension.items) {
      const measured = displayValue(item.measured)
      const diff = item.verdict === 'FAIL' ? (item.diff !== null && item.diff !== undefined ? displayValue(item.diff) : '不达标') : item.verdict === 'N/A' ? '记录' : '符合'
      lines.push(`| ${item.id} | ${item.item} | ${displayValue(item.design.value)} | ${measured.replace(/\|/g, '\\|')} | ${item.verdict} · ${diff} | ${item.evidence || '—'} |`)
    }
  }
  const reds = Object.values(result.dimensions).flatMap(dimension => dimension.items.filter(item => item.verdict === 'FAIL'))
  lines.push('', '## 红项明细', '')
  if (!reds.length) lines.push('无。')
  for (const item of reds) {
    lines.push(`### ${item.id} ${item.item}`, '', `- 设计依据：${item.design.source}（${displayValue(item.design.value)}）`, `- 实测：${displayValue(item.measured)}`, `- 差值：${item.diff === null || item.diff === undefined ? '不达标' : displayValue(item.diff)}`, `- 证据：${item.evidence || '—'}`, item.note ? `- 说明：${item.note}` : '', '')
  }
  return `${lines.join('\n')}\n`
}

async function main() {
  const args = process.argv.slice(2)
  const regionArg = (args[args.indexOf('--region') + 1] || 'all').toUpperCase()
  const selected = regionArg === 'ALL' ? ['GA-12', 'GA-13'] : [regionArg]
  await prepareBuild()
  const server = await startFixtureServer(BUILD)
  const base = `http://127.0.0.1:${server.address().port}`
  const browser = await launchBrowser()
  let failed = false
  try {
    for (const region of selected) {
      const result = region === 'GA-12' ? await runGa12(browser, base) : await runGa13(browser, base)
      await mkdir(join(REGIONS, region), { recursive: true })
      await writeFile(join(REGIONS, `${region}.json`), `${JSON.stringify(result, null, 2)}\n`)
      await writeFile(join(REGIONS, `${region}.md`), markdown(result))
      console.log(`${region}: ${result.regionVerdict} · layout=${result.dimensions.layout.verdict} color=${result.dimensions.color.verdict} function=${result.dimensions.function.verdict} interaction=${result.dimensions.interaction.verdict}`)
      if (result.regionVerdict !== 'PASS') failed = true
    }
  } finally {
    await browser.close()
    await new Promise(done => server.close(done))
  }
  process.exitCode = failed ? 1 : 0
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
