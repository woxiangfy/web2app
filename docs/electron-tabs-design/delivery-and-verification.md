# Electron 多页签（M5）设计方案 · 落地清单、探针验证、风险与阶段记录

> 分册 · 上级索引 [Electron 多页签（M5）设计方案](../electron-tabs-design.md)（**章节号沿用原编号，未重排**）

---

## 7. 落地清单（已全部实施）

> 全部为**新增或最小改动**，不触碰 `webview-app/` 的 Rust 代码（单一真源侧零改动）。

**P0（不做则功能不可用）**

| # | 位置 | 改动 | 依据 |
| :-- | :--- | :--- | :--- |
| 1 | `src/main/tabs.ts`（新） | `TabManager`：`spawnTab` / `activateTab` / `closeTab` / `destroyAllTabs` / `relayoutTabs` / `pushTabsToShell` | 对齐 `tabs.rs` 职责划分，但去掉几何校准与幽灵清理 |
| 2 | `src/main/index.ts` | `tabs_enabled` 真正生效：启动序列**最外层**分叉；建窗动作收敛到单个 `createHostWindow()`（A/A′ 差异只在这一处，便于回退） | `config.ts` 现仅读取该字段打日志 |
| 3 | `src/main/index.ts` | **特权命令必须校验 sender**：窗口按钮 / 页签命令一律先判 `e.sender.id === hostWin.webContents.id`，不匹配**记日志并拒绝**（不许静默） | §3-2；与 MEMORY 教训「静默失效最贵」同类 |
| 4 | `src/main/index.ts` | **新页签禁止调用 `bootstrap()`**（开头 `stopActiveSidecar()` 会停掉服务其它页签的代理）；只做 `view.loadURL(target.url)` 复用模块级 target 缓存 | `bootstrap()` 第 327 行 |
| 5 | `src/main/index.ts` | `shell://` 协议注册（与既有 `splash:` / `settings:` 同处），指向 `shell.html`；壳页面复用现有 `preload.ts` + 壳命令白名单 | 现有 `protocol.handle('settings', …)` 同型 |
| 6 | `src/main/tabs.ts` | 内容视图 bounds 一律用 **`getContentBounds()`** 推算；窗口 `resize` → 重算全部视图 | §3-3（1px 差） |
| 7 | 各内容视图 | `setBackgroundColor(SPLASH_BG)` 顶住首帧（视图默认白底）；首帧信号用 `did-finish-load` / `dom-ready`（`ready-to-show` 在视图上不触发，§3-5） | §2 官方文档 |
| 8 | `electron-builder.yml` | `extraResources` **加回 `shell.html`**（⚠️ 时点记录：2026-09-26 v1.35 起注入资源改走 `out/inject/` 进 **app.asar**，不再走 extraResources；现状见 `electron-builder.yml` / `stage-assets.cjs`） | 上一轮 P1 清理时已注明「实现 tabs 时加回该行」 |

**P1（对齐既有语义 / 防回归）**

| # | 位置 | 改动 |
| :-- | :--- | :--- |
| 9 | 各内容视图 | `page-title-updated` / `setWindowOpenHandler` / `did-fail-load` 逐视图挂载；`will-download` 挂在共享 `defaultSession`（主窗口与内容视图都没设 `partition` ⇒ 挂一次全局生效；若未来设独立 partition 必须改回逐视图）；`setWindowOpenHandler` 页签模式返回 `deny` + `spawnTab(url)`；`did-fail-load` 记日志 + 页签标题置「加载失败」；`did-navigate` 标记「已提交文档」——下载落盘/取消后据此自动关掉「只为下载而开」的空页签并回到打开者（2026-11-15，P14） |
| 10 | `tabs.ts` | 页签上限 32 熔断 + 超限拒绝（对齐 `MAX_TABS`，含一条可排查日志） |
| 11 | `tabs.ts` | 关闭最后一个页签 → 关闭宿主窗口（复用既有托盘/退出语义）；激活态落到相邻页签（优先右侧）。⚠️ 2026-10-13 起**首页（位次 0）不可关** ⇒ 该分支在正常路径下不可达，仅作异常态兜底（见 §8.1 P1h/P7h） |
| 12 | `tabs.ts` | `destroyAllTabs()`：宿主确定退出时显式 `close()` 所有视图 webContents（官方明示视图不随窗口销毁自动回收）+ 清 Map 引用；探针加「引用归零」断言 |
| 13 | 壳页面 | 前进/后退用 `webContents.navigationHistory.goBack()`（`webContents.goBack()` 在 Electron 44 已标记 Deprecated）；历史导航作用于**当前激活的内容视图** |
| 14 | 托盘 / 快捷键 / 设置窗 / 几何 | 作用对象仍是 `BrowserWindow` ⇒ **零改动**；页签模式下逐项回归（probe 断言 + 人工确认） |
| 15 | `probe.ts` | 新增 tabs 断言组（§8）+ `--tabs` 以页签模式起窗 |

