# UI Kit · 下拉与浮动菜单契约

Aila Studio · UI Kit 文档

- 适用范围：`js/ui-dropdowns.js`（行为）+ `brand/ui-kit.css`（视觉）。
- 契约所有权：本文档。模块与样式的头注释都指向这里（`js/ui-dropdowns.js:3`、`brand/ui-kit.css:2`）。
- 事实基线：2026-12-24，Edge（msedge，headless），实时服务 `http://127.0.0.1:8358/`；行号对应 265 行的 `ui-dropdowns.js` 与 28 行的 `ui-kit.css`。
- 本文只覆盖原生 select 的增强壳、透明 proxy 与浮动菜单；侧栏/dock 布局不在范围内。

## 1. 所有权与范围

- 页面触发器（select 本体）的外观仍由各页面自己的 select 样式决定，例如 `styles.css:83` 的 `select.app-select`、`brand/ref-params.css:93` 的 `.mp-select`。UI Kit 不重绘触发器，只接管输入与浮动菜单。
- UI Kit 的视觉契约只包含浮动层、菜单、选项、proxy 与 `.ui-dropdown-surface` 的通用表面（`brand/ui-kit.css`）。
- 模块不依赖任何具体页面：它对全文档扫描原生 select（见第 4 节）。

## 2. 加载与初始化

- 脚本位置：`index.html:129`，位于所有页面模块（`js/ref-*.js`）之后、`js/app.js` 之前；样式 `brand/ui-kit.css` 在 `index.html:28` 最后加载。
- 模块是 IIFE（`js/ui-dropdowns.js:4`），依赖全局 `window.AS`（`:6`）；`AS` 不存在时直接返回，不报错。
- 初始化时机：`document.readyState === 'loading'` 时挂 `DOMContentLoaded`，否则立即 `init()`（`:244`）。
- `init()`（`:245-261`）先 `scan(document)`，再启动 `MutationObserver`；重复调用被 `observer` 守卫（`:246`）。
- 浮动层 `#uiKitLayer` 惰性创建（`ensureLayer`，`:17-22`），首次打开菜单时才 append 到 `body`。实测启动时 `layerExistsAtBoot: false`，首次打开后存在。

## 3. 架构

三层职责：

| 层 | 节点 | 职责 |
|---|---|---|
| 原生层 | `select.ui-native-select` | 绘制、布局、值的唯一真源；保留页面自己的 select 样式 |
| 输入层 | `button.ui-select-proxy` | 覆盖在原生 select 之上，拥有指针/键盘输入与 combobox ARIA |
| 浮动层 | `#uiKitLayer > .ui-select-menu` | `role=listbox` 的选项列表，固定定位，全局唯一活动实例 |

- 模块状态是单例：`active`、`layer`、`seq`、`queued`、`observer`、`typeText/typeAt`（`:9-10`）。
- 数据流：`open()` 按 select 子节点构建菜单（`:113-159`）→ 用户选择时 `choose()` 写回 `select.selectedIndex` 并派发 `input`/`change`（`:85-94`）→ `sync()` 更新壳与 proxy（`:30-43`）。
- 同一时刻只允许一个活动菜单：`open()` 先 `close(false)`，再清空 `layer` 的全部子节点（`:116`、`:120-121`）。实测快速切换后 `layerChildren: 1`，只剩新菜单；前一个正在退场的菜单被立即移除。

## 4. 扫描选择器

- 原生 select 选择器（`:7`）：`select:not([multiple]):not([size]):not([data-ui-enhanced])`
  - `multiple` 排除；
  - 任意 `size` 属性排除（包括 `size=1`）；
  - `data-ui-enhanced` 保证幂等。
- 浮动表面选择器（`:8`）：`.menu`、`.popover`、`.ref-quick-models`、`.ref-integrations`、`.dlx-pop`、`.downloads-popover`、`.update-pop`、`.mp-menu`、`.ref-split-menu`。
- `scan(scope)`（`:228-236`）：
  1. 传入节点自身匹配 select 选择器时先 `enhance`；
  2. 对后代 `querySelectorAll(SELECTOR)` 并 `enhance`；
  3. 对自身与后代匹配 `SURFACES` 的节点执行 `classify`；
  4. 节点自身是 `select.ui-native-select` 时 `sync`，随后同步其内部所有已增强 select（`:234-235`）。
