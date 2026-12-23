# 页内查找条（Ctrl+F，双壳共用）

> 单一真源：[`webview-app/src/findbar.js`](../webview-app/src/findbar.js)。Tauri 与 Electron 加载**同一份**
> 脚本（Electron 打包时由 `scripts/staged-inject.cjs` 清单拷入 `out/inject/findbar.js`）—— 改一必双壳验证。

## 行为

- **Ctrl+F**（macOS 上 Cmd+F）打开查找条并聚焦输入框；**Esc** 关闭并把焦点还给打开前的元素。
- 输入即搜：页内计数 `当前/总数`，无结果时显示「无结果」；`Enter` / `↓` 下一个，`Shift+Enter` / `↑` 上一个，
  `F3` / `Shift+F3` 也可翻页（循环）。
- 高亮走 **CSS Custom Highlight API**（`CSS.highlights` + `Highlight` + `::highlight()`），**不改页面 DOM**
  （不插 `<mark>`，避免撑爆 React / Vue 的节点树）；不支持该 API 的老内核退化为 `window.find()`（无总计数）。
- 匹配上限 `MAX_MATCHES = 5000`（防超长页面卡死）；跳过 `script / style / noscript / textarea / select /
  option / iframe / canvas / title` 与 `[hidden]` 子树；查找条自身节点不参与匹配。
- 当前命中会 `scrollIntoView`，并避开查找条自身高度（不被顶部面板挡住）。
- 输入法组字期间（`isComposing` / `keyCode === 229`）不处理 Enter / Esc。
- UI 挂在 **Shadow DOM**（宿主 `#__web2app_findbar__`，`all: initial`），不受页面 CSS 污染；跟随
  `prefers-color-scheme`（窗口主题设置会驱动它切换）。

## 注入点（漏一处 = 那个模式没有 Ctrl+F）

| 壳 / 页面 | 注入方式 | 位置 |
| --- | --- | --- |
| Tauri 单窗口主窗 | `.initialization_script(include_str!("findbar.js"))`（document-start，主世界）+ 页面加载完成兜底 `window.eval` | `webview-app/src/lib.rs` |
| Tauri 页签窗口 / 拖出独立窗口 | 同上（各自建窗 builder） | `webview-app/src/tabs/window.rs` |
| Electron 单窗口内容页 | `web2app:bootstrap` 带回 `findbarJs` → `preload.ts` 经 `webFrame.executeJavaScript` 注入主世界 | `app-ipc.ts` / `preload.ts` |
| Electron 页签内容页（`WebContentsView`，不挂 `preload.ts`） | 同步通道 `w2a:tab-findbar`（只认顶层框架）→ `tab-preload.ts` 执行 | `app-ipc.ts` / `tab-preload.ts` |

- Tauri 的 `initialization_script` 会作用于所有 frame；Electron 的 `preload` 将来也可能下放子框架 ⇒
  脚本开头 `window.self !== window.top` 早退。
- 重复注入是纯 no-op：`window.__web2appFindInstalled` 防重（Tauri 的加载兜底注入靠它）。
- 键盘监听挂在 `window` **捕获阶段**并 `stopImmediatePropagation()`：站点自己的 Ctrl+F（编辑器 / 站内搜索）
  不能抢在壳前面。
- Electron `preload.ts` 的 `isInternalPage()` 跳过内部页（splash / settings / shell / floaticon），与 Tauri
  侧只在内容页注入对齐 —— 设置页 / 壳页面不挂查找条。

## 调试 / 自动化入口

`window.__web2appFind = { open(), close(), search(q) }`（不暴露任何窗口能力；探针用 `search` 驱动计数）。
`window.__web2appFindInstalled === true` 可判断脚本是否注入。

## 契约守卫

`webview-app/src/contract_tests/theme_and_findbar_contract.rs` ⑤⑥ 钉住：两壳全部注入点、打包清单、
顶层框架闸、防重标记、捕获阶段 `stopImmediatePropagation`、Esc / Enter / F3、Highlight API 与调试入口。
运行期由 Electron 探针覆盖：`probe`（单窗口）与 `probe --tabs`（页签内容页）各有一条「Ctrl+F 打开 →
搜索计数 1/1 → 高亮 → Esc 关闭」断言。