**P2（可选增强，需跨壳联动，均未做）**

| # | 改动 | 说明 |
| :-- | :--- | :--- |
| 16 | `shell.html` 补最大化/还原按钮 | **✅ 2026-12-15 已完成**：`shell.html` 在最小化与关闭之间新增 `#max`（两枚图标按状态切换 + 提示「最大化/还原」）；Tauri 新命令 `toggle_maximize_host` / `is_host_maximized` 并随宿主 `Resized` 推送状态；Electron 同命令名走 `shell-preload` 白名单 + `tabs:*` IPC，`maximize/unmaximize` 事件推状态。双击标签栏空白最大化**未另做**（Electron 的 `-webkit-app-region: drag` 原生已有；Tauri 未改，避免与原生/双击路径双触发） |
| 17 | 空闲页签启用 `backgroundThrottling` | 省电；**默认不改**（Tauri 隐藏窗口同样被系统节流，保持两壳行为一致）；探针模式必须保持 `false` |
| 18 | 页签级「重新加载 / 复制链接」右键菜单 | Tauri 版没有，属新增能力，需先定需求 |
| 19 | 页签内容圆角（`setBorderRadius`） | 默认不用，避免圆角遮罩在高 DPI / 无 GPU 下引入合成问题（§3-8 旁注） |

---

## 8. 探针与验证清单

### 8.1 判据必须**成对**（位置 + 存在性，沿用项目既有铁律）

对「侵入类」缺陷，只断言「不许侵入」会被「干脆删掉」满足；只断言「存在」会被「存在但压在上面」满足。