- `schedule()`（`:237`）用 `requestAnimationFrame` 合并重扫；MutationObserver 只在需要全量重扫时调用它（`:257-258`）。
- 实测排除结果：`multiple`、`size=3`、已带 `data-ui-enhanced=1` 的 select 都没有被包裹、没有 proxy；普通 select 被增强，无标签时 proxy `aria-label` 为 `选择选项: P`（标签 + 当前值）。
- 优化页接入约定（2026-12-28）：`ref-settings-runtime.js` 与 `ref-developer-runtime.js` 不再预写 `data-ui-enhanced`；该属性只由增强器在包裹后写入。运行时两页的触发器仍保留各自的紧凑几何，`brand/ref-settings-runtime.css` 与 `brand/ref-developer-runtime.css` 只桥接 `.ui-select` 内的宽度、悬停、焦点与箭头状态，菜单视觉统一由本文件所述的 `brand/ui-kit.css` 提供。

## 5. 壳/原生关系

- `enhance(select)`（`:204-217`）在原生 select 前插入 `span.ui-select.ui-shell[data-ui-shell=select]`，把 select 移入并加 `ui-native-select`（`:212-213`）。
- 原生 select 仍是可见的绘制源：实测增强后 select `opacity: 1`，select/proxy/wrapper 三者 `getBoundingClientRect` 完全一致（受控夹具 76×21 @ 180,128）。
- 原生 select 不再接收输入：
  - 样式 `pointer-events: none`（`brand/ui-kit.css:24`；实测计算值 `none`）；
  - `tabIndex = -1` 且 `aria-hidden=true`（`:181`；实测）。
- 页面把焦点给原生 select 时，模块把它转给 proxy（`:194`；实测 `select.focus()` 后 `document.activeElement` 是 `BUTTON.ui-select-proxy`）。
- proxy 是 `button[type=button]`（`:215`）：
  - `role=combobox`、`aria-haspopup=listbox`、`aria-expanded=false`、`tabIndex=0`；
  - 样式绝对定位覆盖整个壳：`position:absolute; inset:0; z-index:2; opacity:0; background:transparent`（`brand/ui-kit.css:25`；实测 `opacity: 0`、背景透明）；
  - 命中测试：控件中心 `elementFromPoint` 返回 `BUTTON.ui-select-proxy`。
- 值镜像（`:30-43`）：`sync()` 把 `select.value` 写入壳 `data-ui-value`（`:34`），并把 proxy `aria-label` 设为 `标签: 当前值`（`:37-39`）。
  - 实测：`value=e` 时 `data-ui-value=e`、`aria-label=探测标签: Echo`；选择 Alpha 后变为 `探测标签: Alpha`。
  - proxy 不再设置 `aria-valuetext`（全目录 grep 无该属性）。
- 标签优先级（`:37`）：`select[aria-label]` → `select.labels[0].textContent` → `选择选项`。三种来源均实测出现（`探测标签`、`底部选择`、`选择选项`）；同时存在时的先后顺序由源码 `:37` 定义，未单独构造冲突夹具。
- 禁用：`sync()` 切换壳 `is-disabled`、设置 proxy `disabled`（`:32-36`）；实测原生 select `opacity: 0.7`、proxy `disabled: true`。
- 布局镜像（源码行为，`:210-214`）：当原生 select 的计算 `flex`/`min-width`/`max-width`/`align-self` 非默认时，把 `flex`、`minWidth`、`maxWidth`、`alignSelf` 复制到壳，并把 select 设为 `width:100%; max-width:100%; min-width:0`。目的是让 `.mp-select.mp-wide { flex: 1 1 auto }` 这类触发器布局作用到新的 flex 项。该分支未单独做运行时测量。

## 6. 打开、关闭、选择

### open(select, preferLast)（`:113-159`）

