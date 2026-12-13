# Electron 多页签（M5）设计方案 · 目标、调研、选型与目标结构

> 分册 · 上级索引 [Electron 多页签（M5）设计方案](../electron-tabs-design.md)（**章节号沿用原编号，未重排**）

---

## 1. 业务目标与验收标准

### 1.1 目标

`config.json` 的 `tabs_enabled=true` 时，Electron 绿色版呈现与 Tauri 版**观感一致**的多页签
（顶部标签栏 + 多个内容页，共享同一份 cookie/localStorage 与同一套代理链路）；
`tabs_enabled=false`（默认）时，行为与当前单窗口模式**逐条不变**。

### 1.2 验收标准（可观测、有退出码）

| # | 判据 | 手段 |
| :-- | :--- | :--- |
| A1 | 单窗口模式**零回归**：现有 `probe` 全绿（设计基线 138 条 @ 2026-09-27；**v1.76 起 150 条**；条数随探针演进，以实跑输出为准） | `pnpm run probe --no-sandbox --in-process-gpu`，退出码 0 |
| A2 | 多页签模式：新增断言组全绿 | 同上，加 `--tabs`（见 [探针与验证清单](delivery-and-verification.md) §8） |
| A3 | **打包产物**自带探针在两种模式下均退出码 0 | `Start-Process -Wait -PassThru` 取 `ExitCode`。⚠️ 前提：**探针的起窗模式必须由探针标志决定、不受 `tabs_enabled` 影响**（v1.6 修复）——否则 `tabs_enabled=true` 的包里 `--probe` 会以页签模式起窗而失败 |
| A4 | 标签栏与内容区**逐像素**不重叠、不留缝 | §8 的「位置 + 存在性」成对判据 |

【默认补全】平台 Win10+ x64 绿色版、不做代码签名；页签上限 32（对齐 Tauri `MAX_TABS` 熔断）；
关闭最后一个页签 = 关闭宿主窗口（对齐 Tauri `close_tab_inner`）；不做页签拖拽排序 / 标签栏溢出菜单 /
页签恢复（Tauri 版同样没有）；不新增 `config.json` 字段，上限写成代码常量而非配置项。

---

## 2. 调研结论（仅保留影响设计的结论）

- **视图 API**：`BrowserView` 自 Electron 30 废弃 → 用 `WebContentsView`（现行一等 API，
  `setBounds` / `setVisible` / `setBackgroundColor` 齐备）；`<webview>` 被官方劝退且需开 `webviewTag`
  （与 `preload.ts` 的安全基线冲突）。
- **关键差异**：`WebContentsView` 默认白底（`BrowserView` 透明）需 `setBackgroundColor` 顶首帧；
  无 `setAutoResize`，监听窗口 `resize` 后自行 `setBounds`；视图**不随窗口关闭自动销毁**，必须自己 `close()`；
  `BaseWindow` **自身没有 `webContents`**，而 `BrowserWindow` 有——这一条是选型分水岭。
- **Tauri 侧**：单窗口多 webview 仍是不稳定特性（需 `unstable` feature，官方 PR 自述「API isn't
  finished yet」，另有 wry#583 Windows 同步命令死锁）⇒ 两壳**必然不同构**，**不要移植 `tabs.rs` 形态**；
  Electron 侧「一个窗口、一个壳、N 个内容视图」实现量比 Tauri 侧少一个量级。
- **社区落地形态（2026-09-17 联网核查）**：真正落地的多页签应用（electron-browser-shell / aka-browser）
  **都用 `BrowserWindow` 当壳**（窗口自身 renderer 画标签栏）+ 子 `WebContentsView` 承载内容；
  `BaseWindow` 只见于官方/教学示例，且普遍没有可拖动的自绘 chrome。曾经的默认库 `electron-tabs` 已停更。
- **上游限制（三条都指向同一设计约束：chrome 与内容永不重叠）**：
  - electron#43320：视图**重叠**时拖拽区判定是**并集**，维护者明确上游不修 ⇒ 平铺布局天然规避；
  - electron#41044（Windows 子视图可能被画在窗口内容之下）：**已关闭**，A′ 依赖它，已真机验证未回归（§8.3 V4）；
  - macOS 原生页签 `addTabbedWindow()` **仅 macOS**，Windows 无捷径。

---

## 3. 前置实测结论（本地 Electron 44.4.1，主机 DPI=200%，均为实测非文档推断）