| # | 成对判据 | 说明 |
| :-- | :--- | :--- |
| P1 | `contentView[i].getBounds() === {x:0,y:38,w:W,h:H-38}`（W/H 取自 `getContentBounds()`） | 位置 + 尺寸 |
| P2 | `win.contentView.children.length === tabCount` | 存在性（不许靠「删掉视图」满足 P1） |
| P1h | **首页页签标记**：`listForIpc()[0] === [label,title,active,true]` ∧ 壳 DOM 里该 `.tab` 有 `.home-ico` **且没有 `.close`**；非首页页签反向成立 | 2026-10-13 新增（首页固定第一位 + 不可关）。后半句不可省：只断言「首页有图标」会被「所有页签都加图标」满足 |
| P3 | **命中测试**：壳页面内 `elementFromPoint(5,5)` 命中标签栏元素；内容视图内命中的是页面自身元素 | 被遮住只能用命中测试或像素证明，`getBoundingClientRect()` 不够（项目同一坑踩过两次） |
| P4 | 切换后 `active.getVisible() === true` ∧ 其余**全部** `=== false` | 缺后半句会被「全都可见、靠 z-order 盖住」蒙混 |
| P5 | 内容视图内 `scrollTo(0,200)` 后 `scrollY ≈ 200`，且页面上边界仍在视图内（不越过标签栏） | 顶部空间契约在页签模式下的等价断言 |
| P6 | 页面 `<title>X</title>` → 标签栏文本 `=== X` | 事件链路 |
| P7 | 关闭一个页签：children 减 1 **且**激活态落到相邻页签（不悬空、不全隐） | 位置 + 存在性 |
| P7h | **首页不可关**：`closeTab(首页)` 返回 `false`，且集合数 / 首位 / 激活 / children **四项全不变**；再关掉全部非首页页签 → 激活落回首页且**不误触发「关最后一个 ⇒ 关宿主」** | 2026-10-13 新增。反面对照：去掉 `closeTab` 里的首页拦截后，探针行至 P7 时集合归零 → 宿主被关掉、进程退出（连汇总都打不出来），即「首页不可关」是整条链路的承重墙 |
| P8 | 熔断：连开至上限后第 N+1 次返回失败，且 children **不再增长** | 防空转建窗 |
| P9 | 一次 `window.open()` 只新增 **1** 个页签 | 对齐 Tauri 侧「一次点击只开 1 个」回归判据 |
| P10 | `target="_blank"` 的目标 path 被保留（未被降级成入口地址） | 对齐 Tauri `resolve_popup_url` 回归判据 |
| P11 | **特权命令 sender 校验**：从内容视图发 `close_host` 类消息必须被拒绝，且日志有拒绝记录 | §3-2 安全硬化；只断言「壳能关窗」会被「谁都能关窗」满足 |
| P12 | 重复 `addChildView(view)` 后 children **不增**且该视图在数组末尾；`setVisible(false)` 后重复 add 仍为 `false` | §3-4 实测语义，防后续 Electron 升级改变行为后无人察觉 |
| P13 | 单窗口模式跑全量断言：**条数不变、退出码 0**（设计基线 138 条 @ 2026-09-27；v1.76 起 150 条，**判据是「不减少」而不是某个固定数字**） | 零回归闸门 |
| P14 | **下载页签自动关闭**：① `window.open('/dl.txt')`（附件）→ 新页签在下完/落盘后**自动关闭**，激活回到打开者，且附件完整落盘；② 已加载过页面的页签 `loadURL` 同一附件 → **不关** | 2026-11-15 新增（浏览器 `target="_blank"` 下载语义）。判据只有「是否提交过文档」（`did-navigate`）；②不可省，否则「凡是下载就关页签」也会让①通过 |
| P15 | **`window.open()` 返回非 null、隐藏窗口活到下载结算、且它自己绝不导航**：页面 `window.open('/dl.txt')` 后自己记录「是否走了兜底」与「300ms 时 `w.closed`」，断言返回值 `!== 'null'`、兜底未执行、**下载进行中 `w.closed === false`**、**除主窗外的窗口停在 `about:blank` 且不可见**、页签数回落、附件完整落盘 | 2026-11-15 新增（含当晚加固）。站点的拦截判据是 `if (!w \|\| w.closed)`：`deny` ⇒ `w` 为 null；建了立刻销毁 ⇒ `w.closed` 为 true —— 两条都会走 `location.href` 兜底 ⇒ 一次点击两条下载、两个保存框。**只按 URL 判重不可靠**（兜底地址常带新签名），故隐藏窗口必须活到这次下载结算；同时它**只当句柄**（`stop()` + `about:blank` + `will-navigate` 全拦 + `hide()`），否则它自己也会下一次、并在 Windows 上冒出以下载地址为标题的窗口弹自己的「另存为」 |

### 8.2 工具与命令

```bash
# 无 GPU 沙箱必须带这两个参数（历史教训：只靠 disableHardwareAcceleration 不够）
pnpm run probe --no-sandbox --in-process-gpu                 # 单窗口断言（2026-12-16 实测 181 条）
pnpm run probe --tabs --no-sandbox --in-process-gpu          # 页签断言组（2026-12-18 实测 94 条，含 P16 F5/缩放、P17 Ctrl+Tab/拖出+幽灵手势）
pnpm run tabs-v4 / tabs-v4-negative                          # V4 绘制顺序 正/负向对照（退出码即结论）

# 打包产物自证（必须 Start-Process -Wait 取 ExitCode；直接 & 调用 GUI exe 是假绿）
Start-Process -FilePath "...\Web2App.exe" -ArgumentList '--probe','--tabs' -Wait -PassThru |
  Select-Object ExitCode
```

### 8.3 目视项（程序断言不了，真机人工确认；2026-09-18 全部关闭）

| # | 项目 | 为什么不能自动断言 | 真机结果 |
| :-- | :--- | :--- | :--- |
| V1 | 拖动标签栏空白处能移动窗口 | 拖拽由 OS 命中测试接管（`WM_NCHITTEST`），无公开 API 可读 | ✅ 正常（A′ 下走单窗口已跑通的同一条路径，风险已大幅下降） |
| V2 | 最大化 / 还原 / 跨 DPI 拖动后标签栏与内容不错位 | 需 100% / 150% / 200% 三种缩放各看一眼（开发机 DPI=200% 只覆盖一档） | ✅ 正常 |
| V3 | 切页签无白闪 | 依赖首帧时序，属观感 | ✅ 正常 |
| V4 | **子视图绘制在窗口自身内容之上**（内容不被壳页面盖住） | 涉及合成顺序（electron#41044，已关闭） | ✅ 2026-09-17 程序化 + 09-18 真机目视，结论一致 |

