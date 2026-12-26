import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check } from 'lucide-react'
import { SqlRunWorkspace } from '../../src/client/sql-run-workspace.tsx'
import { QueryResultFrame } from '../../src/client/workspace/parts/layout/query-result-frame.tsx'
import { QueryResultGrid } from '../../src/client/query-result-grid.tsx'
import { ResultExportButtons } from '../../src/client/results.tsx'
import { themeVariables } from '../../src/client/workspace/parts/theme/theme-tokens.ts'
import '../../src/client/style.css'

const connection = {
  id: 'fixture', generation: 'g1', name: 'Fixture', dialect: 'mysql',
  environment: 'sit', database: 'app', live: true, health: 'ready',
}

const NORMAL_ROWS: (string | null)[][] = Array.from({ length: 12 }, (_, i) => [
  String(i + 1),
  `ORD-20261112-${8801 + i}`,
  ['华星智能', '恒远物流', '蓝湾科技', '中鼎制造', '云图数据', '启明能源', '宏达建材', '星野文化', '海川物流', '锦程贸易', '北辰精密', '德胜电子'][i],
  ((i + 1) * 3260.5).toFixed(2),
  ['已支付', '已支付', '待支付', '待支付', '已退款', '已支付', '已支付', '待支付', '已支付', '已退款', '已支付', '待支付'][i],
  i === 0
    ? '对公转账，合同号 HT-2026-0912；' + '客户要求 11 月 20 日前完成首批交付，尾款见票后 15 天结清。'.repeat(4)
    : '月结',
])

const LONG_TEXT = NORMAL_ROWS[0][5] as string

const COLUMNS = ['id', 'order_no', 'customer_name', 'amount', 'status', 'remark']

function scenarioResult(scenario: string) {
  if (scenario === 'empty') return { columns: COLUMNS, rows: [] as (string | null)[][], truncated: false, elapsedMs: 12, affectedRows: 0 }
  if (scenario === 'large') {
    return {
      columns: COLUMNS,
      rows: Array.from({ length: 5000 }, (_, i) => [
        String(i + 1),
        `ORD-${String(202600000 + i)}`,
        `客户-${i % 97}`,
        ((i % 500) * 13.25).toFixed(2),
        i % 3 ? '已支付' : '待支付',
        `批量生成行 ${i + 1}`,
      ]),
      truncated: false,
      elapsedMs: 88,
      affectedRows: 5000,
    }
  }
  return { columns: COLUMNS, rows: NORMAL_ROWS, truncated: false, elapsedMs: 37, affectedRows: 3 }
}

function Fixture() {
  const params = new URLSearchParams(location.search)
  const scenario = params.get('scenario') || 'normal'
  const [dark, setDark] = useState(params.get('theme') === 'dark')
  const [pane, setPane] = useState<'result' | 'message' | 'summary'>('result')
  const [selected, setSelected] = useState<{ row: number; col: number }>()
  const [resultOpen, setResultOpen] = useState(true)
  const [retryCount, setRetryCount] = useState(0)
  const [rows, setRows] = useState(() => scenarioResult(scenario).rows)
  const base = scenarioResult(scenario)
  const result = { ...base, rows }
  const retry = () => { setRetryCount(value => value + 1); setRows(scenario === 'empty' ? NORMAL_ROWS : base.rows) }
  useEffect(() => { (window as unknown as { __setTheme(value: boolean): void }).__setTheme = value => setDark(Boolean(value)) }, [])
  const vars = themeVariables('mist-green', dark ? 'dark' : 'light') as unknown as React.CSSProperties
  // 结果头动作镜像产品：复制/收起/删除由 QueryResultFrame 提供，CSV/JSON 走 exportActions；
  // 页脚只保留执行来源提示，避免夹具把导出动作放在页脚造成「头部动作数」失真。
  return <div className={'db-workbench' + (dark ? ' db-dark' : '')} style={vars} data-fixture-theme={dark ? 'dark' : 'light'}>
    <output id="retry-count" hidden>{retryCount}</output>
    <output id="pane" hidden>{pane}</output>
    <output id="row-count" hidden>{result.rows.length}</output>
    <SqlRunWorkspace
      connection={connection as never}
      schema="app"
      sql="SELECT id, order_no, customer_name, amount, status, remark FROM app.orders"
      onChange={() => {}}
      onRun={() => {}}
      resultKey={`fixture-${scenario}`}
      resultOpen={resultOpen}
      onResultOpenChange={setResultOpen}
      actions={{ save: false, explain: false, ai: false }}
      resultFrame={<QueryResultFrame
        keepFoot
        footClassName="db-sql-result-foot"
        pane={pane}
        onPaneChange={setPane}
        onDelete={() => {}}
        status={<span className="db-query-result-status"><Check size={11} aria-hidden="true" />成功</span>}
        summaryView={<div className="db-result-summary-pane">
          <dl>
            <div><dt>返回行数</dt><dd>{result.rows.length}</dd></div>
            <div><dt>执行耗时</dt><dd>{`${result.elapsedMs} ms`}</dd></div>
            <div><dt>影响行数</dt><dd>{result.affectedRows}</dd></div>
          </dl>
          <p className="db-result-summary-note">统计来自本次执行结果，为工作台增强（非 Navicat 功能）。</p>
        </div>}
        summary={<span>{`${result.rows.length} 行 · ${result.elapsedMs} ms`}</span>}
        exportActions={<ResultExportButtons result={result} />}
        actions={<>
          <span className="db-muted db-sql-foot-hint" role="status" title="人工 SQL · 按数据库账号权限执行">人工 SQL · 按数据库账号权限执行</span>
        </>}
        message={<pre className="db-cell-detail">Fixture message: 本次执行 1 条语句，0 条警告。</pre>}
      >
        <QueryResultGrid
          result={result}
          readOnly
          allowInsert={false}
          primaryKeys={[]}
          changed={{}}
          draftRows={[]}
          selected={selected}
          onSelect={setSelected}
          onEditStart={() => {}}
          onEditCommit={() => {}}
          onEditCancel={() => {}}
          onRowSelect={row => setSelected({ row, col: 0 })}
          onContext={() => {}}
          emptyRetry={retry}
          detailColumn={selected ? result.columns[selected.col] : undefined}
          detailValue={selected ? result.rows[selected.row]?.[selected.col] : undefined}
        />
      </QueryResultFrame>}
    />
    <output id="long-text" hidden>{LONG_TEXT}</output>
  </div>
}

createRoot(document.getElementById('app')!).render(<Fixture />)
