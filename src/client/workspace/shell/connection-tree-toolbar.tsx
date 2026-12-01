import { ChevronLeft, ExternalLink, FoldVertical, FolderPlus, Plus, RefreshCw, SquareArrowOutDownLeft, UnfoldVertical } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * 连接树头部：标题行（我的连接 + 一键展开/折叠 + 新建连接/新建文件夹/刷新目录）+ 搜索行，两行纵向排布。
 *
 * 结构对齐设计 ui-redesign-main-v2.html L110-119：`.side-head` 26 高、`.side-search` 24 高独占一行。
 * `{searchNotice}` 与树根（`data-drop-*`、`onMouseDown`、`onClickCapture`）
 * 仍在 connection-tree-list 内，因为它们直接参与拖拽与搜索结果呈现。
 */
export function ConnectionTreeToolbar({
  count, searchControl, onAddConnection, onCreateFolder, expandedAll, onExpandAll, onCollapseAll, onRefreshCatalog, onCollapse, onOpenBrowser, onReturnDsh,
}: {
  /** 连接总数，标题按 exec 显示「我的连接 · N」。 */
  count: number
  searchControl?: ReactNode
  onAddConnection(): void
  onCreateFolder(): void
  /** 文件夹与连接子树是否已全部展开：决定一键按钮是「折叠」还是「展开」。 */
  expandedAll: boolean
  onExpandAll(): void
  onCollapseAll(): void
  onRefreshCatalog?(): void
  /** 收起左栏：分隔条只保留 5px 拖拽线，折叠入口移到标题行。 */
  onCollapse?(): void
  /** 在系统浏览器新页签打开独立工作台；仅 DSH 插件模式提供，preview/standalone 不显示。 */
  onOpenBrowser?(): void
  /** 窗口页的「收回 DSH」；与 onOpenBrowser 互斥，窗口页不再显示弹出入口。 */
  onReturnDsh?(): void
}): ReactNode {
  const toggleLabel = expandedAll ? '折叠全部' : '展开全部'
  return <div className="db-sidebar-toolbar db-connection-search-toolbar">
    <div className="db-sidebar-head">
      <span className="db-sidebar-title">我的连接 · {count}</span>
      <div className="db-sidebar-tools">
        <button type="button" className="db-icon-button" aria-label={toggleLabel} title={toggleLabel} onClick={expandedAll ? onCollapseAll : onExpandAll}>{expandedAll ? <FoldVertical size={13}/> : <UnfoldVertical size={13}/>}</button>
        <button type="button" className="db-icon-button" aria-label="新建连接" title="新建连接" onClick={onAddConnection}><Plus size={13}/></button>
        <button type="button" className="db-icon-button" aria-label="新建文件夹" title="新建文件夹" onClick={onCreateFolder}><FolderPlus size={13}/></button>
        {onRefreshCatalog && <button type="button" className="db-icon-button" aria-label="刷新目录" title="刷新目录" onClick={onRefreshCatalog}><RefreshCw size={13}/></button>}
        {onReturnDsh
          ? <button type="button" className="db-icon-button" aria-label="收回 DSH" title="收回 DSH：关闭独立窗口，回到侧边栏工作台" onClick={onReturnDsh}><SquareArrowOutDownLeft size={13}/></button>
          : onOpenBrowser && <button type="button" className="db-icon-button" aria-label="在浏览器打开" title="在浏览器打开工作台，并关闭此侧边栏页签" onClick={onOpenBrowser}><ExternalLink size={13}/></button>}
        {onCollapse && <button type="button" className="db-icon-button" aria-label="收起连接栏" title="收起连接栏" onClick={onCollapse}><ChevronLeft size={13}/></button>}
      </div>
    </div>
    {searchControl && <div className="db-sidebar-search">{searchControl}</div>}
  </div>
}