- 条件：select 存在、未禁用、且不是当前活动 select（`:114-115`）。
- 可选索引 `enabledIndexes` 排除 option 自身禁用与父 optgroup 禁用（`:24-28`）。
- 菜单：`div.ui-select-menu.ui-dropdown-surface#ui-select-list-N`，`role=listbox`，`aria-label` 同标签优先级（`:122-124`）。
- `data-ui-shell=dropdown`、`data-ui-surface=select`（`:124`），并带 `data-keep-menu`（`:125-126`；实测存在，值为空串）。
- 菜单自身在 `mousedown` 落到 option 上时 `preventDefault`，保持 proxy 焦点（`:127-128`）。
- optgroup 渲染为 `div.ui-select-group` 文本头，`role=presentation`（`:130-136`，`:133`；实测 `DIV`/`presentation`）。
- option 渲染为 `button.ui-select-option`：`role=option`、`aria-selected` 反映当前选中、`disabled` 继承 option/optgroup（`:137-147`）。option 的 `mousedown` 被阻止、`mouseover` 跟随活动项、`click` 选择（`:144-146`）。
- 起始活动项：选中项在启用集合内则用它，否则第一个启用项；`preferLast` 时用最后一个启用项（`:150-151`）。
- 打开后：proxy `aria-expanded=true`、`aria-controls=<menu id>`（`:154`），调用 `setActive(start)` 与 `position(menu, select)`（`:155`），必要时绑定 select（`:157`），下一帧加 `is-active-surface`（`:158`）。

### close(restoreFocus)（`:72-83`）

- 先清空 `active`，重置 typeahead（`:74-75`）。
- proxy：`aria-expanded=false`，移除 `aria-activedescendant`（`:76`）。
- 菜单：移除 `is-active-surface`，交给 `AS.animateDismiss` 退场后移除（`:79-81`）。
- `restoreFocus` 为真时把焦点还给 proxy（`:82`）。
- 实测：调用后 `getActive()` 立即为 `null`；菜单节点在退场期间仍在 DOM，带 `is-closing`，并被 `AS.animateDismiss` 设置 `inert` 与 `aria-hidden=true`；动画结束后移除。

### choose(index)（`:85-94`）

- 先关闭菜单，再写 `selectedIndex`，随后派发冒泡的 `input` 与 `change`，最后 `sync`（`:89-93`）。
- 实测事件顺序为 `input` → `change`，均 `bubbles: true`；事件内读到的 `value`/`selectedIndex` 已是新值；壳与 proxy 标签同步更新。

### sync(select)（`:30-43`）

- 只处理位于 `.ui-select` 内的 select（`:31`）。
- 更新：`is-disabled`、`data-ui-value`、proxy 的 `disabled`、`aria-label`、`aria-expanded`（`:32-41`）。
- 属性写入经 `setAttr`（`:12`）：值相同则不重复写。
- 若当前打开的正是该 select 且已禁用，则 `close(false)`（`:42`；实测禁用后 active 变 null、菜单进入关闭态）。

## 7. 事件模型

| 位置 | 事件 | 行为 | 行号 |
|---|---|---|---|
| proxy | `mousedown` | 仅左键；`preventDefault` + `stopPropagation`；已打开则 `close(true)`，否则先 `AS.closeMenus()` 再 `open(select)` | `:182` |
| proxy | `click` | `preventDefault` + `stopPropagation` | `:183` |
| proxy | `keydown` | 禁用时忽略；打开态交给 `menuKey`；关闭态匹配打开键 | `:184-192` |
| proxy | `blur` | 延迟 0ms；焦点仍在 proxy 或进入菜单则忽略，否则 `close(false)` | `:195-200` |
| select | `focus` | 焦点转给 proxy | `:194` |
| select | `change` | `sync(select)` | `:201` |
| document（捕获） | `mousedown` | 目标不在菜单内且不是 proxy/select 时 `close(false)` | `:240` |
| document（捕获） | `scroll` | 目标不在菜单内时 `close(false)` | `:241` |
| window | `resize` | `close(false)` | `:242` |
| window | `blur` | `close(false)` | `:243` |
| menu | `mousedown` | 目标是 option 时 `preventDefault`，保持 proxy 焦点 | `:128` |
| option | `mousedown` | `preventDefault` | `:144` |
| option | `mouseover` | 未禁用时 `setActive(index)`（悬停跟随） | `:145` |
| option | `click` | `preventDefault`；未禁用时 `choose(index)` | `:146` |

实测：