| # | 结论 | 对设计的影响 |
| :-- | :--- | :--- |
| 1 | `BrowserWindow.contentView` 可挂子 `WebContentsView`（`children: 0 → 1`，引用一致） | **A′ 根基成立**。v1.0 曾由「children=0」推出「必须换 `BaseWindow`」，**推理过度、已推翻**（v1.1 更正） |
| 2 | `BrowserWindow.fromWebContents()` **不能区分壳与内容**（壳与子视图的 `webContents` 都解析到宿主窗口） | 窗口按钮等特权命令必须**校验 `e.sender.id === hostWin.webContents.id`**（§7-3） |
| 3 | `getBounds()` 与 `getContentBounds()` 在 Windows 无边框窗口差 1px | 内容视图 bounds 必须用 **`getContentBounds()`** 推算，否则右/上边留缝或压 1px |
| 4 | `setBounds` / `setVisible` 均为 **DIP 坐标**、双向可读；重复 `addChildView` = 抬到最上且 children 数不增；数组顺序从下到上（末尾最上）；`View` 无 `setZIndex` | 切换首选 `setVisible`（不动 z-order）；z-order 可显式控制，**不需要**像 Tauri 那样乘 DPI + `place_tab` 三轮回环校准 |
| 5 | `ready-to-show` 在视图上**不触发**（属 `BrowserWindow` 专有；同一窗口自身页面正常触发） | 内容视图首帧信号用 `did-finish-load` / `dom-ready` + `setBackgroundColor` 顶白帧；窗口级首帧时序保留 |
| 6 | `webContents.close()` **不会自动摘除视图**（T2 探针暴露：children 不减少、关闭视图仍可见） | 必须显式 `removeChildView(view)`（对非子视图是 no-op，安全） |
| 7 | `page-title-updated` 可直接取到标题（`getTitle()` 一致） | 页签标题**不需要注入脚本**（Tauri 侧要 `tab_title.js` + IPC 回传），一条事件监听即可 |
| 8 | `setWindowOpenHandler` / `session` / `executeJavaScript` 等能力逐视图齐备 | 新窗口拦截、下载、脚本注入均为**逐视图**挂载 |

---

## 4. 架构选型（A′ 定案，v1.1 由 A 改为 A′）

| 维度 | **方案 A′：`BrowserWindow` 壳 + N 子 `WebContentsView`**（采用） | 方案 A：`BaseWindow` + 独立壳视图（v1.0 原选型） | 方案 B：N 个 `parent` 子窗口（镜像 Tauri） |
| :--- | :--- | :--- | :--- |
| 壳承载 | 窗口自身 `webContents`（`shell.html` 现状即此形态） | 独立壳视图 | 窗口自身 |
| 窗口类 | **保持 `BrowserWindow`** | 换 `BaseWindow` | 保持 |
| 拖拽标签栏 | 沿用现状已跑通的路径（窗口自身页面 `app-region: drag`） | 无社区先例（示例甚至没设 drag） | 同 A′ |
| 窗口按钮 IPC | 现有语义可用 + `sender.id` 校验（§3-2） | 必须自建「sender → 宿主」映射 | 同 A′ |
| 既有设施（几何/托盘/快捷键/标题拦截） | **零改动** | 全部需泛化为 `BaseWindow` | 零改动 |
| 渲染进程数 | N（壳复用窗口自身进程） | N+1 | N+1 |
| 几何 / z-order / 关页签 | DIP 一次到位；无遮挡问题；`close()` + `removeChildView` | 同左 | 自己算 move/resize/DPI + 闭环校准；owner + 自愈清理；`destroy()` 防重入 |
| 依赖的前提 | 子视图绘制在窗口自身内容之上（#41044，已关闭，**已真机验证**） | 壳视图内 `drag` 生效（无社区先例） | 复刻全部 Tauri 痛点 |
| 社区先例 | 两个落地实现（electron-browser-shell / aka-browser） | 仅官方/教学示例，均无自绘可拖 chrome | 少 |

**采用 A′ 的三条硬理由**：

1. **与 Tauri 侧同构**：Tauri `tabs.rs` 本就是「宿主窗口自身 webview 画标签栏 + 内容另开窗口」，
   `shell.html` 按「整页 + 顶部 38px bar」写，A′ 下 `shell.html` **一行不改**；A 要求同一页面在
   「38px 视口」里渲染，反而制造新分叉。
2. **风险落在已跑通的路径上**：拖拽标签栏、窗口按钮 IPC、几何/托盘/快捷键全部沿用单窗口模式已验证
   路径，v1.0 的 go/no-go（「视图内 drag 能否拖动窗口」）不再是卡点。
3. **成本更低**：少一个渲染进程；窗口类不变 ⇒ `window-state.ts` / `tray.ts` / `shortcuts.ts` /
   `index.ts` 的窗口级逻辑零改动；`shell-preload.ts` 白名单垫片也不是必需了。

**保留 A 作为回退路径**：若 Windows 上子视图被画在窗口内容之下（#41044 回归），回退到 A；两者 TS 层
差异**仅**「窗口类 + 壳承载方式」，建窗动作收敛到**单个 `createHostWindow()`** 便于回退（§7-2）。

否决 **方案 B**：把 `tabs.rs` 里最难的三件事（z-order、几何校准、关闭重入）原样搬到 TS 重写，而
换来的「窗口类不用换」A′ 同样成立；且 Electron 官方明确 Windows 上**子窗口不跟随父窗口移动**，
同步逻辑一个都躲不掉。否决 **方案 C**（`<webview>` / iframe）：webview 被官方劝退且要开 `webviewTag`
（给远程页面开新攻击面，与 `preload.ts` 安全基线冲突）；iframe 被站点普遍的 `frame-ancestors` CSP 拒绝。

