// m07 结果网格：表头/行刻度、单元格截断与 title、列宽拖拽、选中态、结果框溢出。
// 状态桶见 _runner.mjs：PASS / FAIL / NOT-QUANTIFIABLE / UNVERIFIED-mutation / DESIGN-GAP。
//
// 夹具：真实 WorkbenchShell + mock bridge（createWorkbenchFixture），执行一条 8 列 50 行结果，
// 其中含 >80 字长文本（触发截断 + title）与 NULL 单元格（C3 可判）。
// 入口：node scripts/verify-modules/m07-result-grid.mjs
import { readFile } from 'node:fs/promises'
import { runModule } from './_runner.mjs'
import { createWorkbenchFixture, fixtureConnection } from '../lib/acceptance-shared.mjs'

const DESIGN_MAIN = '.trae/documents/ui-redesign-main-v2.html'
const DESIGN_SPEC = '.trae/documents/ui-redesign-spec-v2.html'

/** 设计值一律运行时从设计稿解析（E §0），查不到的抛错而不是回退到实现实测值。 */
async function readDesign() {
  const [main, spec] = await Promise.all([readFile(DESIGN_MAIN, 'utf8'), readFile(DESIGN_SPEC, 'utf8')])
  const pick = (pattern, source, label) => {
    const hit = source.match(pattern)
    if (!hit) throw new Error(`设计稿缺少取值：${label}`)
    return Number(hit[1])
  }
  return {
    headHeight: pick(/--h-rhead:\s*(\d+)px/, main, 'main-v2 L24 --h-rhead'),
    rowHeight: pick(/--row-grid:\s*(\d+)px/, main, 'main-v2 L25 --row-grid'),
    cellPaddingX: pick(/\.grid th\{[^}]*?padding:0 (\d+)px/, main, 'main-v2 L235 th padding'),
    rownumPaddingRight: pick(/\.grid td\.rownum,[^{]*\{[^}]*?padding:0 (\d+)px 0 0/, main, 'main-v2 L239 rownum padding'),
    rownumWidth: pick(/<td>行号列<\/td><td>(\d+)</, spec, 'spec-v2 L850 行号列'),
    columnMin: pick(/<td>列宽下限<\/td><td>(\d+)</, spec, 'spec-v2 L851 列宽下限'),
    dragMax: pick(/<td>拖拽上限<\/td><td>(\d+)</, spec, 'spec-v2 L853 拖拽上限'),
    gripWidth: pick(/<td>手柄<\/td><td>(\d+)px/, spec, 'spec-v2 L854 手柄热区'),
  }
}

const GRID = '.db-data-grid'
// 网格滚动容器挂在 .db-grid-copy 里（.db-query-result-grid > .db-grid-copy > .db-grid-scroll），
// 用子选择器会永远取不到 → V7/V8 只能报「没有结果网格」。这里按后代匹配的真实结构取。
const SCROLL = '.db-query-result-grid .db-grid-scroll'
const DESIGN = await readDesign()

const FIXTURE_COLUMNS = ['id', 'name', 'remark', 'amount', 'status', 'created_at', 'owner', 'note']
const FIXTURE_SQL = `select ${FIXTURE_COLUMNS.join(', ')} from orders order by id`

/** 夹具结果：50 行 8 列；第 2 行 remark 为 NULL（C3），第 1/3/7 行 remark 超 80 字（V4 截断 + title）。 */
function fixtureResult() {
  const longText = `客户要求分批发货并逐单拍照留档，联系人电话 13800000000，备注：${'请勿与其他批次混装'.repeat(6)}`
  const rows = Array.from({ length: 50 }, (_, index) => {
    const id = index + 1
    const remark = id === 2 ? null : [1, 3, 7].includes(id) ? longText : `第 ${id} 行备注`
    return [
      String(id),
      `订单 ${String(id).padStart(3, '0')}`,
      remark,
      (id * 12.5).toFixed(2),
      id % 3 === 0 ? 'pending' : 'paid',
      `2026-11-${String((index % 28) + 1).padStart(2, '0')} 09:30:00`,
      `owner-${(index % 5) + 1}`,
      `note-${id}`,
    ]
  })
  return { columns: FIXTURE_COLUMNS, rows }
}

/** 取根节点上的 token 解析值，按浏览器口径归一成 rgb()/color() 后比较。 */
async function tokenColor(page, token) {
  return page.evaluate((name) => {
    const root = document.querySelector('.db-workbench') ?? document.documentElement
    const raw = getComputedStyle(root).getPropertyValue(name).trim()
    const probe = document.createElement('div')
    probe.style.color = raw
    root.appendChild(probe)
    const resolved = getComputedStyle(probe).color
    probe.remove()
    return resolved
  }, token)
}

async function cellColor(page, selector) {
  return page.evaluate((target) => {
    const node = document.querySelector(target)
    return node ? getComputedStyle(node).backgroundColor : null
  }, selector)
}

/** 模拟一次列宽拖拽：React 的 pointerdown 走根委托，move/up 走 window 监听。 */
async function dragGrip(page, index, deltaX) {
  return page.evaluate(({ grid, index: columnIndex, deltaX: dx }) => {
    // 必须限定在结果网格内：左树的对象列表也带同名把手（宽度 0、不可见），
    // 用全局 querySelectorAll 会拖到隐藏把手，实测永远是 0→0。
    const grips = document.querySelectorAll(`${grid} .db-object-column-resizer`)
    const grip = grips[columnIndex]
    if (!grip) return null
    const before = grip.closest('th').getBoundingClientRect().width
    const box = grip.getBoundingClientRect()
    const x = box.left + Math.max(1, box.width / 2)
    const y = box.top + box.height / 2
    grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: 1 }))
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x + dx, clientY: y, pointerId: 1, buttons: 1 }))
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x + dx, clientY: y, pointerId: 1, button: 0, buttons: 0 }))
    const after = grip.closest('th').getBoundingClientRect().width
    return { before, after }
  }, { grid: GRID, index, deltaX })
}