- 外部 `mousedown` 后 `getActive() === null`，菜单进入退场。
- 窗口滚动（真实 `scrollTo`）后同上。
- `resize` 后同上。
- 派发的 `window` `blur` 事件后同上（该条为合成事件）。
- 再次点击 proxy：第一次打开、第二次关闭（`openBefore: true`、`openAfter: false`）。
- 打开下拉前若存在竞争浮层（`AS.openMenu`），点击 proxy 后 `#menuRoot` 子节点从 1 变 0，下拉处于活动态。
- 悬停禁用项不改变活动项；悬停启用项会改变。
- 点击启用项会选择并关闭（值 `e → a`，焦点回到 proxy）。
- 点击禁用项不改变值（保持 `b`），菜单关闭（`active: null`）。

## 8. 键盘

### 关闭态（`:191`）

proxy 上按 `Enter`、`Space`、`ArrowDown`、`ArrowUp`、`F4`、`Alt+ArrowDown` 打开；`ArrowUp` 与 `Alt+ArrowUp` 以最后一项为起点（`preferLast`）。实测七种按键全部打开；起始索引：`ArrowDown/Enter/Space/F4/Alt+ArrowDown` 为当前选中项（夹具中 1），`ArrowUp/Alt+ArrowUp` 为最后启用项（4）。

### 打开态 menuKey（`:161-174`）

- `ArrowDown` / `ArrowUp`：移动，循环，跳过禁用项（`:164-165`；`move` `:65-70`）。
- `Home` / `End`：第一个/最后一个启用项（`:166-167`）。
- `Enter` / `Space` / `Spacebar`：当前活动项启用时选择（`:168`）。
- `Escape`：关闭并还原焦点（`:169`）。
- `Tab`：关闭，不阻止默认行为（`:170`；`bindSelect` 在 `:187` 提前返回）。
- 单字符且无修饰键：前缀查找（`:171-173`）。

### 前缀查找 typeahead（`:54-63`）

- 700ms 窗口，超时清空（`:56`）。
- 只匹配启用项，比较 option 文本的小写前缀（`:59`）。
- 无匹配且输入超过 1 个字符时，退化为最后一个字符重试（`:61`）。

实测（夹具 Alpha/Bravo/Charlie(禁用)/Delta(禁用)/Echo，起始 4）：

- `ArrowDown → 0`，`ArrowUp → 4`，`Home → 0`，`End → 4`。
- `b → 1`，再 `r → 1`（多字符前缀）；800ms 后 `a → 0`（窗口重置）。
- `c → 0`（Charlie 禁用，不匹配）。
- 连续五次 `ArrowDown`：`1, 4, 0, 1, 4`（跳过 2、3）。
- 双字符回退：无匹配的 `x` 后按 `b`，活动项变为 1（Bravo）；单独 `z` 不改变活动项。
- `aria-activedescendant` 写在 proxy 上，等于活动 option 的 id；原生 select 上始终为 null。

### Tab 焦点

实测：Tab 后菜单进入关闭态（`is-closing`、`active: null`），焦点离开 proxy，落到 `BODY`（class 为 `chat-container-fixed ref-tab-scrollbar`）。

## 9. ARIA 契约

| 节点 | 属性 | 值 |
|---|---|---|
| proxy | `role` | `combobox` |
| proxy | `aria-haspopup` | `listbox` |
| proxy | `aria-expanded` | 打开 `true`，关闭 `false` |
| proxy | `aria-controls` | 打开时菜单 id；关闭后保留（实测） |
| proxy | `aria-activedescendant` | 活动 option id；关闭时移除 |
| proxy | `aria-label` | `标签: 当前值`（无值时只有标签） |
| 原生 select | `aria-hidden` | 永久 `true`（`:181`） |
| 菜单 | `role` | `listbox` |
| 菜单 | `aria-label` | 标签优先级文本（不含当前值，`:123`） |
| option | `role` | `option` |
| option | `aria-selected` | 打开时按 `selectedIndex` |
| 分组标题 | `role` | `presentation`（`:133`） |

源码事实：proxy 不设置 `aria-valuetext`；optgroup 头是普通 `div.ui-select-group`，带 `role=presentation`，没有 `aria-labelledby`（`:130-136`）；option 是未设 `tabindex` 的原生 button（`:138`），焦点管理依赖 proxy + `aria-activedescendant`。

