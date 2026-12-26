/**
 * GA-01 应用外框：宿主顶栏/左轨/右面属宿主域，只核插件占位与是否越界遮挡。
 */
import { getBox } from './measure.mjs'

const HOST_REASON = '宿主域：顶栏/左轨/右面由宿主应用渲染，夹具与产品代码都不产出这些区域，无法也不应在此判定颜色与功能。'

export async function measureGa01(ctx) {
  const { page, viewport, theme, record, shot } = ctx
  const key = `${viewport}:${theme}`
  const rootShot = await shot('root', 'page')

  const root = await getBox(page, '.db-workbench')
  const app = await getBox(page, '#app')
  const fit = root && app ? Math.max(Math.abs(root.width - app.width), Math.abs(root.height - app.height), Math.abs(root.x - app.x), Math.abs(root.y - app.y)) : Number.NaN
  record.add('layout', {
    id: 'GA-01-L01', item: '工作区根占满宿主槽位（宽/高/原点）',
    designValue: '与 #app 槽位完全一致', designSource: '宿主域占位口径（无设计稿数值）；DatabaseWorkspace 根 .db-workbench',
    measured: { [key]: `根 ${round(root?.width)}×${round(root?.height)} @(${round(root?.x)},${round(root?.y)})；槽位 ${round(app?.width)}×${round(app?.height)}` },
    diff: round(fit), verdict: fit <= 0.5 ? 'PASS' : 'FAIL', evidence: rootShot,
  })

  const overflow = await page.evaluate(() => {
    const doc = document.documentElement
    const root = document.querySelector('.db-workbench')
    const style = root ? getComputedStyle(root) : undefined
    return {
      docScroll: doc.scrollWidth, viewport: window.innerWidth,
      rootScroll: root ? root.scrollWidth : 0, rootClient: root ? root.clientWidth : 0,
      overflow: style ? style.overflow : '',
    }
  })
  const overflowPixels = Math.max(overflow.docScroll - overflow.viewport, overflow.rootScroll - overflow.rootClient, 0)
  record.add('layout', {
    id: 'GA-01-L02', item: '不越出宿主槽位（无横向溢出 / 根容器裁切）',
    designValue: '0px 溢出', designSource: '宿主域占位口径；.db-workbench style.css#L3 overflow:hidden',
    measured: { [key]: `文档 ${overflow.docScroll}/${overflow.viewport}，根 ${overflow.rootScroll}/${overflow.rootClient}，overflow=${overflow.overflow}` },
    diff: overflowPixels, verdict: overflowPixels <= 1 && overflow.overflow === 'hidden' ? 'PASS' : 'FAIL', evidence: rootShot,
  })

  for (const [id, label] of [['GA-01-L03', '宿主顶栏占位'], ['GA-01-L04', '宿主左轨占位'], ['GA-01-L05', '宿主右面占位']]) {
    record.add('layout', {
      id, item: label, designValue: 'N/A', designSource: '宿主域，设计稿不含宿主外框',
      measured: { [key]: '夹具未渲染宿主外框，无法测量遮挡关系' }, diff: null, verdict: 'N/A', evidence: '',
    })
  }

  record.notApplicable('color', HOST_REASON)
  record.notApplicable('function', HOST_REASON)
  record.notApplicable('interaction', HOST_REASON)
}

function round(value) {
  return typeof value === 'number' ? Math.round(value * 100) / 100 : 0
}
