# 页内查找条（Ctrl+F，双壳共用）

> 单一真源：[`webview-app/src/findbar.js`](../webview-app/src/findbar.js)。Tauri 与 Electron 加载**同一份**
> 脚本（Electron 打包时由 `scripts/staged-inject.cjs` 清单拷入 `out/inject/findbar.js`）—— 改一必双壳验证。

## 行为

- **Ctrl+F**（macOS 上 Cmd+F）打开查找条并聚焦输入框；**Esc** 关闭并把焦点还给打开前的元素。
  焦点在 iframe 内按 Ctrl+F 同样会打开顶层面板（子框架把请求上抛给顶层）。
- 输入即搜：页内计数 `当前/总数`，无结果时显示「无结果」；`Enter` / `↓` 下一个，`Shift+Enter` / `↑` 上一个，
  `F3` / `Shift+F3` 也可翻页（循环）。
- **子框架（iframe / frame）内容参与搜索**（同源与跨源都支持，含任意嵌套深度）：
  - 顶层框架 = 控制器：持有 UI、搜索本页、向直接子框架广播查询并汇总计数；
  - 子框架 = 工作节点：只响应直接父框架的 postMessage，搜自己文档、在自己 document 上登记高亮；
  - 顺序：本页命中在前，然后按 iframe DOM 顺序排各子框架子树；命中在子框架里时逐级请求父框架把对应
    iframe 滚进视口（`v` 消息逐级上抛）；
  - 子框架回包是异步的：计数先显示 `…`，200ms 内仍无命中才显示「无结果」。
- **真实站点常见形态**（srcdoc 同源 iframe 通过 ≠ 真实页面就能搜到）：
  - **开放 shadow root**：iframe 与正文都可能被 Web Components（Lit 等）渲染在 shadow DOM 里 ——
    iframe 收集（`frameElements`）与文本收集（`collectTextNodes`）都递归进入开放 shadow root
    （`querySelectorAll` / `TreeWalker` 本身不穿透 shadow 边界）；闭 shadow root 不可达，是已知边界。
  - **`about:blank` 帧**：动态创建后 `document.write()` 的 iframe —— Electron 的 preload 不会进入这种
    帧，由主进程在子框架加载完成 / 用户按 Ctrl+F 时补注入（`attachFindbarFrameInjection`）；且
    `document.open()` 会清掉 window 监听但保留全局与同一个 Document 对象，worker 用
    `documentElement` 身份识别文档被重写、复用同一组监听函数重新挂上（`addEventListener` 同函数去重）。
  - **晚加载 / 导航后的 iframe**：worker 就绪时向父框架发 `h`（hello），正在搜索的父框架把当前查询
    补发给它，不需要用户重新输入。
  - **PDF 查看器帧不参与**（`isFindbarExcludedFrame()`）：Electron 内置 PDF 查看器扩展帧
    （`chrome-extension://mhjfb…`）与它内嵌的 PDF 文档帧里，`window.parent.postMessage` 会被
    主进程判成 bad IPC 并**终止整个渲染进程**（Electron 45.3.2 / Chromium 156 实测：
    `Terminating renderer for bad IPC message, reason 319`），表现为点打印后 PDF 预览页签整页
    灰白、控制台无报错、标题不更新。判据：自身是扩展协议 / `document.contentType === 'application/pdf'`
    / `location.ancestorOrigins` 里出现扩展源（内嵌 PDF 帧自身仍是 http，只能靠祖先源识别）；
    PDF 文档本来也没有可用 DOM 文本可搜。取不到判据时按普通 iframe 处理。
- 高亮走 **CSS Custom Highlight API**（`CSS.highlights` + `Highlight` + `::highlight()`），**不改页面 DOM**
  （不插 `<mark>`，避免撑爆 React / Vue 的节点树）；不支持该 API 的老内核退化为 `window.find()`
  （`searchInFrames=true` 本身就会搜子框架；无总计数）。