## 10. 定位

- 浮动层：`position:fixed; inset:0; z-index:160; pointer-events:none`（`brand/ui-kit.css:4`；实测 `fixed / 160 / none / 0px`）。菜单自身 `pointer-events:auto`（样式 `:7`；实测 `auto`）。
- `position(menu, select)`（`:96-111`）：
  1. `cap = min(380, innerWidth - 16)`（`:98`）；
  2. `minWidth = min(max(96, round(select 宽度)), cap)`（`:99`）；
  3. `maxWidth = cap`（`:100`）；
  4. 先把菜单放到 `8px/8px`，再用 `offsetWidth/offsetHeight` 读取最终布局尺寸（`:101-103`）；
  5. 左边界夹取：`clamp(r.left, 8, vw - menuWidth - 8)`（`:104`）；
  6. 默认 `top = r.bottom + 6`；下方溢出且上方放得下时翻到上方 `r.top - menuHeight - 6`（`:105-106`）；
  7. 最终 `top` 再夹到 `[8, vh - menuHeight - 8]`（`:107`）；
  8. 写 `--ui-origin-x = round(r.left + r.width/2 - left)`（`:109`），并设 `data-ui-placement` 为 `top`/`bottom`（`:110`）。
- 实测（底部夹具）：select `top=875`、宽 35；菜单 `96×110`，`top=759`、`left=40`，`placement=top`，`originX=18px`，`minWidth=96px`，`maxWidth=380px`。按最终高度计算的期望 top 也是 759，二者一致（`offsetWidth/offsetHeight` 不受入场缩放影响）。
- 尺寸上限：`max-width:min(380px, calc(100vw - 16px))`、`max-height:min(328px, calc(100vh - 16px))`（样式 `:7`）。40 项长列表实测 `clientHeight=326`、`scrollHeight=1292`、`overflow-y:auto`、`overscroll-behavior:contain`；按 `End` 后活动项 39，菜单 `scrollTop=960`，活动项落在可视区内。
- 视口 480×800 实测：`maxWidth=380px`，菜单仍在视口内（`x=180,y=155,w=104,h=268`）。
- 滚动或缩放时不重定位，而是直接关闭菜单（`:241-242`；实测）。

## 11. 动画与 reduced motion

- 入场：`animation: ui-pop var(--motion-base) var(--ease-out) both`（样式 `:7`）；`ui-pop` 定义在 `brand/ref-foundation.css:43`，`--motion-base: 160ms`（`:23`）。
- 退场：`.is-closing` 使用 `ui-pop-out var(--motion-fast)`（样式 `:9`；`ui-pop-out` 在 `brand/ref-foundation.css:44`，`--motion-fast: 120ms`）。
- `transform-origin` 使用 `--ui-origin-x`；上方展开时原点改为底部（样式 `:8`）。
- `is-active-surface` 只是状态钩子：模块在下一帧添加（`:158`），关闭时移除（`:79`）；web 目录内没有任何 CSS 选择器引用它，不产生视觉效果。
- 退场移除由 `AS.animateDismiss`（`js/core.js:122-140`）完成：加 `is-closing`、设 `inert` 与 `aria-hidden`、聚焦 opener，然后等 `animationend`（限定 `ui-pop-out`）或 200ms 兜底定时器。
- reduced motion：`brand/ui-kit.css` 当前没有 reduced-motion 规则；生效的是 `brand/ref-foundation.css:54-56` 的全局规则（动画/过渡时长压到 `.01ms`）。
  - 实测（通过 Playwright `emulateMedia` 模拟 `prefers-reduced-motion: reduce`）：`animation-name` 仍为 `ui-pop`，option/check 的 `transition-duration` 为 `1e-05s`；
  - 菜单退场移除耗时：reduce 下 10ms，正常 134ms。

## 12. MutationObserver 与动态内容