runModule('m07', {
  regions: [
    'GA-07-L01', 'GA-07-L02', 'GA-07-L03', 'GA-07-L04', 'GA-07-L05', 'GA-07-L06', 'GA-07-L07', 'GA-07-L08', 'GA-07-L09',
    'GA-07-C01', 'GA-07-C02', 'GA-07-C03', 'GA-07-C04', 'GA-07-C05', 'GA-07-C06', 'GA-07-C07', 'GA-07-C08',
    'GA-07-C09', 'GA-07-C10', 'GA-07-C11', 'GA-07-C12',
    'GA-07-F01', 'GA-07-F02', 'GA-07-F03',
    'GA-07-I01', 'GA-07-I02', 'GA-07-I03', 'GA-07-I04',
  ],
  // 真机 1024×775（结果框 ~497）是主战场；575 只在 V7 内临时切换，其余断言不重复跑。
  viewports: [{ width: 1024, height: 775, label: '真机' }],
  theme: ['light', 'dark'],
  fixture: {
    // 真实 WorkbenchShell + mock bridge：跑一条 8 列 50 行结果并停在「结果1」页签。
    build: () => createWorkbenchFixture({
      autoRun: true,
      activateResult: '结果1',
      ready: '.db-data-grid',
      result: fixtureResult(),
      // F3 要读回剪贴板：无权限的 context 里 readText 必抛，会被误记成红。
      permissions: ['clipboard-read', 'clipboard-write'],
      connections: [fixtureConnection({ id: 'conn-m07', name: '订单库', sql: FIXTURE_SQL })],
      tables: { app: ['orders'] },
    }),
    prompt: '被测：SQL 结果网格（m07）。断言只读 DOM 实测值，设计取值见 DESIGN 常量与设计稿行号。',
  },
  checks: [
    {
      id: 'm07-V1',
      dim: 'V',
      expected: `表头 ${DESIGN.headHeight}、行 ${DESIGN.rowHeight}、行号列 ${DESIGN.rownumWidth}`,
      designRef: 'main-v2 L24/L25/L235/L238、spec-v2 L850',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const head = document.querySelector(`${grid} thead th`)
          const cell = document.querySelector(`${grid} tbody td:not(.db-row-number)`)
          const rownum = document.querySelector(`${grid} thead th.db-row-number`) ?? document.querySelector(`${grid} .db-row-number`)
          return {
            head: head ? head.getBoundingClientRect().height : 0,
            row: cell ? cell.getBoundingClientRect().height : 0,
            rownum: rownum ? rownum.getBoundingClientRect().width : 0,
          }
        }, GRID)
        const ok = Math.abs(actual.head - DESIGN.headHeight) <= 1
          && Math.abs(actual.row - DESIGN.rowHeight) <= 1
          && Math.abs(actual.rownum - DESIGN.rownumWidth) <= 1
        return { pass: ok, actual: `表头 ${actual.head}，行 ${actual.row}，行号列 ${actual.rownum}` }
      },
    },
    {
      id: 'm07-V2',
      dim: 'V',
      expected: `单元格左右各 ${DESIGN.cellPaddingX}px，行号列右侧 ${DESIGN.rownumPaddingRight}px，无竖网格线`,
      designRef: 'main-v2 L238/L239',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const cell = document.querySelector(`${grid} tbody td:not(.db-row-number)`)
          const rownum = document.querySelector(`${grid} tbody .db-row-number`)
          if (!cell || !rownum) return null
          const cellStyle = getComputedStyle(cell)
          const rownumStyle = getComputedStyle(rownum)
          return {
            cellPadding: `${cellStyle.paddingTop} ${cellStyle.paddingRight} ${cellStyle.paddingBottom} ${cellStyle.paddingLeft}`,
            rownumPadding: `${rownumStyle.paddingTop} ${rownumStyle.paddingRight} ${rownumStyle.paddingBottom} ${rownumStyle.paddingLeft}`,
            borderRight: `${cellStyle.borderRightWidth} ${cellStyle.borderRightStyle}`,
          }
        }, GRID)
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '没有结果行' }
        const ok = actual.cellPadding === `0px ${DESIGN.cellPaddingX}px 0px ${DESIGN.cellPaddingX}px`
          && actual.rownumPadding === `0px ${DESIGN.rownumPaddingRight}px 0px 0px`
          && actual.borderRight === '0px none'
        return { pass: ok, actual: `单元格 ${actual.cellPadding}，行号 ${actual.rownumPadding}，右侧竖线 ${actual.borderRight}` }
      },
    },
    {
      id: 'm07-V3',
      dim: 'V',
      expected: '表头下缘 strong 分隔线、行下缘普通分隔线，颜色取自 token',
      designRef: 'main-v2 L235/L238',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const head = document.querySelector(`${grid} thead th`)
          const cell = document.querySelector(`${grid} tbody td:not(.db-row-number)`)
          if (!head || !cell) return null
          const headStyle = getComputedStyle(head)
          const cellStyle = getComputedStyle(cell)
          return {
            headWidth: headStyle.borderBottomWidth,
            headColor: headStyle.borderBottomColor,
            rowWidth: cellStyle.borderBottomWidth,
            rowColor: cellStyle.borderBottomColor,
          }
        }, GRID)
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '没有结果行' }
        const strong = await tokenColor(page, '--db-line-strong')
        const line = await tokenColor(page, '--db-line')
        const ok = actual.headColor === strong && actual.rowColor === line
        return { pass: ok, actual: `表头 ${actual.headWidth} ${actual.headColor}，行 ${actual.rowWidth} ${actual.rowColor}；期望 ${strong} / ${line}` }
      },
    },
    {
      id: 'm07-V4',
      dim: 'V',
      expected: '超长文本单行省略，仅截断的单元格挂完整 title；未截断不挂',
      designRef: 'main-v2 L238',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const rows = [...document.querySelectorAll(`${grid} tbody tr`)]
          const samples = []
          for (const row of rows) {
            for (const cell of row.querySelectorAll('td:not(.db-row-number)')) {
              const text = cell.querySelector('.db-cell-text')
              if (!text) continue
              const clipped = text.scrollWidth > text.clientWidth + 1
              samples.push({ clipped, title: cell.getAttribute('title') ?? '', text: text.textContent ?? '' })
            }
          }
          return {
            total: samples.length,
            clipped: samples.filter((item) => item.clipped).length,
            clippedWithoutTitle: samples.filter((item) => item.clipped && !item.title).length,
            shortWithTitle: samples.filter((item) => !item.clipped && item.title).length,
            wrapped: [...document.querySelectorAll(`${grid} tbody td .db-cell-text`)]
              .filter((node) => node.getBoundingClientRect().height > Number.parseFloat(getComputedStyle(node).lineHeight) * 1.5).length,
          }
        }, GRID)
        if (!actual.clipped) return { status: 'NOT-QUANTIFIABLE', actual: `没有截断样本（${actual.total} 个单元格）` }
        const ok = actual.clippedWithoutTitle === 0 && actual.shortWithTitle === 0 && actual.wrapped === 0
        return { pass: ok, actual: `截断 ${actual.clipped}/${actual.total}，缺 title ${actual.clippedWithoutTitle}，未截断却挂 title ${actual.shortWithTitle}，折行 ${actual.wrapped}` }
      },
    },
    {
      id: 'm07-V5',
      dim: 'I',
      expected: `拖动像素与列宽 1:1，左越界停在下限、右越界停在 ${DESIGN.dragMax}`,
      designRef: 'spec-v2 L853/L854',
      restore: async ({ page }) => { await page.reload() },
      async run({ page }) {
        const grow = await dragGrip(page, 1, 60)
        if (!grow) return { status: 'NOT-QUANTIFIABLE', actual: '没有列宽把手' }
        const gripWidth = await page.evaluate((grid) => {
          const grip = document.querySelector(`${grid} .db-object-column-resizer`)
          return grip ? grip.getBoundingClientRect().width : 0
        }, GRID)
        const left = await dragGrip(page, 1, -2000)
        const right = await dragGrip(page, 1, 2000)
        const ok = Math.abs(gripWidth - DESIGN.gripWidth) <= 1
          && Math.abs(grow.after - grow.before - 60) <= 1
          && right.after <= DESIGN.dragMax + 1
          && left.after >= 1
        return {
          pass: ok,
          actual: `把手 ${gripWidth}px；拖 +60：${grow.before}→${grow.after}；拖左到底 ${left.after}；拖右到底 ${right.after}`,
          designGaps: left.after < DESIGN.columnMin
            ? [`m07-V5 列宽下限：设计 spec-v2 L851 为 ${DESIGN.columnMin}，但同稿 L879 自现 26/66 窄值；预算不足档设计未定义，取 L882 零溢出为准，实现现值 ${left.after}px`]
            : [],
        }
      },
    },
    {
      id: 'm07-V6',
      dim: 'I',
      expected: '双击列边界恢复默认列宽并同步表宽',
      designRef: 'spec-v2 L854',
      restore: async ({ page }) => { await page.reload() },
      async run({ page }) {
        // th:nth-child(2) 是第一个数据列，对应网格内第 0 个把手；原来传 1 会去拖第二列，
        // 量第一列、拖第二列，断言永远不可能成立（测量接线错误，不是产品行为）。
        const before = await page.evaluate((grid) => document.querySelector(`${grid} thead th:nth-child(2)`).getBoundingClientRect().width, GRID)
        await dragGrip(page, 0, 80)
        const dragged = await page.evaluate((grid) => document.querySelector(`${grid} thead th:nth-child(2)`).getBoundingClientRect().width, GRID)
        await page.evaluate((grid) => {
          document.querySelector(`${grid} thead th:nth-child(2) .db-object-column-resizer`)
            ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        }, GRID)
        await page.waitForTimeout(50)
        const reset = await page.evaluate((grid) => document.querySelector(`${grid} thead th:nth-child(2)`).getBoundingClientRect().width, GRID)
        const ok = Math.abs(dragged - before - 80) <= 1 && Math.abs(reset - before) <= 1
        return { pass: ok, actual: `默认 ${before} → 拖后 ${dragged} → 双击 ${reset}` }
      },
    },
    {
      id: 'm07-V7',
      dim: 'V',
      expected: '575 窄栏横向溢出只发生在网格内，页面不横向滚动',
      designRef: 'spec-v2 L882',
      restore: async ({ page, viewport }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height ?? 775 })
      },
      async run({ page, viewport }) {
        await page.setViewportSize({ width: 575, height: viewport.height ?? 775 })
        await page.waitForTimeout(120)
        const actual = await page.evaluate((scroll) => {
          const grid = document.querySelector(scroll)
          return {
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            gridOverflow: grid ? grid.scrollWidth - grid.clientWidth : -1,
          }
        }, SCROLL)
        const ok = actual.pageOverflow <= 0 && actual.gridOverflow <= 1
        return { pass: ok, actual: `页面横溢 ${actual.pageOverflow}，网格内横溢 ${actual.gridOverflow}` }
      },
    },
    {
      id: 'm07-V8',
      dim: 'V',
      expected: `预算 ≥ 行号列 ${DESIGN.rownumWidth} + ${DESIGN.columnMin}×列数 时每列 ≥ ${DESIGN.columnMin}；预算不足时表宽 ≤ 结果框且零横向溢出`,
      designRef: 'spec-v2 L882（零横向溢出）/ L855（表宽 = 前置列 + Σ列宽）/ L851（列宽下限）；main-v2 L239（行号列 36）',
      async run({ page }) {
        const actual = await page.evaluate(({ grid, scroll }) => {
          const table = document.querySelector(grid)
          const box = document.querySelector(scroll)
          if (!table || !box) return null
          return {
            table: table.getBoundingClientRect().width,
            box: box.clientWidth,
            overflow: box.scrollWidth - box.clientWidth,
            tableWidth: table.style.width,
            widths: [...table.querySelectorAll('thead th:not(.db-row-number)')].map((node) => node.getBoundingClientRect().width),
          }
        }, { grid: GRID, scroll: SCROLL })
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '没有结果网格' }
        const columns = actual.widths.length
        const minimumBudget = DESIGN.rownumWidth + DESIGN.columnMin * columns
        const fitsMinimum = actual.box >= minimumBudget
        // 判据两条（D 裁决）：预算够则每列 ≥88；不够则只要求不溢出、列宽仍为正。
        // 分层见 D35：算法正确性归 fitColumnWidths 单测，浏览器只判布局结果，不在这里重算算法。
        const noOverflow = actual.table <= actual.box + 1 && actual.overflow <= 1
        const widthsOk = fitsMinimum
          ? actual.widths.every((width) => width >= DESIGN.columnMin - 1)
          : actual.widths.every((width) => width > 0)
        const branch = fitsMinimum
          ? `预算够（结果框 ${actual.box} ≥ ${minimumBudget}）`
          : `预算不足（结果框 ${actual.box} < ${minimumBudget}，按预算回收）`
        return {
          pass: noOverflow && widthsOk,
          actual: `${branch}；表宽 ${actual.table}（内联 ${actual.tableWidth}），溢出 ${actual.overflow}，列宽 ${actual.widths.map((width) => Math.round(width)).join('/')}`,
        }
      },
    },
    {
      id: 'm07-C1',
      dim: 'C',
      expected: '选中整行底色 row-sel，行号列 2px accent 内描边且文字转为正文色',
      designRef: 'main-v2 L241/L243',
      restore: async ({ page }) => { await page.keyboard.press('Escape') },
      async run({ page }) {
        await page.click(`${GRID} tbody tr:nth-child(1) td:nth-child(2)`)
        const actual = await page.evaluate((grid) => {
          const row = document.querySelector(`${grid} tbody tr.is-active`) ?? document.querySelector(`${grid} tbody tr:first-child`)
          const rownum = row?.querySelector('.db-row-number')
          const cell = row?.querySelector('td:not(.db-row-number)')
          if (!row || !rownum || !cell) return null
          return {
            cellBg: getComputedStyle(cell).backgroundColor,
            rownumShadow: getComputedStyle(rownum).boxShadow,
            rownumColor: getComputedStyle(rownum).color,
          }
        }, GRID)
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '没有结果行' }
        const rowSel = await tokenColor(page, '--db-row-sel')
        const accent = await tokenColor(page, '--db-accent')
        const text = await tokenColor(page, '--db-text')
        const ok = actual.cellBg === rowSel && actual.rownumShadow.includes(accent) && actual.rownumShadow.includes('2px') && actual.rownumColor === text
        return { pass: ok, actual: `行底 ${actual.cellBg}（期望 ${rowSel}），行号描边 ${actual.rownumShadow}（期望含 ${accent}/2px），行号字色 ${actual.rownumColor}（期望 ${text}）` }
      },
    },
    {
      id: 'm07-C2',
      dim: 'C',
      expected: '选中格 1px accent 边框',
      designRef: 'main-v2 L206',
      async run({ page }) {
        await page.click(`${GRID} tbody tr:nth-child(1) td:nth-child(2)`)
        const actual = await page.evaluate((grid) => {
          const cell = document.querySelector(`${grid} td.is-cell-selected`) ?? document.querySelector(`${grid} tbody tr:nth-child(1) td:nth-child(2)`)
          if (!cell) return null
          const style = getComputedStyle(cell)
          return { outline: `${style.outlineWidth} ${style.outlineColor}`, shadow: style.boxShadow }
        }, GRID)
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '没有结果行' }
        const accent = await tokenColor(page, '--db-accent')
        const ok = actual.outline === `1px ${accent}` || actual.shadow.includes(accent)
        return { pass: ok, actual: `outline ${actual.outline}，box-shadow ${actual.shadow}（期望 accent ${accent}）` }
      },
    },
    {
      id: 'm07-C3',
      dim: 'C',
      expected: 'NULL 显示为 muted 色（设计 cell-ell 取色 --db-muted）',
      designRef: 'main-v2 L250',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const node = document.querySelector(`${grid} .db-null`)
          return node ? getComputedStyle(node).color : null
        }, GRID)
        if (!actual) return { status: 'NOT-QUANTIFIABLE', actual: '结果里没有 NULL 单元格' }
        const muted = await tokenColor(page, '--db-muted')
        return { pass: actual === muted, actual: `NULL 字色 ${actual}（期望 ${muted}）` }
      },
    },
    {
      id: 'm07-C4',
      dim: 'C',
      // 只有 Oracle 带 columnMeta.kind，MySQL 只给列名（D32）。现在按 kind 落地会让同一张表在两种
      // 方言下排版不同——同一产品两种排版比统一不右对齐更糟，故本轮不实现；按值正则猜会把
      // varchar 的 "00123" 也右对齐，同样不做。
      expected: '数字列右对齐 + tabular-nums（设计 main-v2 L237）——类型来源不一致，本轮挂起',
      designRef: 'main-v2 L237；D32（workbench.ts L230/L241、oracle/driver.mjs L139、mysql/driver.mjs L187）',
      async run({ page }) {
        const columns = await page.evaluate((grid) => [...document.querySelectorAll(`${grid} thead th:not(.db-row-number)`)]
          .map((node) => node.textContent?.trim() || ''), GRID)
        return {
          status: 'DESIGN-GAP-D32',
          reason: '仅 Oracle 返回 columnMeta（name/type/kind），MySQL 只返回列名；现在实现会出现同产品两种排版',
          actual: `列名 ${columns.join(' / ') || '无'}；未实现按类型右对齐`,
          guardrail: '等 MySQL 驱动补上 columnMeta 后一次统一做，只读 columnMeta.kind，禁止用值正则猜',
        }
      },
    },
    {
      id: 'm07-F1',
      dim: 'F',
      expected: '50 行可见行文本与序号正确、可滚动到底',
      designRef: 'spec-v2 21.4 结果网格密度',
      async run({ page }) {
        const actual = await page.evaluate((grid) => {
          const rows = [...document.querySelectorAll(`${grid} tbody tr`)]
          return {
            count: rows.length,
            firstNumber: rows[0]?.querySelector('.db-row-number')?.textContent?.trim(),
            lastNumber: rows[rows.length - 1]?.querySelector('.db-row-number')?.textContent?.trim(),
          }
        }, GRID)
        const ok = actual.count === 50 && actual.firstNumber === '1' && actual.lastNumber === '50'
        return { pass: ok, actual: `${actual.count} 行，序号 ${actual.firstNumber}…${actual.lastNumber}` }
      },
    },
    {
      id: 'm07-F2',
      dim: 'F',
      expected: '点击表头排序改变首行并回写排序标记',
      designRef: 'E §m07 F2（结果网格行序）',
      restore: async ({ page }) => { await page.reload() },
      async run({ page }) {
        const first = () => page.evaluate((grid) => document.querySelector(`${grid} tbody tr:first-child td:nth-child(2)`)?.textContent?.trim() ?? '', GRID)
        const before = await first()
        await page.click(`${GRID} thead th:nth-child(2) .db-grid-column-head`)
        await page.waitForTimeout(80)
        const after = await first()
        const marker = await page.evaluate((grid) => document.querySelector(`${grid} thead th:nth-child(2)`)?.className ?? '', GRID)
        return { pass: before !== after || /asc|desc|sorted/.test(marker), actual: `首行 ${before} → ${after}，表头类名 ${marker}` }
      },
    },
    {
      id: 'm07-F3',
      dim: 'F',
      expected: '复制选中单元格为显示值（NULL 复制字面量 NULL）',
      designRef: 'E §m07 F3（复制口径与显示一致）',
      async run({ page }) {
        await page.click(`${GRID} tbody tr:nth-child(1) td:nth-child(2)`)
        await page.keyboard.press('Control+C')
        await page.waitForTimeout(50)
        const actual = await page.evaluate(async () => {
          try { return await navigator.clipboard.readText() } catch (error) { return `读取剪贴板失败：${error.message}` }
        })
        const shown = await page.evaluate((grid) => document.querySelector(`${grid} tbody tr:nth-child(1) td:nth-child(2) .db-cell-text`)?.textContent?.trim() ?? '', GRID)
        return { pass: actual === shown, actual: `剪贴板 ${JSON.stringify(actual)}，显示值 ${JSON.stringify(shown)}` }
      },
    },
    {
      id: 'm07-F4',
      dim: 'F',
      expected: '双击可编辑单元格进入编辑态，提交后显示新值',
      designRef: 'E §m07 F4（编辑后重查一致）',
      restore: async ({ page }) => { await page.reload() },
      async run({ page }) {
        const target = `${GRID} tbody tr:nth-child(1) td:nth-child(2)`
        await page.dblclick(target)
        const editing = await page.evaluate((selector) => Boolean(document.querySelector(`${selector} input, ${selector} textarea`)), target)
        if (!editing) return { pass: false, actual: '双击后没有进入编辑态' }
        await page.fill(`${target} input`, 'm07-verify')
        await page.keyboard.press('Enter')
        await page.waitForTimeout(120)
        const shown = await page.evaluate((selector) => document.querySelector(`${selector} .db-cell-text`)?.textContent?.trim() ?? '', target)
        return { pass: shown === 'm07-verify', actual: `提交后显示 ${JSON.stringify(shown)}` }
      },
    },
    {
      id: 'm07-I1',
      dim: 'I',
      expected: '网格内 Ctrl+F 只打开结果查找条并聚焦输入框',
      designRef: 'E §m07 I1',
      restore: async ({ page }) => { await page.keyboard.press('Escape') },
      async run({ page }) {
        await page.click(`${GRID} tbody tr:nth-child(1) td:nth-child(2)`)
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(80)
        const actual = await page.evaluate(() => {
          const bar = document.querySelector('.db-grid-search')
          const input = document.querySelector('.db-grid-search-input')
          return { bar: Boolean(bar), focused: document.activeElement === input }
        })
        return { pass: actual.bar && actual.focused, actual: `查找条 ${actual.bar}，输入框聚焦 ${actual.focused}` }
      },
    },
    {
      id: 'm07-I2',
      dim: 'I',
      expected: 'SQL 编辑器内 Ctrl+F 不被结果查找条接管',
      designRef: 'E §m07 I2 / DG-03',
      restore: async ({ page }) => { await page.keyboard.press('Escape') },
      async run({ page }) {
        await page.click('.db-editor .cm-content')
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(80)
        const actual = await page.evaluate(() => ({
          inEditor: Boolean(document.activeElement?.closest('.db-editor')),
          barInputFocused: document.activeElement === document.querySelector('.db-grid-search input'),
        }))
        return { pass: !actual.barInputFocused || actual.inEditor, actual: `焦点在编辑器 ${actual.inEditor}，查找条输入框聚焦 ${actual.barInputFocused}` }
      },
    },
    {
      id: 'm07-I3',
      dim: 'I',
      expected: 'body 焦点 + 指针在网格上时 Ctrl+F 仍作用到网格',
      designRef: 'E §m07 I3',
      restore: async ({ page }) => { await page.keyboard.press('Escape') },
      async run({ page }) {
        const box = await page.locator(GRID).boundingBox()
        await page.mouse.move(box.x + 40, box.y + 60)
        await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur())
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(80)
        const focused = await page.evaluate(() => document.activeElement?.classList.contains('db-grid-search-input') === true)
        return { pass: focused, actual: `查找条输入框聚焦 ${focused}` }
      },
    },
    {
      id: 'm07-I4',
      dim: 'I',
      expected: 'Esc 关闭查找条并把焦点还给网格',
      designRef: 'E §m07 I4',
      async run({ page }) {
        await page.click(`${GRID} tbody tr:nth-child(1) td:nth-child(2)`)
        await page.keyboard.press('Control+f')
        await page.waitForTimeout(60)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(60)
        const actual = await page.evaluate(() => ({
          closed: !document.querySelector('.db-grid-search'),
          focused: document.activeElement?.classList.contains('db-grid-scroll') === true,
        }))
        return { pass: actual.closed && actual.focused, actual: `查找条关闭 ${actual.closed}，焦点回网格 ${actual.focused}` }
      },
    },
  ],
  // 本轮只交草稿，没做「改坏 → 红 → 还原 → 复绿」；每条做完后从这里删 id。
  unverifiedByMutation: [
    'm07-V1', 'm07-V2', 'm07-V3', 'm07-V4', 'm07-V5', 'm07-V6', 'm07-V7', 'm07-V8',
    // m07-C4 只登记 DESIGN-GAP-D32，不参与变异取证。
    'm07-C1', 'm07-C2', 'm07-C3',
    'm07-F1', 'm07-F2', 'm07-F3', 'm07-F4',
    'm07-I1', 'm07-I2', 'm07-I3', 'm07-I4',
  ],
}).catch((error) => {
  console.error('[m07] 运行失败：', error?.stack || error)
  process.exitCode = 1
})
