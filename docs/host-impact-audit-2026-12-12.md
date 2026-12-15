# 评审对象

- 分支：`cleanup/d0-redundancy`，HEAD `c3fcbb7`（chore(release): 版本对齐 1.0.27 并接入 pg/mssql 依赖），工作树有 70 项未提交改动；本报告结论对应**当前工作树**。
- 评审范围：`src/client` 全量「跨出插件边界、能影响 DSH 宿主行为」的机制——视口级浮层/弹框、全局事件监听、全局快捷键、全局 CSS、body 级 DOM 写入、宿主回调。重点覆盖 `workspace/parts/overlay/*`、`grid-copy/*`、`grid-search/*`、`cell-detail-viewer.tsx`、`sql/use-sql-tab-knowledge.ts`、`connection-tree-drag.ts`、`navigation-guard.ts`、`completion/*`、`style.css`、`style-runtime.ts`、`index.tsx`。
- 不在范围：宿主（DSH）自身实现，除 `@deepseek-ai/dsh-client-ui-sidebar-right` 已安装源码用于确认 `keepMounted` 语义；`node_modules` 中 dockkit 未随包安装，宿主隐藏非活跃页签的具体 CSS 手段属未覆盖。

# 结论摘要

- **真实缺陷（B）**：9 条，其中 4 条会直接让宿主「点不动 / 点空 / 被抢焦点」：H1 全视口弹框遮罩、H2 面板隐藏后弹框仍悬在宿主上、H3 关闭下拉吞掉宿主一次点击、H4 文档级焦点陷阱。
- **行为保持重构建议（R）**：2 条（H8 的卸载时机、H9 的跨窗口广播收敛）。
- **冗余清理建议（C）**：2 条（`dialog-layer` 常驻节点、`onDialogChange` 上报不全 + 空实现）。
- **架构建议（A，不自动实施）**：弹框「视口级模态」与「面板内嵌插件」的定位冲突（见 H1 的取舍），需要产品裁决后改。
- **明确保留项**：tooltip 层（`pointer-events:none` 且按 `workbenchBoundary` 收窄）、`useFindShortcut` 的 Ctrl+F（有焦点/悬停/`offsetParent` 三重护栏）、`query-result-grid` 的 `pointerdown` 关闭、`completion/interaction.ts` 的 `mousedown` 只记录不阻断、`runtime-compat.ts`（只补缺失内置方法）、`theme/*`（只读宿主主题，不写 DOM）。

# 发现

## H1 全视口弹框遮罩挡住整个宿主

- 类别 / 严重度 / 证据等级：B / 2（核心功能不可用、真实环境回归）/ 静态确认（CSS + 调用链完整，未真机复现）
- 位置与调用链：`src/client/style.css:184`（`.db-workbench.db-dialog-layer{position:fixed;inset:0;z-index:60;pointer-events:none}`）→ `style.css:185`（`.db-overlay{position:absolute;inset:0;pointer-events:auto;background:var(--db-backdrop)}`）→ `overlay/dialog-frame.tsx:19,31,32`（`useState(()=>dialogLayer())`，无条件 portal 到 body 层，`aria-modal`）→ `overlay/dialog-layer.tsx:12-22`（模块级单例挂 `document.body`）。共 37 处 `<DialogFrame>`（连接表单、删除确认、Kafka 命令构造、CSV 导入、知识库保存/合并、对象结构编辑等）。
- 触发条件：插件内打开任意弹框。
- 实际影响：遮罩覆盖整个浏览器视口，把宿主聊天区、左侧栏、其它面板一起变暗并吞掉点击（点宿主 = 点遮罩 = 关弹框）。弹框宽度按 `min(680/880/900px,100%)` 设计，本身就与体积无关，说明全屏遮罩不是宽度需要。
- 静态证据：`.db-overlay` 的定位父级是 `fixed; inset:0` 的 body 层，`pointer-events:auto` 未做任何区域裁剪；`DialogFrame` 的注释明确写了「正文 portal 到视口级层」。
- 最小修复方向：保留弹框在视口居中（宽度不变），把**遮罩矩形收窄到所属工作台**——`DialogFrame` 已通过 `anchor.current.closest('.db-workbench')` 拿到 owner，用其 `getBoundingClientRect()` 给 `.db-overlay` 定位（配 `ResizeObserver`），宿主区域不再被覆盖；`workbenchBoundary()` 已具备同一套边界语义可复用。独立窗口页（`windowMode`）下 owner ≈ 视口，行为自然不变。
- 验证方式：jsdom 断言 `.db-overlay` 的 `left/top/width/height` 等于工作台矩形且 `pointer-events` 只在矩形内；真机上弹框打开时点宿主输入框能聚焦、能发消息。
- 回滚边界：仅 `dialog-frame.tsx` 的遮罩定位 + `style.css:185` 相关规则；不动 `useDialog` 键盘栈。

