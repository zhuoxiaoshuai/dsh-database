export type WorkspaceTarget = {connectionId:string;generation?:string}
export type KnowledgeTreeAction = 'open' | 'similar' | 'insert' | 'archive'
/** 查询列表页签的作用域：始终是某个库；连接级不再有查询入口。 */
export type QueriesScope = {schema:string}
/** 左树选中的具体对象：root 决定工作区展示哪个分类，ref 交给数据源自己的读取接口。 */
export type CatalogObjectSelection = {ref:string;title:string;kind:'topic'|'group'|'group-topic'}
export type WorkspaceAction = WorkspaceTarget & {actionId:number;payload:
  | {kind:'open-object';schema:string;name:string;objectKind:'table'|'view'}
  | {kind:'catalog';root:string;selection?:CatalogObjectSelection}
  | {kind:'open-catalog-object';root:string;selection:CatalogObjectSelection}
  | {kind:'focus';focus:import('../tree-focus.ts').TreeFocus}
  | {kind:'menu';schema:string;name:string;objectKind:'table'|'view';event:{clientX:number;clientY:number;currentTarget:EventTarget|null}}
  /** 左树「查询」分组：点分组切到对象页签的查询分类；scope 决定列表里只看哪个库。 */
  | {kind:'queries';scope:QueriesScope}
  /** 数据库 / 查询分组右键新建空查询；schema 固定目标库。 */
  | {kind:'new-query';schema?:string}
  /** 左树查询条目的动作；只带 id，具体条目由工作区按当前连接取。 */
  | {kind:'knowledge';id:string;action:KnowledgeTreeAction}}