> **真机验收结论（2026-09-18）**：多页签功能目视 **8/8 正常**、跨 DPI 目视**正常**、
> 单窗口模式回归 **7/8 正常**（仅「代理 / 域名解析」一项**留待后续单独测试**——它属 sidecar 链路，
> 与页签改造无交集）。**M5 的验收项至此全部关闭**。仍留待真机的 V4 子项：`resize` 时子视图与标签栏之间
> 「无 1px 缝」（属 V2 的跨 DPI 目视，本机只覆盖 200% 一档）。

### 8.4 V4 的程序化验证（2026-09-17，`scripts/diag/tabs-v4.cjs`）

壳页面（窗口自身 `webContents`）填「标签栏红 + 内容区蓝」，子 `WebContentsView` 填「纯绿」、
`bounds={x:0,y:38,...}`；`desktopCapturer` 系统级抓屏后逐像素断言 `y=20` 是红、`y=60` 是绿且绝非蓝。
负向对照（`--negative`，把内容视图盖到 `y=0`）应观察到 `y=20` 变绿，证明断言真的在测合成顺序而非恒绿。

**两个关键取证发现（写进 MEMORY）**：

1. ⚠️⚠️ **`webContents.capturePage()` 看不到同窗口下的子 `WebContentsView`**（只从单个 guest webContents
   的合成器 surface 拷贝）。实测 capturePage 拿到 `y=60` 是**蓝**（壳页面），误判成 #41044 回归；
   换 desktopCapturer 后 `y=60` 是**绿**（子视图），真相才出来。**取证方法错 ⇒ 结论错**。
2. `desktopCapturer` 在无 GPU 沙箱**可用**，但 `thumbnailSize` 必须显式给非零值（`{width:0,height:0}`
   会返回空 thumbnail，PNG 解码报 `unexpected end of file`）。

---

## 9. 风险与对策

| # | 风险 | 对策 |
| :-- | :--- | :--- |
| R1 | 子视图被画在窗口自身内容之下（#41044 回归，Windows） | **A′ 唯一硬前提**。上游 issue 已关闭且参考实现在 Windows CI 跑同一形态；已真机验证未回归（§8.3 V4）。若回归回退到方案 A（差异收敛在 `createHostWindow()` 一处） |
| R2 | 内容视图无 `ready-to-show`（实测确认） | `did-finish-load` / `dom-ready` + `setBackgroundColor(SPLASH_BG)` 顶住白帧；窗口级 `ready-to-show` 仍可用（壳是窗口自身页面） |
| R3 | 视图不自动销毁 ⇒ 内存泄漏（官方明示） | `closeTab` 时 `webContents.close()` + 清 Map 引用；`destroyAllTabs()` 兜底；探针加「关掉后引用为 0」断言 |
| R4 | 每页签独立渲染进程，内存线性增长 | 32 上限熔断；P2-17 可选开节流 |
| R5 | 双模式代码路径分叉，回归成本上升 | `tabs_enabled` **只在最外层分叉一次**，禁止在既有函数里散落 `if`；单窗口路径保持逐字节不变（A1 闸门守住） |
| R6 | 能力差异被当成 bug（如 Electron 有最大化、Tauri 没有） | §6 差异矩阵写进 `electron-app/AGENTS.md`；§11-D2 显式决策 |
| R7 | 沙箱内 GPU 抖动导致假失败 | 断言容错加载、但**不允许容错断言**（前置探针已加重试） |
| R8 | chrome 与内容一旦重叠，拖拽区判定变并集且上游不修（#43320） | **架构级规避**：平铺布局，chrome 与内容**永不重叠**；壳页面只给 `.bar` / `.tabs` 设 drag，不给 `body` 设 |

---

## 10. 分阶段计划（T0–T4 全部完成）