- 匹配上限 `MAX_MATCHES = 5000`（每份文档；防超长页面卡死）；跳过 `script / style / noscript / textarea /
  select / option / iframe / frame / canvas / title` 与 `[hidden]` 子树；查找条自身节点不参与匹配。
- 当前命中会 `scrollIntoView`，并避开查找条自身高度（不被顶部面板挡住）。
- 输入法组字期间（`isComposing` / `keyCode === 229`）不处理 Enter / Esc。
- UI 只存在于顶层框架，挂在 **Shadow DOM**（宿主 `#__web2app_findbar__`，`all: initial`），不受页面
  CSS 污染；跟随 `prefers-color-scheme`（窗口主题设置会驱动它切换）。

## 框架协议（`postMessage`，命名空间 `__web2app_find_v1__`）

| 方向 | 类型 | 载荷 | 语义 |
| --- | --- | --- | --- |
| 父 → 子 | `q` | `{ id, q }` | 开始新搜索（`q` 为空 = 清全部高亮）；收到即重置本层状态并向下转发 |
| 子 → 父 | `r` | `{ id, count }` | 本子树命中总数（本层命中 + 各直接子框架回包之和）；子框架回包后再逐次更新 |
| 父 → 子 | `s` | `{ id, idx }` | 选中本子树内全局第 `idx` 个命中（`idx < 0` 清当前高亮并向下转发）；超出本层则按子框架顺序继续下传 |
| 子 → 父 | `v` | `{ id }` | 命中在本分支：请把承载它的 iframe 滚进视口，并继续上抛 |
| 子 → 父 | `o` | `{ id }` | 子框架内按下了 Ctrl+F：请顶层面板打开 |
| 子 → 父 | `h` | `{}` | 子框架 worker 就绪（晚加载 / 文档被重写后重挂 / 主进程补注入）：父框架若正在搜索则把当前查询补发给它 |

- 每个节点只接受**直接父框架**（`event.source === window.parent`）发来的 `q` / `s`，以及**直接子框架**
  （`isChildWindow(event.source)`）发来的 `r` / `v` / `o` / `h`；未知来源的投递一律忽略。
- `id` 为顶层递增的搜索代号：旧搜索的迟到回包直接丢弃（避免快速输入时计数乱跳）。
- 子框架仅在自己当前激活的分支（`activeChild`）上报 `v` 时才滚动对应 `iframe` 元素。

## 注入点（漏一处 = 那个模式没有 Ctrl+F）

| 壳 / 页面 | 注入方式 | 位置 |
| --- | --- | --- |
| Tauri 单窗口主窗 | `.initialization_script(include_str!("findbar.js"))`（document-start，主世界；WebView2 会注入**所有 frame**）+ 页面加载完成兜底 `window.eval` | `webview-app/src/lib.rs` |
| Tauri 页签窗口 / 拖出独立窗口 | 同上（各自建窗 builder） | `webview-app/src/tabs/window.rs` |
| Electron 单窗口内容页 / 拖出窗口（顶层） | `web2app:bootstrap` 带回 `findbarJs` → `preload.ts` 经 `webFrame.executeJavaScript` 注入主世界 | `app-ipc.ts` / `preload.ts` / `index.ts` |
| Electron 单窗口内容页 / 拖出窗口（子框架） | 内容窗口开 `nodeIntegrationInSubFrames` → `preload.ts` 子框架分支取 `w2a:findbar-src` 后注入 | `index.ts` / `preload.ts` |
| Electron 页签内容页（`WebContentsView`，顶层 + 子框架） | 同步通道 `w2a:findbar-src` → `tab-preload.ts` 执行；`WebContentsView` 开 `nodeIntegrationInSubFrames` | `app-ipc.ts` / `tab-preload.ts` / `tabs.ts` |
| Electron 子框架补注入（`about:blank` 帧 / 文档被 `document.open()` 重写） | 主进程在子框架 `did-frame-finish-load` 与用户按 **Ctrl+F**（`before-input-event`，不拦截按键）时对 `mainFrame.framesInSubtree` 逐个执行 `findbar.js`；三条内容页路径（单窗口 / 拖出窗口 / 页签内容视图）都挂 | `page-behavior.ts`（`attachFindbarFrameInjection`）/ `index.ts` / `tab-spawn.ts` |