## H2 面板隐藏/切走后弹框仍悬在宿主上

- 类别 / 严重度 / 证据等级：B / 2 / 静态确认（`keepMounted` + portal 逃出面板子树，两条都由源码确证）
- 位置与调用链：`src/client/index.tsx:107`（`keepMounted:true`，宿主不卸载正文）→ `database-workspace.tsx:278-285`（`visible` 只用于启停轮询）→ `:286`（`onDialogChange` 只上报 `form/deleteTargets/disconnectTarget/importOpen`）→ `index.tsx:49`（`onDialogChange: () => {}` 空实现）→ `overlay/dialog-layer.tsx:19`（portal 目标在 `document.body`，不在被隐藏的面板子树内）。
- 触发条件：弹框打开时用宿主快捷键收起右侧栏 / 切到同一栏的其它 tab（`visible` 变 false，但组件不卸载）。
- 实际影响：插件已不可见，整页仍被 H1 的遮罩挡住且键盘栈仍在——用户看到的就是「一个看不见来源的悬浮窗挡住宿主」。`visible` 全程没有关闭任何弹框/浮层。
- 最小修复方向：`visible === false` 时关闭 `form/deleteTargets/disconnectTarget/importOpen` 与保存/合并类弹框；或让 H1 的遮罩随 owner 变为不可见而隐藏（两者取其一，前者更彻底）。
- 验证方式：hook 运行时断言 `visible:true→false` 后弹框态清空；真机收起侧栏后点宿主立刻生效。
- 回滚边界：`database-workspace.tsx` 的 visible effect，不动业务弹框内容。

## H3 关闭下拉浮层时吞掉宿主的一次点击

- 类别 / 严重度 / 证据等级：B / 2 / 静态确认（拦截逻辑无条件，无区域判断）
- 位置与调用链：`overlay/overlay-events.ts:13-19`（`swallowDismissClick()` 在 window 捕获阶段 `preventDefault()+stopPropagation()`，500ms 兜底）→ `:28-33`（`outside()` 里只要不是浮层/锚点就无条件调用）→ 调用方 `controls/search-select.tsx:87`（命令条库/表选择器）、`sql-toolbar-template-picker.tsx:66`（查询选择器）。
- 触发条件：任一选择器浮层打开时，用户在宿主区域（聊天输入、发送按钮、页签）按下并抬起。
- 实际影响：这次 `click` 被全局拦掉——宿主按钮无响应、链接不跳转，且用户看不到任何提示（浮层只是「关掉了」）。
- 静态证据：`swallowDismissClick` 没有接收指针位置，`swallow` 监听在 `window` 捕获阶段，因此对宿主元素一样生效。
- 最小修复方向：只当 `pointerdown` 的 `target` 落在 `workbenchBoundary(anchor.current)` 内时才 swallow（用于避免「关浮层顺手按下同面板按钮」这一原始场景）；宿主区域不拦。
- 验证方式：单测直接调用 `useOverlayEvents` 的 outside 分支（或源码断言 + jsdom 派发事件），断言宿主 target 下 `defaultPrevented === false`；真机在聊天框输入时点发送。
- 回滚边界：`overlay-events.ts` 一处；两个调用方不改签名。

## H4 文档级焦点陷阱把焦点从宿主抢回插件

- 类别 / 严重度 / 证据等级：B / 3（交互状态错乱）/ 静态确认（document 级监听 + 可见性判据只认 rects）+ 合理怀疑（宿主隐藏非活跃页签的具体手段未验证）
- 位置与调用链：`overlay/dialog.ts:60`（`document.addEventListener('focusin', focus)`）→ `:43,55`（栈顶判定只要求 `getClientRects().length` 非空）→ `:54-58`（凡焦点不在弹框内就强制 `controls()[0].focus()`）。抽屉同样走这套：`use-drawer-focus.ts:7` → `useDialog`，使用方为 `workbench-shell.tsx:103`、`search-tree.tsx:33`、`ai-executions.tsx:147-148`、`object-detail-pane.tsx:59`。
- 触发条件：(a) 弹框/抽屉可见时点宿主任何输入框；(b) 宿主若用 `visibility:hidden` / 移出视口隐藏面板，隐藏的弹框仍满足 rects 判据，焦点会被反复拉回不可见控件。
- 实际影响：(a) 宿主输入被抢，键入落向插件；(b) 宿主「点哪都没反应」且找不到原因。
- 最小修复方向：给 `useDialog` 增加 `enabled` 维度（随面板可见性 + `checkVisibility()`/`offsetParent` 关闭），焦点从 `workbenchBoundary` 之外进入时不抢；面板隐藏时整栈让位。
- 验证方式：jsdom 模拟隐藏面板后 `focusin` 宿主输入框，断言 `document.activeElement` 不变；真机切走后点宿主输入。
- 回滚边界：`dialog.ts` 的 focusin 分支与新增 enabled 参数；调用方保持默认值。