- `observer.observe(document.body, { childList, subtree, attributes, attributeFilter: ['disabled','class','style','hidden','value'] })`（`:260`）。
- 属性记录：目标匹配 `select.ui-native-select` 时只 `sync` 该节点；其他属性变化标记需要重扫（`:251-254`）。
- 新增节点：逐个元素 `scan(n)`（`:255`）；只有存在未匹配的属性变化时才 `schedule()` 全量重扫（`:257-258`、`:237`）。
- `scan()` 会同步其范围内的已增强 select（`:234-235`），因此新增子树里的 select 会被处理，但单纯的 childList 变化不会触发全文档同步。
- 实测：
  - 动态插入 select 后（等待 150ms 再读）已增强（包裹 + proxy）。
  - `select.disabled = true` 后壳 `is-disabled`、proxy `disabled`。
  - 设置 `value` 属性会触发同步。
  - 仅给 `select.value` 赋值不会刷新壳：原生 `b` 时壳仍为 `a`、proxy 标签仍为 `探测标签: Alpha`；调用 `AS.uiKit.refresh()` 后壳变 `b`、标签变 `探测标签: Bravo`。
  - 菜单打开后新增 option：select 有 6 项，菜单仍是 5 项（打开时快照，不重建）。

## 13. 公开 API：AS.uiKit

`AS.uiKit` 定义于 `:263`，`AS.uiDropdowns` 是同一对象的别名（`:264`；实测 `aliasSame: true`）。

| 成员 | 签名 | 说明 |
|---|---|---|
| `version` | `string` | 实测 `1.0.0` |
| `scan(scope?)` | `void` | 扫描并增强 select、分类表面、同步范围内壳（`:228-236`） |
| `enhance(select)` | `void` | 手动增强一个 select（`:204-217`） |
| `sync(select)` | `void` | 刷新壳与 proxy（`:30-43`） |
| `classify(el)` | `void` | 给浮动表面加 `ui-dropdown-surface` 等标记（`:219-226`） |
| `refresh()` | `void` | 等同 `schedule()`，下一帧全量重扫（`:263`、`:237`） |
| `close(restoreFocus?)` | `void` | `close(!!restoreFocus)`（`:263`） |
| `getActive()` | `{select, menu, index} 或 null` | 活动实例；退场期间为 `null`（实测） |

- 实测成员键：`version, scan, enhance, sync, classify, refresh, close, getActive`。
- 与 `core.js` 的集成：`AS.closeMenus` 先检查 `AS.uiDropdowns.getActive()`，再调用 `AS.uiDropdowns.close(false)`（`js/core.js:151-152`）；打开下拉前模块也主动调用 `AS.closeMenus()`（`:182`）。实测打开下拉后调用 `AS.closeMenus()` 无异常，`getActive()` 变 `null`，菜单进入退场；无活动下拉时调用同样无异常。
- `AS.uiKit.close(true)` 实测会把焦点还给 proxy、`aria-expanded=false`、`getActive()=null`。

## 14. 样式扩展与维护

`brand/ui-kit.css` 当前 28 行，只包含下拉契约：

- 浮动层：`:4-5`（固定全屏、`z-index:160`、不吃指针、`color-scheme` 随主题）。
- 通用表面 `.ui-dropdown-surface`：`:6`（圆角变量、边框、背景、阴影；所有被 `classify` 的菜单共享）。
- 菜单：`:7-11`（尺寸、滚动、字体、入场动画、原点、退场态、滚动条）。
- 选项与分组：`:12-20`（选项、标签、hover/active、选中、勾选、禁用、分组、分组分隔线）。
- 壳与 proxy：`:23-27`（壳、原生 select 不吃指针、proxy 覆盖、禁用光标、focus-visible 轮廓）。

维护规则：

1. 新页面只需渲染原生 `select`，不要复制浮动菜单样式；触发器样式留在页面自己的 select 规则里（如 `select.app-select`）。
2. 新的浮动表面：把选择器加入 `js/ui-dropdowns.js:8` 的 `SURFACES`，由 `classify` 统一加 `ui-dropdown-surface`、`data-ui-shell=dropdown`、`data-ui-surface`（实测 `.menu`、`.popover`、`.ref-quick-models`、`.mp-menu`、`.ref-split-menu` 均被标记；已带 `data-ui-surface` 的节点保留自己的值）。
3. 表面外观统一走 `.ui-dropdown-surface`（`:6`），不要在页面上重复写边框/背景/阴影；只消费语义 token：`--surface-raised`、`--border`、`--shadow-popover`、`--text`、`--soft`、`--accent-text`、`--text-disabled`、`--faint`、`--scrollbar-thumb`、`--motion-*`、`--ease-out`（定义见 `brand/ref-foundation.css:3-27`，暗色 `:28-40`）。
4. 复用 `ui-pop` / `ui-pop-out`，不要复制关键帧（`brand/ref-foundation.css:42-44` 的约定）。
5. 不要引入第二个菜单容器：模块保证每层只有一个活动菜单（`:120-121`）。
6. 改选择器、ARIA 或键盘行为时，同步更新本文档与 `:263` 的 `version`。