- **Tauri** 的 `initialization_script` 会作用于所有 frame：顶层跑控制器，子框架跑 worker（脚本开头按
  `window.self !== window.top` 分叉，两种模式各有自己的防重标记）。
- **Electron** 默认 preload 不进子框架，因此内容窗口（单窗口 / 拖出窗口 / 页签 `WebContentsView`）显式开启
  `nodeIntegrationInSubFrames`；子框架分支**只**取公开的 `findbar.js` 源码注入，不注册任何窗口桥 /
  `bootstrap` / `extra` / 密码管理（`preload.ts`、`tab-preload.ts` 顶层主体仍由 `window.self === window.top`
  闸门包住）。壳页面（`shell-preload`）不开该开关。
- 重复注入是纯 no-op：顶层靠 `window.__web2appFindInstalled`；子框架的 worker 状态与监听函数只建一次
  存在 `window.__web2appFindFrameInst`，重装时复用同一组函数（`addEventListener` 同函数去重）；
  `document.open()` 重写文档后按 `documentElement` 身份识别并重置状态、重新挂监听。
- 键盘监听（顶层）挂在 `window` **捕获阶段**并 `stopImmediatePropagation()`：站点自己的 Ctrl+F（编辑器 /
  站内搜索）不能抢在壳前面；子框架内的键盘监听同样只接住 Ctrl/Cmd+F 并上抛 `o`。
- Electron `preload.ts` 的 `isInternalPage()` 跳过内部页（splash / settings / shell / floaticon），与 Tauri
  侧只在内容页注入对齐 —— 设置页 / 壳页面不挂查找条。

## 调试 / 自动化入口

`window.__web2appFind = { open(), close(), search(q) }`（仅顶层框架，不暴露任何窗口能力；探针用 `search`
驱动计数）。`window.__web2appFindInstalled === true`（顶层）/ `window.__web2appFindFrameInstalled === true`
（子框架）可判断脚本是否注入。

## 契约守卫

`webview-app/src/contract_tests/theme_and_findbar_contract.rs` ⑤⑤b⑤c⑤d⑤e⑥ 钉住：两壳全部注入点、打包清单、
Electron 内容窗口的 `nodeIntegrationInSubFrames` 与主进程子框架补注入（`attachFindbarFrameInjection` 三条
路径）、顶层 / 子框架防重标记与监听复用、捕获阶段 `stopImmediatePropagation()`、Esc / Enter / F3、
Highlight API 与调试入口、框架协议（父框架来源校验、计数上抛、选中下传、iframe 滚动上抛、子框架 Ctrl+F
上抛、hello 补发查询）、开放 shadow root 的 iframe / 文本遍历、PDF 查看器帧排除（判据函数存在且排在
`installFrameWorker()` 之前）。
运行期由 Electron 单测 `test/findbar-pdf-guard.test.ts` 在 vm 里真实执行 findbar.js 验证：扩展协议帧 /
application/pdf 文档 / 祖先源含扩展的子框架都不发 hello、不装 worker，普通 http 子框架照常发 hello。
运行期由 Electron 探针覆盖：`probe`（单窗口）与 `probe --tabs`（页签内容页）各有「Ctrl+F 打开 → 搜索计数
1/1 → 高亮 → Esc 关闭」以及「iframe 内文本可搜（计数 1/1、高亮落在子框架 document）→ Esc 清子框架高亮 →
iframe 内按 Ctrl+F 打开顶层面板」断言；页签探针另有 P13d 覆盖 shadow DOM 内 iframe / iframe 内 shadow
root 文本 / `about:blank`（`document.write`）补注入 / 晚加载 iframe 自动补发查询（单窗口探针覆盖前两项中
的 shadow DOM iframe 与 about:blank）。