## H5 Ctrl+S 被插件全局接管

- 类别 / 严重度 / 证据等级：B / 2 / 静态确认
- 位置与调用链：`sql/use-sql-tab-knowledge.ts:235-249`：`active` 为真即在 `window` 注册 `keydown`，命中 `Ctrl/Cmd+S` 后 `preventDefault()`，无焦点/区域判断。
- 触发条件：SQL 页签处于激活态（面板可被 `keepMounted` 保活），用户在宿主任何位置按 Ctrl+S。
- 实际影响：宿主的保存/浏览器行为被吞，插件去保存 SQL 或弹出「另存为模板」弹框（该弹框又会触发 H1 全屏遮罩）。
- 最小修复方向：加区域判据——`document.activeElement` 不在 `.db-workbench` 内时直接返回；`visible === false` 时不注册。
- 验证方式：源码断言 + 真机在聊天输入框按 Ctrl+S，断言无请求、无弹框。
- 回滚边界：单个 effect 的守卫条件。

## H6 全局 CSS 劫持宿主的 CodeMirror 补全浮层

- 类别 / 严重度 / 证据等级：B / 3 / 静态确认（选择器无插件前缀，且大量 `!important`）
- 位置与调用链：`style.css:905-928`（`.cm-tooltip.cm-tooltip-autocomplete…` 20 余条规则、`!important`）、`:1257`（`.cm-tooltip-autocomplete-disabled`）；`workspace/parts/theme/theme-tokens.ts:57`（把 `--db-*` token 设在 `.cm-tooltip.cm-tooltip-autocomplete` 这个**全局**选择器上，暗色变体用 `body[data-ds-dark-theme] .cm-tooltip…`）；`completion/interaction.ts:21`（`document.querySelectorAll('.cm-tooltip-autocomplete li')` 遍历并写 `title`，包含宿主自己的补全项）、`:60`（`tooltips({parent: document.body})`）。样式经 `style-runtime.ts:11-20` 常驻 `document.head`，插件隐藏/卸载后仍在。
- 触发条件：宿主自身有 CodeMirror 编辑器（聊天输入等）并使用自动补全。
- 实际影响：宿主的补全弹层被换成插件皮肤（面板底色、图标改成「词/表/列」、行高/宽度/字号被 `!important` 改写），出现与宿主主题不一致的视觉回归；`completionTitles` 还会给宿主补全项挂 `title`。
- 最小修复方向：插件已有按编辑器实例隔离的 `themeClass`（`interaction.ts:46,54,69`），把上述全局规则改成 `.cm-tooltip.cm-tooltip-autocomplete.<themeClass>`（或统一加 `[data-db-completion]` 前缀），`completionTitles` 只处理该实例 tooltip 内的 `li`。
- 验证方式：源码断言 style.css 中不存在裸 `.cm-tooltip.cm-tooltip-autocomplete` 顶格选择器；真机对比宿主补全样式改动前后。
- 回滚边界：`style.css` 该段 + `theme-tokens.ts` 的 token 选择器 + `completion/interaction.ts` 的选择器；插件自身补全外观不变。

## H7 拖拽连接树时向 body 写类名与内联样式

- 类别 / 严重度 / 证据等级：B / 5 / 静态确认
- 位置与调用链：`workspace/shell/connection-tree-drag.ts:20-31`（`body.classList.add('db-tree-dragging')` + `body.style.userSelect='none'`，结束时 `removeProperty`）→ `style.css:824`（`body.db-tree-dragging, body.db-tree-dragging *{cursor:grabbing!important}`）。
- 触发条件：拖动连接/文件夹行。
- 实际影响：拖动期间宿主全局光标变 grabbing；`removeProperty` 会连带删掉宿主自己设置的同名内联值（属性恢复不精确）；异常中断路径（组件保持挂载、指针在窗口外释放）依赖 `blur/pointercancel` 兜底。
- 最小修复方向：记录原内联值并在结束时还原（而非 `removeProperty`）；或在 `.db-workbench` 上挂类，仅用 `:has()`/作用域选择器约束光标。
- 验证方式：jsdom 断言结束时 `body.style.userSelect` 等于拖动前的值。
- 回滚边界：`connection-tree-drag.ts` 的 `setBodyDragging` 一处。

## H8 未保存草稿的 beforeunload 影响整个宿主关闭