| 阶段 | 内容 | 出口判据 | 状态 |
| :--- | :--- | :--- | :--- |
| T0 前置校验 | V4 + V1/V2 | V4 程序化验证 `V4_PASS`（A′ 定案，无需回退方案 A）；V1/V2/V3 真机目视通过 | ✅ 2026-09-17/18 |
| T1 骨架 | `createWindow()` 分叉 + 1 个内容视图 + 壳命令 sender 校验（§7-3）；窗口按钮可用 | 按钮四动作生效，且非法 sender 被拒绝并留日志（不许静默） | ✅ 2026-09-17 |
| T2 页签管理 | 新建 / 切换 / 关闭 / 相邻激活 / 熔断 / 标题回传 | §8 的 P2–P8、P12 全绿 | ✅ 2026-09-17 |
| T3 链路对齐 | bootstrap 复用（禁止新页签重启代理）、新窗口策略、下载/右键逐视图挂载、托盘/快捷键/设置窗/几何回归 | P9–P11 全绿；单窗口模式 A1 仍全绿 | ✅ 2026-09-17 |
| T4 探针与出包 | 新增断言组 + `--tabs`；`extraResources` 加回 `shell.html`（⚠️ 2026-09-26 v1.35 起改为 `out/inject/` 进 asar）；打包产物自证 | A1–A4 全绿；`dist` 出 zip/portable | ✅ 2026-09-17 |

合计约 2 天，与 `electron-plan.md` §5 对 M5 的估量一致。
**go/no-go 卡点**是 T0 的 V4（子视图绘制顺序）——它决定 A′ 还是 A，不再是「功能能否做」的卡点。

---

## 11. 决策点（历史记录，已被实施结果取代）

| # | 决策 | 最终选择 |
| :-- | :--- | :--- |
| D1 | 本轮是否启动 M5 | ② 按 §10 实施（已全部完成，T0–T4 ✅、V1–V4 关闭） |
| D2 | 宿主窗口的缩放/最大化能力 | ① 保守：等价 Tauri 现状（宿主不可缩放、无最大化按钮，保持 `shell.html` 不动）。**注意**：①会让多页签模式**丢掉**单窗口模式已有的最大化能力，属能力回退。**（2026-12-15 追加：已实现 P2-16 最大化按钮 —— 双壳共用 `shell.html` + 同名 IPC，宿主仍 `resizable(false)` 只能程序化最大化/还原）** |
| D3 | 关闭最后一个页签 | ① 关闭宿主窗口（对齐 Tauri `close_tab_inner`） |
| D4 | 隐藏页签是否保活（节流） | ① 默认节流（对齐 Tauri：隐藏窗口同样被系统节流）。若业务页有长连接/SSE 需后台运行应改②——属业务假设，需产品侧确认 |

## 12. 参考来源

（外部链接清单已删除——结论已固化进正文与代码注释。关键上游 issue：electron#41044（已关闭）、
#42061、#43320；其中 #41044 / #43320 的结论分别见 V4 与 R8。）

## 13. 变更记录

（v1.0–v1.7 逐日过程已精简删除。要点：v1.1 社区核查后选型 A→A′（推翻 BaseWindow 结论，诚实记录
「推理过度」教训）；v1.2 T0 完成、V4 程序化验证通过；v1.3–v1.5 T1–T4 完成、探针单窗口 112/112 +
页签 23/23；v1.6 修复「探针起窗模式受 `tabs_enabled` 影响」缺陷 + 正式出包（config `tabs_enabled=true`）；
v1.7 2026-09-18 真机验收 V1–V4 全部关闭、多页签 8/8 正常。）

- **2026-10-13（a）：首页页签** —— 默认入口（app_url）那一签固定第一位、不可关、名字前带房子图标。
  判定真源 = 「列表位次 0」（Rust `tabs.rs::is_home_index` ∥ `tab-order.ts::isPinnedHome`），渲染在共享
  `shell.html`。`get_tabs` 契约三元组 → **四元组** `[label,title,active,home]`（双壳同步，漏一位即静默降级）。
  探针 +8 条（含 P1h 成对判据 / P7h 关闭被拒）。
- **2026-10-13（b）：页签外观对齐 Chrome** —— 顶部 8px 圆角、页签坐落条底、相邻非激活页签之间改为
  **短竖线**（`.tab + .tab::before`，紧邻激活/悬停侧不画）、激活页签白底 + 上浮阴影、关闭按钮改**圆点**。
  **只改形状、不改配色**（与单窗口标题栏共享的 7 个色值仍由 `top_bar_style_contract` 钉住）。
  详见 `docs/changes/2026-10-13.md` 的「追加」一节。