---

## 5. 目标结构

```
BrowserWindow  (frame:false, 同现有无边框外观)
├─ win.webContents  ← 壳页面：加载 shell://localhost/（= webview-app/src/shell.html，零改动）
│    preload: renderer/preload.ts（现有）+ 壳命令白名单
│    职责：标签栏渲染 / 切换 / 关闭 / 前进后退 / 自绘窗口按钮
│    ⚠️ 硬约束 1：整页必须 overflow:hidden（shell.html 已是）——否则壳页面滚动条会从 0–38 露出来
│    ⚠️ 硬约束 2：尺寸用 getContentBounds()（不是 getBounds()，见 §3-3）
└─ contentView[i]     bounds = { x:0, y:38, width:W, height:H-38 }（从 getContentBounds 推）
     ├─ 不注入 titlebar.js，也不挂 preload（见下注记）
     ├─ 每个视图独立：page-title-updated / setWindowOpenHandler / did-fail-load / context-menu
     └─ 切换：setVisible(true/false)；抬层：remove+add
```

> **实现注记（v1.5）——「只注入 loading.js」实际退化为「什么都不注入」**：内容视图连 preload 都没挂，
> 首帧白闪改由 `WebContentsView.setBackgroundColor('#f7f8fa')` 顶住（`tabs.ts`）。理由：`loading.js`
> 的 overlay 模式依赖 preload 把它经 `webFrame.executeJavaScript` 注入**主世界**，而内容视图为安全
> 刻意不挂 preload（远程页面连 `ipcRenderer` 都碰不到）。为「加载层」单独引入第三个 preload 的成本大于
> 收益（纯白底 → 转圈动画）。**这是有意的简化**；失败态靠 `did-fail-load` → 页签标题「加载失败」兜底。
> 若后续要补「切页签无白闪 + 失败重试」的完整过渡，再评估引入轻量页签 preload
> （命名与现有 `src/renderer/tabs-probe-preload.ts` 同族；**该文件目前并不存在**，仅为本条留的待办口径）。

**坐标契约**：`38` 同时是 `shell.html` 的 `--bar-h` 与内容视图的 `y` 起点，两者必须来自**同一个常量**
（`TAB_BAR_HEIGHT`）。这是 Tauri 侧 `tabs.rs` 已有的约定，沿用。

**为什么内容视图不注入 `titlebar.js`**：这不只是「避免双标题栏」。实测链路是——
`titlebar.js` 会设置 `window.__web2appChromeH = 38`，`loading.js` 读它决定加载层顶部让出多少；
内容视图在 `y=38` 起渲染，**不应该再让出 38px**。于是「不注入 titlebar.js」⇒ `__web2appChromeH`
自动为 `undefined` ⇒ 加载层按 `h=0` 满铺，**`loading.js` 一行都不用改**。

**同样白拿的**：单窗口模式下那套 `applyChromeFit` / `ensureScrollRoot` / `shimWindowScroll`
（顶部空间契约、滚动根探测、滚动条侵入）在内容视图里**整体不需要**——视图自身从 `y=38` 开始，
页面滚动条天然画不到标签栏上。项目里最密集的一类历史 bug 在此模式下**结构性消失**。

---

## 6. 双模式差异矩阵（必须显式记录，避免被当成 bug）

| 维度 | 单窗口模式（现状，默认） | 多页签模式（A′） |
| :--- | :--- | :--- |
| 窗口类 | `BrowserWindow` | `BrowserWindow`（**不变**） |
| 壳 / 顶部 38px | `titlebar.js` 注入**远程页面**自绘，页面让出 38px | 壳 = 窗口自身页面 `shell.html` 独占 `y∈[0,38)`；远程页面在子视图，从 `y=38` 起 |
| `window.__web2appChromeH` | titlebar.js 置 38 | 内容视图不注入 ⇒ `undefined` ⇒ 加载层满铺 |
| 滚动根 / 滚动条侵入 | 需 `ensureScrollRoot` 等一整套机制 | **不存在**（滚动条在视图内；壳页面 `overflow:hidden`） |
| 窗口标题 | `page-title-updated` 被 `preventDefault()`，固定 `cfg.title` | 壳行为不变；内容视图标题事件只用于刷新标签栏文本 |
| 新窗口请求 | `deny` + 当前窗口原地导航 | 壳页面仍 `deny`；内容视图 → **`allow` 建一个只当「句柄」的隐藏窗口**（不导航 / 不下载 / 不显示，见 §8.1 P15）再新建页签承接导航与下载 |
| 窗口按钮 IPC | `BrowserWindow.fromWebContents(sender)` | 内容视图也会命中（§3-2）⇒ 必须加 `sender.id` 校验 |
| 页签标题 | — | 直接监听事件，**无需注入脚本** |
| 进程模型 | 1 渲染进程 | N 渲染进程（内存随页签数线性增长） |
| 几何持久化 | `window-state.ts` | **同一套代码**（对象类型未变） |

---