- 类别 / 严重度 / 证据等级：B / 4（可恢复的功能错误）/ 静态确认
- 位置与调用链：`workspace/parts/navigation-guard.ts:21-25`（`dirty` 即挂 `window.beforeunload` + `returnValue=''`），`dirty` 来源 `sql/use-sql-tab-knowledge.ts` 的页签脏标记，页签被 `keepMounted` 保活。
- 触发条件：SQL 页签有未保存改动（哪怕用户已经切到别的 tab/会话）。
- 实际影响：用户关闭 DSH 窗口或刷新时被浏览器级「离开此网站？」拦住，与当前正在做的事无关；多页签时无法从提示里判断是谁。
- 最小修复方向：只在插件可见时注册；或改为插件内提示 + 宿主若提供脏态接口则对接（需先确认宿主契约）。
- 验证方式：hook 运行时断言 `visible:false` 时不注册 `beforeunload`。
- 回滚边界：`useNavigationGuard` 增加 enabled 参数。

## H9 window-return 长轮询 / BroadcastChannel 会主动打开页签

- 类别 / 严重度 / 证据等级：B / 3 / 静态确认（跨窗口语义未验证）
- 位置与调用链：`src/client/index.tsx:70-73`（`BroadcastChannel('dsh-database:window-return')`，收到即 `openWorkbench()`）→ `:77-92`（插件加载即开始 `/plugins/database/window-return` 长轮询，任意 200 立即 `openWorkbench()`）→ `:59-61`（`sidebarRight.openTab('database', {revealIfOpened:true})`）。
- 触发条件：任一窗口点了独立窗口页的「收回 DSH」；或宿主残留了未取走的待办标记。
- 实际影响：所有同源 DSH 窗口一起打开/聚焦数据库页签；用户正在别的面板操作时视图被打断。广播不携带窗口身份，无法只让发起窗口响应。
- 最小修复方向：广播与待办都带 `windowId`（或 conversationId）并由接收端过滤；待办取走即清，避免重复触发。
- 验证方式：两个窗口分别断言只在自己发起时打开。
- 回滚边界：`index.tsx` 的监听与宿主 `window-return` 路由协议需同步改。

## H10 Esc 被插件捕获收起详情

- 类别 / 严重度 / 证据等级：B / 5 / 静态确认
- 位置与调用链：`cell-detail-viewer.tsx:85-95`（`window` 捕获阶段拦 Esc → `onExpandedChange(false)`，未 `preventDefault`）。
- 触发条件：字段详情展开时，在宿主按 Esc。
- 实际影响：宿主的 Esc 语义（关面板/取消输入法）之外，插件详情被顺带收起；不阻断宿主，但属跨边界响应。
- 最小修复方向：焦点/悬停不在详情内时不响应。
- 验证方式：源码断言加 `contains(document.activeElement) || :hover` 判据。

# 验证记录

- 已执行命令与结果：`git rev-parse/status/log`（基线记录）；`Select-String` 全仓枚举 `createPortal|document.body|addEventListener|position:fixed|swallowDismissClick|useDialog|useDrawerFocus|<DialogFrame>`（用于覆盖矩阵，非通过性验证）。
- 受控测试：未新增、未运行（本轮为只读评审）。
- 真实数据库：NOT_RUN（与交互层无关）。
- 发布包 / 安装版 Desktop / 宿主：未重装；本报告针对当前工作树源码，宿主隐藏非活跃页签的具体实现（dockkit 未随包安装）为**未覆盖**。
- 失败、跳过、取消与 NOT_RUN：宿主侧 `visibility` 隐藏手段 NOT_RUN；H4(b)、H7 残留、H9 跨窗口行为标注为合理怀疑的部分，需真机复现后才能升级为「已复现」。

# 建议顺序

1. **H1 + H2 + H3 + H4**（一批）：这四条共同构成「悬浮窗挡住宿主」的全部可点击路径——遮罩越界、隐藏后残留、吞点击、抢焦点。H1/H3 改动小、可单测锁住；H2/H4 需要 `visible` 参与，建议同一批做。
2. **H5 + H10**（一批）：快捷键与 Esc 的区域判据，改动局部，风险低。
3. **H6**（单独一批）：全局 CSS 收窄到 `themeClass`，需要同步 `theme-tokens.ts` 生成器与 `style-css.ts`，属于样式回归面较大的一项。
4. **H7 + H8**（一批）：body 级副作用恢复与 `beforeunload` 时机。
5. **H9**：涉及宿主路由协议，需先确认协议可加字段，暂缓。
6. 清理项（`dialog-layer` 常驻节点、`onDialogChange` 空实现）：随 H2 一起处理，避免二次改动。