主题：`brand/ui-kit.css` 没有暗色专用覆盖；边框与背景都来自语义 token（实测浅色边框 `rgb(228, 228, 234)`、暗色 `rgb(52, 52, 62)`，即各自的 `--border`）。

## 15. 已知边界（实测或源码事实）

- 菜单内容在打开时快照：之后新增/删除 option 不会重建菜单（实测 5 vs 6）。
- 仅给 `select.value` 赋值不会刷新壳；需要下一次 `scan`/`refresh`/`sync`（实测）。
- 退场期间节点仍在 DOM（`is-closing`、`inert`、`aria-hidden`），但 `getActive()` 立即为 `null`；正常 134ms、reduced motion 10ms 后移除。
- `aria-controls` 在关闭后保留（实测），`aria-activedescendant` 会移除。
- `optgroup` 头只有 `role=presentation`，没有 ARIA 分组语义；option 是原生 button，没有 `tabindex=-1`。
- 原生 select 被 `aria-hidden` 且 `tabindex=-1`，可访问控件只有 proxy。
- Escape 只在 proxy 拥有焦点时被处理（`:184-192`）；模块没有文档级 Escape 监听。
- 全局唯一活动下拉：切换时前一个菜单立即移除，没有退场动画（实测 `layerChildren: 1`）。
- 任意滚动（捕获阶段）都会关闭菜单；实测覆盖窗口滚动，其他滚动容器未逐一测量。
- `multiple` 和带 `size` 的 select 完全不被增强。
- 菜单宽高由 CSS `min()` 限制；两侧都放不下时只做夹取，不保证完全避让。

## 16. 验证命令

环境：`http://127.0.0.1:8358/`（实时服务），Edge headless。

控制台快速检查：

```js
AS.uiKit.version                                          // '1.0.0'
Object.keys(AS.uiKit)                                     // 8 个成员
document.querySelectorAll('select').length                // 启动时 2（聊天页参数面板）
document.querySelectorAll('select.ui-native-select').length // 同上，全部增强
document.querySelector('.ui-select-proxy').getAttribute('aria-label') // 形如 '上下文溢出策略: 截断中间'
```

实测启动时 `selects=2, native=2, shell=2, proxy=2, unenhanced=0`；两个都是参数面板的 `.mp-select`，标签分别为「上下文溢出策略: 截断中间」「草稿模型: 选择兼容的草稿模型」。

Playwright 复现模板（需已安装 `playwright-core` 与 Edge）：

```js
// verify-ui-kit.mjs
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://127.0.0.1:8358/', { waitUntil: 'load' });
await page.waitForTimeout(2500);
const api = await page.evaluate(() => ({
  version: AS.uiKit.version,
  keys: Object.keys(AS.uiKit),
  alias: AS.uiDropdowns === AS.uiKit,
  counts: {
    selects: document.querySelectorAll('select').length,
    enhanced: document.querySelectorAll('select.ui-native-select').length
  },
  firstProxyLabel: document.querySelector('.ui-select-proxy')?.getAttribute('aria-label')
}));
console.log(api);
await browser.close();
```

运行：

```powershell
node verify-ui-kit.mjs
```

人工回归清单：

1. 打开任一原生 select：菜单出现在触发器下方，空间不足时翻到上方。
2. `ArrowDown/ArrowUp/Home/End/Enter/Space/Escape/Tab` 行为与第 8 节一致。
3. 菜单打开时滚动页面、改窗口大小、点页面其他位置，菜单应关闭。
4. 暗色主题下菜单背景为 `--surface-raised`、边框为 `--border`。
5. 系统开启「减少动态效果」时，菜单几乎立即出现/消失（实测退场 10ms）。