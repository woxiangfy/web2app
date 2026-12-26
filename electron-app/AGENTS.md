# web2app Electron 绿色版壳（electron-app）

> web2app 的 **Windows 绿色版**壳（Electron），与 `../webview-app`（Rust + Tauri 2）行为兼容。
> Tauri 版继续维护（同时负责 Android），两者共用同一份 `config.json` 契约与同一套注入脚本。
>
> 完整方案见 `../docs/electron-plan.md`（那是**决策与架构记录**，里程碑状态与命令**以本文件为准**）；
> 可行性论证见 `../docs/electron-analysis.md`；体积与分发形态见 `../docs/electron-size-reduction.md`；
> 全仓库规则与目录地图见根 `AGENTS.md`。

## 现状（先看这张表再动手）

| 里程碑 | 状态 | 一句话 |
|---|---|---|
| M0 / M1 脚手架 + 窗口 + 注入 + 探针 | ✅ | 无边框窗 + 注入脚本 + 探针骨架（39 → 150 条） |
| M2 sidecar（本地代理 + 加密解析） | ✅ | 复用 Rust `proxy.rs` / `resolve.rs`，零重写 → [probe-sidecar.md](docs/probe-sidecar.md) |
| M3 托盘 / 快捷键 / 设置窗 / 窗口几何 / 悬浮球 | ✅ | 与 Tauri 版文件级互通 → [settings-runtime.md](docs/settings-runtime.md) |
| M4 页面行为（下载接管 / 右键菜单 / F12 / F5 刷新 / Ctrl+滚轮缩放） | ✅ | `src/main/page-behavior.ts`；F12 由 `devtoolsEnabled()` = `!isPackaged \|\| debug` 控制；F5 / 缩放对齐 Tauri 侧行为（单窗口 / 页签内容 / 标签栏焦点三处挂载） |
| M5 多页签 | ✅ | `tabs_enabled=true`；选型见 `../docs/electron-tabs-design.md`、真机验收见 `../docs/electron-tabs-test-steps.md`（V1–V4 已关闭）；Ctrl+Tab 切页签（`attachCycleTabShortcut`，内容视图 + 壳两条焦点路径）与拖出页签成独立窗口（`detachTab` → `createDetachedWindow`，拖拽幽灵跟随 + 松手立即 show，首页不可拖）见 `../docs/changes/2026-12-18.md` |
| M6 出包（dir / zip / portable / NSIS） | ✅ | → [build-package.md](docs/build-package.md) |
| M7 CI 流水线 | ✅ | `.github/workflows/electron-ci.yml`：**手动触发、一次跑完**（lint / unit / 探针 / 冒烟 / 出包），**无 `package` 开关** |

## 命令

```bash
# ⚠️ 首次安装前先设两个镜像环境变量，否则会卡在下载（见 build-package.md）
pnpm install         # 装依赖；装完必须确认 node_modules/electron/dist/electron.exe 存在

pnpm start           # 编译 + 启动（开发态）
pnpm run typecheck   # 只做类型检查（不能代替 build）
pnpm run build       # 只编译到 out/
pnpm run unit        # 纯函数单测（node:test，毫秒级）

pnpm run sidecar     # 编出 ../webview-app/target/release/w2a-proxy.exe（脚本静态链接 CRT + 导入表复核，勿裸 cargo build）
pnpm run stage       # 打包前置：铺 build/icon.ico 与 out/config.json
pnpm run prune       # 打包前置：剔除 out/ 下的探针产物（probe*、tabs-probe-preload）
pnpm run smoke       # 冒烟自检（内部强制 debug=true），退出码即结论
pnpm run probe       # 兼容契约探针：退出码即结论（断言条数是时点值，以输出为准）
pnpm run shot        # 布局取证：四条判据 + PNG

pnpm run pack        # 只出解压目录 release/win-unpacked/
pnpm run dist        # 出 zip + portable exe（→ release/）
pnpm run dist:installer  # 出 NSIS 安装版（→ ../tests/pack）
pnpm run dist:all        # 绿色版 + 安装版一次出齐
```

一次性排查工具（怀疑「断言过、人眼不对」时才用）：`pnpm run lab` 滚动条多模式对照 · `diag` 标题栏遮挡诊断 ·
`png` 逐像素取证 · `tabs-v4` / `tabs-v4-negative` 子视图绘制顺序。用法见 [docs/titlebar-scrollbar.md](docs/titlebar-scrollbar.md)。

## 硬约束速览（不知道就会踩坑）

1. **必须经 `scripts/launch.cjs` 启动**（`start` / `smoke` / `probe`），**不要直接 `npx electron .`** —— 宿主注入的
   `ELECTRON_RUN_AS_NODE` 会让 Electron 以纯 Node 身份启动，报错位置却在本项目代码里（见 [probe-sidecar.md](docs/probe-sidecar.md)）。
2. **改配置 / 注入脚本后必须重新打包**：`out/config.json` 与 `out/inject/*` 都随 `app.asar` 分发，没有「只换注入脚本」的路径。
3. **`typecheck` 不能代替 `build`**：tsc 默认「有错也照样输出」，打包会把半成品封进 asar。
4. **单一真源与本壳共用**：`titlebar.js` / `loading.js` / `findbar.js` / `splash.html` / `settings.html` / `proxy.rs` / `resolve.rs` ——
   改动后跑 `probe`（唯一能发现「另一个壳被带坏」的手段）。
5. **设置页命令名三处逐字一致**：`settings.html` 字面量 / `settings-preload.ts` 白名单 / 主进程 IPC 名。
6. **`settings.json` 三个写入方一律读-改-写**（`saveSettings` / `saveWindowState` / `persistGeometry`（主窗）/
   `persistFloatWinGeometry`（球窗）），否则互相覆盖。
7. **「exe 同级」定位一律走 `installRoot()`**，不要写 `app.getPath('exe')`（单文件模式下它指向 `%TEMP%` 解压副本）。
8. **`pnpm run` 传参不要写 `--` 分隔符**；装依赖前必须设 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 两个镜像环境变量。
9. **`data_dir=""` 是有意义的值**（系统默认目录），不能写成 `data_dir || 'data'`。
10. **特权 IPC 一律走 `src/main/ipc-guard.ts::assertTrustedSender`**：窗口 / 页签 / 设置 / 悬浮球四类命令
   **两种模式都校验** `sender.id === 宿主 webContents.id`；`web2app:bootstrap` 还要求顶层框架。
   不要按「是否多页签」决定是否校验（2026-11-07 架构审查 H-3）。
   ⚠️ 唯一例外是**从页签拖出的独立窗口**（`index.ts::isDetachedHost`）：它复用单窗口 `preload.js`（自绘
   标题栏 / 加载层），因此 `win:*` 与 `web2app:bootstrap` 也认它（`app-ipc.ts::isHostSender`）；`tabs:*`
   仍只认主窗壳页面（`assertShell`）。新增特权命令时不要把这个例外扩大成「任何 BrowserWindow 都信」。
   例外必须通过 `SenderGate.alsoAllow` / `isTrustedSender()` 挂到统一闸门上，不要写提前 `return` 绕过拒绝日志
   （2026-12-19 架构复查）。
11. **注入资源清单只在 `scripts/staged-inject.cjs` 维护**：`stage-assets.cjs`（铺 `out/inject/`）与
   `check-asar-config.cjs`（出包后护栏）共用这一份，别在任一侧再写一份数组（否则新增文件时护栏会静默漏项）。
12. **唤醒快捷键主进程也要校验**：保存前 `hotkey.ts::hotkeyProblem`（裸单键 / 系统占用 / `Shift+F1` /
   无法映射的按键），页面提示之外的第二道。跨壳字面量（内置页正则、`TAB_BAR_HEIGHT`/`MAX_TABS`、
   占用快捷键表、页签标题 trim）改一侧必须改另一侧 —— `test/cross-shell-contract.test.ts` 同时读两侧源码对照。
13. **探针 / 冒烟只能运行期动态加载**：`src/main/index.ts` 顶部只允许 `import type { ProbeServer }`，
   调用点一律 `await import('./probe.js')` / `await import('./smoke.js')`（静态 import 会把约 2300 行
   探针连同 `out/` 一起打进 `app.asar`）。打包前 `scripts/prune-probe.cjs` 剔除 `out/main/probe*` 与
   `out/renderer/tabs-probe-preload.js(.map)`，`check-asar-config.cjs` 反向断言包内不含它们 —— 新增打包
   命令时必须保留 `pnpm run prune` 这一步，这是 `test/probe-isolation.test.ts` 钉的顺序（build→stage→prune→builder）。
   ⚠️ **出包入口有三个，每个都要有 prune**：① 本目录 `package.json` 的 `pack` / `dist*`；
   ② **本地打包**（根 `scripts/packlib/driver-electron.mjs`，被 `tests/build-electron-all.bat` 调起）；
   ③ **`.github/workflows/` 里自己拼步骤的**（`electron-build-custom.yml` 按勾选组合出包，
   不调 `pnpm run dist`）。2026-11-07 首次整改只改了① ⇒ 2026-11-14 本地与 CI 两条路都被实测出
   混进探针产物。三者的顺序现由 `probe-isolation.test.ts` 分别钉住：① 查 `package.json` 脚本、
   ② 查驱动源码、③ 扫描 `.github/workflows/*.yml`（自己拼步骤的必须显式 prune 且位置在前）。
14. **主窗显隐判据只有一条**：`src/main/window-toggle.ts::planToggle(visible, minimized)`（可见且非最小化才隐藏），
   托盘左键 / 悬浮球单击都走它，不要各自写内联表达式。
15. **窗口几何的纯判定在 `src/main/window-plan.ts`**：`parseWindowState` / `planRestore` 不得再依赖
   `electron`（`screen` 只允许出现在 `window-state.ts` 适配层），否则单测 import 不进来（M-5）。
   同理：新增纯逻辑优先放零 Electron 依赖的模块，`node:test` 才能覆盖。
16. **资源路径只有 `src/main/paths.ts` 一个出口**：`injectDir` / `injectFile` / `floatIconPath` /
   `configRoot` / `preloadPath`。新增「打包态读 asar、开发态读仓库」的资源时加在这里，不得在入口
   再写 `app.isPackaged ? … : …` 三元；判据用 `app.isPackaged`，**不是**「文件是否存在」（`stage`
   会在开发目录生成 `out/inject/`）。导航失败文案 / 内部页判定同理：`nav-text.ts` 单一真源。
17. **preload 不得相对 require**：`preload.ts` / `shell-preload.ts` / `settings-preload.ts` /
   `tab-preload.ts`（页签内容页最小 preload，注入 `window.web2appExtra` + 页内查找条 `findbar.js`（经 `w2a:findbar-src`，顶层 + 子框架）+ 网页登录账号密码管理）都跑在
   `sandbox: true` 渲染进程里（Electron 45 起 `require` **只放行 `electron`**，`events` / `timers` / `url`
   三个 shim 与 `Buffer` / `setImmediate` / `clearImmediate` 全局一并移除）。需要共享的桥逻辑
   只能在**文件内**分块，跨文件的形状一致性由 `test/preload-contract.test.ts` 锁（不抽共享模块）；
   `tab-preload` 的装配（tabs.ts 真传 / index.ts 真装配 / 通道真注册）由 `test/tab-preload.test.ts` 锁，
   运行期由 `probe --tabs` 的 P2b 两条成对断言负责。
   ⚠️ 两 preload 另各有一段逐字一致的 `installRandomUuidPolyfill()`（`// ---- randomuuid-polyfill:begin/end ----`，
   `test/pdf-viewer-polyfill.test.ts` 锁一致 + 行为）：非 localhost 明文 http 下 Electron 自带 PDF 查看器
   因 `crypto.randomUUID` 不暴露整页空白，preload 在任何框架都先补齐（仅缺失时，RFC 4122 v4；
   顶层/子框架分支之前调用）。
   ⚠️ **PDF 查看器帧里不能 postMessage**：子框架注入的 `findbar.js` worker 会被 `nodeIntegrationInSubFrames`
   带进 PDF 查看器扩展帧与内嵌 PDF 帧，它在 MimeHandlerView 帧里发 `postMessage` 会让主进程以 bad IPC
   终止整个渲染进程（页签灰白、无报错、标题不更新）；`findbar.js::isFindbarExcludedFrame()` 负责识别并跳过
   （扩展协议 / `application/pdf` / `location.ancestorOrigins` 含扩展源），不得删。守卫：Rust ⑤e +
   `test/findbar-pdf-guard.test.ts`。
   ⚠️ **页签内容页不得挂 `preload.js`**：它会把自绘标题栏 / 加载层注入内容页，而页签模式的标题栏
   属于壳页面 `shell.html` —— 挂上去就是两条标题栏。内容页需要新数据时，往 `tab-preload.ts` 加。
18. **网页登录账号密码保存是 Electron 自研**（Tauri 走 WebView2 原生 `IsPasswordAutosaveEnabled`）：
   Electron 只含 Chromium content 层，**没有** Chrome 的密码管理器 / 自动填充 UI，也没有任何开关能打开。
   实现约定：`preload.ts` 与 `tab-preload.ts` 各有一段**逐字一致**的 `installPasswordManager()`（沙箱不能
   共享模块，由 `test/password-contract.test.ts` 直接比对两段源码；运行期 `probe` 第 18 节 / `P13` 各自
   覆盖单窗口与页签）；只认 `isTrusted` + `navigator.userActivation.isActive` 的 submit，**不得**
   `preventDefault`（DOM 气泡活不过导航，阻止提交会改站点行为）；不向页面主世界暴露任何桥；
   存储只放 `credentials.json` 的 `safeStorage` 密文，加密不可用时拒绝保存，且**只用异步 API**
   （`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`；同步版在 Electron 45
   已废弃）；`clearWebData` 必须一并清理，**且必须先清待落盘暂存再删文件**（`registerAppIpc` 的返回值就是
   清暂存钩子）—— 否则 60s TTL 内的暂存会在下次页面事件把刚删掉的 `credentials.json` 写回来；**提交只调 `w2a:pwd-stage` 放进主进程内存（60s TTL、
   绝不写盘），确认登录成功才 `w2a:pwd-commit` 落盘 —— 信号 = 新文档 `complete` 后无可见密码框 /
   本页登录表单消失；仍有可见密码框（失败重载 / 多步登录）必须丢弃且不覆盖旧密码**；提交后气泡是
   「登录成功后自动保存账号密码」；自动填充成功后右上角提示「密码已自动填充」（纯提示、无按钮），
   保存成功气泡的按钮是**「删除」**（语义 = 直接删掉该站点凭据，不用「撤销」）；**自动填充的触发时机 = 首屏 / DOM 变动（MutationObserver，防抖）/ URL 变化（在主世界打
   极小的 history 钩子，覆盖 pushState / replaceState —— 它们与 Navigation API 的 `navigate` 都不
   派发事件；另有 popstate / hashchange / pageshow）/ focusin** —— 全程事件驱动，**禁止常驻轮询
   定时器**（500ms 轮询曾短暂上线，因无谓唤醒被撤掉）；观察器**必须观察 `document` 而不是
   `document.documentElement`**（preload 阶段后者可能为 null，`observe(null)` 抛错会让整个观察器
   失效，只剩 focusin —— 2026-11-18 真机复现），且必须覆盖 `class` / `style` / `hidden` 属性
   （显隐切换不产生 childList）；允许每文档 4 个一次性补试定时器（≤3s），**禁止增加常驻轮询**；
   **用户名被站点预填同一账号 ⇒ 只补密码；预填另一个账号 ⇒ 绝不灌密码**（防止登错账号）；
   **填过的密码框被整块替换（`!isConnected`）⇒ 允许对新表单再填一次，同元素被清空则不重填**；页面上出现空密码框就填，
   **不得要求用户先点输入框**（URL 变化还要重置 `fillTried` 与查询缓存，否则 SPA 退出登录后不重填）；
   **观察器回调不得无条件提前 `return`**：SPA 登录成功后表单常是被隐藏 / 移除而密码框节点仍在 DOM 里
   （`filledPass` 非空），或本页压根没存过凭据（`filledPass` 为 null）—— 这两种情况提前 return 会让
   `kick` 不再调度 ⇒ 确认落盘永不触发，**只有跨文档跳转那条路能存进密码**；只允许在 `stagedHere`
   为假（不在等待落盘）时早退；**新文档 1.2s 确认探针必须在触发时重新判 `stagedHere`**，否则
   用户在本页刚提交、表单还没消失时会被探针按 `still-login` 丢掉暂存（同日两个真 bug，探针 18i/18j）；
   **不得在 Tauri 侧也注入这段**（WebView2 已原生弹一次，会双弹窗）。
   **密码保存开关 `password_save_enabled`**（2026-12-25，默认 `true`；旧 `settings.json` 缺字段时 `parseSettings` 按 `true` 解析，
   `mergeIncomingSettings` 缺省沿用当前值 —— 兜底设置页 `FALLBACK_HTML` 只提交部分开关时不得清掉它）：关闭后
   `w2a:pwd-stage` / `w2a:pwd-commit` 返回 `{ ok: false, reason: 'disabled' }`（不暂存、不落盘，两 preload 对 `disabled`
   不打「输入不合法」告警），**`w2a:pwd-lookup` 不拦截**（已保存密码仍自动填充，与 Tauri 侧 WebView2
   `IsPasswordAutosaveEnabled=false` 语义一致）；`AppIpcDeps.getSettings` 是运行期读取入口（`index.ts` 接
   `() => runtimeSettings`，页签探针上下文同样注入）。清除已保存密码仍走设置页「清除全部」或气泡「删除」。
19. **包内 sidecar 的存在性由配置决定，不是「永远随包」**：`electron-builder.yml` 的 `afterPack`
    （`scripts/after-pack.cjs`）读 `out/config.json` 调 `src/main/sidecar-ship.ts`，内部复用运行期
    `navigate.ts::needsSidecar` —— `proxy_enabled=false` 且 `app_url` 是**字符串**时删掉
    `resources/sidecar/w2a-proxy.exe`（该进程在这种配置下一次都不会被 spawn；留着只是多一个永不执行、
    被杀软/防火墙首次扫到就可能提示「这个程序要联网」的 console 子系统 exe）；**`app_url` 是域名数组时
    无论 `proxy_enabled` 如何都必须保留**（DNS TXT + Ed25519 验签 + AES-GCM 解密只有 Rust 侧实现）。
    判据**只能有一份**：钩子与 asar 护栏都 `require('out/main/sidecar-ship.js')`，不得在三个出包入口
    各写一份规则（2026-11-14 `prune` 三漏二的教训）；`check-asar-config.cjs` 做**双向**断言
    （该有却没有 / 不该有却还在都红灯）。

## 刻意不动（已定，勿再提拆分）

- **探针大结构维持现状**：`probe-single.ts` 不按段拆目录、`probe-tabs.ts` 的 514 行编排不按 P 段函数化 —— 探针改动的唯一验收手段是「断言行与改动前逐字一致」，纯机械搬迁约 1900 行的回归风险大于可读性收益。
- **`index.ts`（约 950 行）不继续大拆**：它的装配顺序与副作用时序（谁先注册协议、谁先建窗、探针何时动态加载）本身就是硬约束，拆成多文件只会把它们变成跨文件的隐式契约，回归面大于收益。新增逻辑仍按硬约束 15 下沉到零依赖模块。

## 验证清单（改了什么就必跑什么）

| 你改了什么 | 必跑 |
|---|---|
| `titlebar.js` / `loading.js` / `splash.html`（两壳单一真源） | `probe` |
| `proxy.rs` / `resolve.rs`、sidecar 契约 | `probe` + `cargo test` |
| 设置 / 托盘 / 快捷键 / 窗口几何链路 | `probe` |
| 特权 IPC / sender 闸门（`ipc-guard.ts`、`app-ipc.ts`） | `unit` + `probe`（单窗口）+ `probe`（`--tabs`，P11 拒绝面） |
| 跨壳字面量 / 契约（内置页 URL、标签栏高度、标题 trim、快捷键表） | `unit`（`cross-shell-contract.test.ts` 同时读两侧源码） |
| `float-window.ts` / `float-layout.ts` / 设置开关接线 | `unit` + `probe` + **真机目视**（五步清单见 [float-ball.md](docs/float-ball.md)） |
| 资源路径（`paths.ts`）、导航失败文案 / 内部页判定（`nav-text.ts`） | `unit` + `smoke` + `probe` |
| 自定义协议（`protocols.ts`，含 `/retry` 闸门） | `unit` + `probe` + `真机点启动页重试` |
| 任何 preload（`src/renderer/*preload.ts`） | `unit`（`preload-contract`）+ `probe` |
| 账号密码保存（`credentials*.ts`、`w2a:pwd-*`、两 preload 密码段、`password_save_enabled` 开关） | `unit`（`credentials` + `password-contract`）+ `probe`（第 18 节，含 18k/18l）+ `probe --tabs`（P13）+ 真机登录一次 |
| sidecar 参数拼装 / 可执行文件定位（`sidecar.ts`） | `unit` + `probe` |
| 导航状态机（`navigation.ts`：target 缓存 / 自动 bootstrap 名额 / 重试重置） | `unit` + `probe` |
| 启动日志（`startup-log.ts`）、`debug` 开关与 `silenceConsole()`、Chromium 日志静音（`--log-level=3` / `--disable-logging`）、屏幕诊断门控（`DIAG_MARKER` + `navFailText` / `parseAppUrl` / `sidecarFailureText` 的 `debug` 参数）、导航/外部协议诊断（`nav-diagnostics.ts`：`will-frame-navigate` 外部 scheme 请求 + 渲染进程控制台 warning/error / 关键字） | `smoke` + `unit`（`nav-text` / `nav-diagnostics` / `navigation`）+ 跨壳守卫 `webview-app/src/contract_tests/diagnostics_visibility_contract.rs` |
| 打包配置 / 出包前后 | `probe` + `真机双击产物` + 核对包内无 `out/main/probe*`（`prune` 与 asar 反向断言）+ 核对 `resources/sidecar/w2a-proxy.exe` 与 `needsSidecar` 一致（`afterPack` + asar **双向**断言） |
| 任何提交前 | `typecheck` |

> 逐条原因见各专项文档。产物侧的 `--probe` 必须用 `Start-Process -Wait -PassThru` 取 `$p.ExitCode`
> —— 直接 `& app.exe --probe` 对 GUI 子系统 exe 是**假绿**（PowerShell 不等待，退出码立刻为 0）。

## 变更记录

> 全量变更记录（逐条保留原文，含门禁数字与踩坑细节）见 [docs/changelog.md](docs/changelog.md)。此处仅保留最近 3 条。

| 日期 | 摘要 |
|---|---|
| 2026-12-25 | **网页登录密码保存开关（`password_save_enabled`，默认开启）**：设置页新增「保存网页登录账号密码」复选框（双壳共用 `settings.html`）；`Settings` / `DEFAULT_SETTINGS` / `parseSettings` 默认 `true`（旧 `settings.json` 缺字段按 `true` 解析，不影响已有安装），`mergeIncomingSettings` 缺省沿用当前值；主进程 `getSettings()` 注入，关闭后 `w2a:pwd-stage` / `w2a:pwd-commit` 返回 `{ok:false, reason:'disabled'}`（不暂存、不落盘），`w2a:pwd-lookup` 不拦截（已保存密码仍自动填充，对齐 WebView2 原生语义），两 preload 对 `disabled` 不打假告警；Tauri 侧 `save_settings` 变化时 `apply_password_autosave` 遍历窗口 `SetIsPasswordAutosaveEnabled`。测试：`settings.test.ts` +2、`password-contract.test.ts` +1、Rust 跨壳契约 `password_save_setting_contract.rs`、探针新增设置页开关 / 18k / 18l / P13 断言。typecheck ✅、unit **277/277**、单窗探针 **195/195**、页签 **108/108**、`cargo test --all` **390 passed / 6 ignored**。全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md) |
| 2026-12-25 | **修复「打印预览页签空白」真根因：findbar 子框架 worker 杀掉 PDF 查看器渲染进程**（全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md)）：`tab-preload`/`preload` 在 `nodeIntegrationInSubFrames` 下把 `findbar.js` 也注入 PDF 查看器扩展帧（`chrome-extension://mhjfb…`）与其内嵌 PDF 帧，worker 启动即 `window.parent.postMessage({t:'h'})`，Electron 45.3.2 在这类 MimeHandlerView 帧里直接 `Terminating renderer for bad IPC message, reason 319` ⇒ 整页灰白、无报错、标题不更新（前三轮看到的 `crypto.randomUUID` 报错只是被它抢先一步的现象）。修复：`webview-app/src/findbar.js` 新增 `isFindbarExcludedFrame()`，子框架分支先判排除（扩展协议 / `application/pdf` / `location.ancestorOrigins` 含扩展源）再 `installFrameWorker()`；新增 `test/findbar-pdf-guard.test.ts`（5 条，vm 真跑 findbar.js）+ Rust 契约 ⑤e `findbar_skips_pdf_viewer_frames`。typecheck ✅、unit **274/274**、单窗探针 **190/190**、页签 **107/107**、`cargo test --all` 全绿 |
| 2026-12-24 | **Ctrl+W 长按关掉整个宿主窗口修复**：根因 = Electron 默认应用菜单 `Window > Close`（Ctrl+W accelerator）+ `isCloseTabKey` 对 `isAutoRepeat` 返回 false 且 `attachCloseTabShortcut` 未命中即 return ⇒ 长按 repeat 不 `preventDefault`、漏到默认菜单关闭宿主 `BrowserWindow`。修复：①`whenReady` 首行 `Menu.setApplicationMenu(null)`（建窗前；单窗口 Ctrl+W 不再关窗，与 Tauri 对齐）；②拆分 `isCloseTabChord` / `isCloseTabKey`，`attachCloseTabShortcut` 对所有 Ctrl+W 组合（含 repeat）先 `preventDefault`，仅非 repeat 触发关闭；③Tauri `tab_keys.js` / `shell.html` 的 repeat 分支同样吞掉按键但不 emit；④unit +1、P13 运行时 +4（菜单 null / 壳与内容两条 repeat 路径）、Rust 契约守卫 +2 断言；反向对照已做。typecheck ✅、unit **258/258**、单窗探针 **184/184**、页签 **99/99**、smoke ✅、`cargo test --all` **381 passed / 6 ignored**。详见 [../docs/changes/2026-12-24.md](../docs/changes/2026-12-24.md) |
| 2026-12-25 | **DEBUG 诊断第二轮：页签提交 / 标题 / 文档响应头**（PDF 空白页签修复后仍空白，需定位环节；全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md)）：`nav-diagnostics.ts` 增记主框架提交（status + `briefUrl` 压缩 FilePath 长 token）、子框架提交（chrome-extension 查看器帧 / PDF 帧）、页面标题；新增 `attachResponseDiagnostics(session)` 用 `webRequest.onHeadersReceived` 仅记主/子框架的 PDF / DynamaticExport 响应 `wc / status / ct / len / disp`，`index.ts` 在 DEBUG 下挂 `defaultSession`；`tab-spawn.ts` 记 `新建页签：wc=<id>` 以便与响应 wc 对应。typecheck ✅、unit **269/269**、单窗探针 **190/190**、页签 **107/107** |
| 2026-12-25 | **修复「点打印后打印预览页签空白」**（真机日志 + Electron 45.3.2 实测，全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md)）：ERP 在 `http://内网主机:端口`（非 localhost，非安全上下文）点打印时 `window.open` 打开 `application/pdf`（`DynamaticExport…pdf`），Electron 内置 PDF 查看器脚本首屏 `crypto.randomUUID()` 抛 TypeError ⇒ 页签只剩底色（同地址在 Chrome 正常，因为扩展页是安全上下文）。修复：`preload.ts` / `tab-preload.ts` 在顶层/子框架分支之前调 `installRandomUuidPolyfill()`（逐字一致段 + `test/pdf-viewer-polyfill.test.ts` 锁一致与行为；仅缺失时用 `crypto.getRandomValues` 按 RFC 4122 v4 补齐，不覆盖已有实现）。验证：typecheck ✅、unit **266/266**、单窗探针 **190/190**、页签 **107/107**；实测非安全源 PDF 恢复渲染、无报错 |
| 2026-12-25 | **DEBUG 诊断补齐「外部协议请求 + 渲染进程控制台」**（ERP 打印插件排障，全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md)）：根因线索 = WebClientPrint 6 的 `getPrinters()` 用 `<a href="webclientprintvi:…">` 合成点击拉起本机 `wcpp.exe`，不经过 `window.open`、壳无 `will-navigate` 钩子、Chromium 的拒绝文案只在渲染进程控制台 ⇒ 原 debug 日志一个字都看不到。新增 `nav-text.ts::externalSchemeOf` + `nav-diagnostics.ts::attachNavDiagnostics`（`will-frame-navigate` 外部 scheme 记「外部协议请求」，`console-message` 记 warning/error 及协议关键字，**只记录不改行为**），仅 `DEBUG` 挂在主窗/独立窗（`wireCommonWindow`）与页签内容视图（`tab-spawn`）；启动摘要增「运行环境：Electron / Chrome / Node 版本 + 平台」。`unit` **262/262**、typecheck ✅、单窗探针 **190/190**、页签 **107/107** |
| 2026-12-25 | **修复 Ctrl+F 搜不到 iframe 内文字**：`findbar.js` 改为顶层控制器 + 子框架 worker（`postMessage` 协议 `q/s/r/v/o/h`，同源/跨源/嵌套通用，子框架内 Ctrl+F 也上抛打开顶层）；Electron 内容窗口（单窗口/拖出/页签 `WebContentsView`）开 `nodeIntegrationInSubFrames`，两 preload 子框架分支只注入公开 `findbar.js`（不暴露窗口桥/extra）；`w2a:tab-findbar` 更名 `w2a:findbar-src`（不限框架、校验宿主/内容 sender）。**补丁（真实站点形态）**：开放 shadow root 内 iframe / 文本遍历；`attachFindbarFrameInjection` 主进程补注入（`did-frame-finish-load` + Ctrl+F `before-input-event`，覆盖 preload 不进的 about:blank 帧，三条内容页路径都挂）；worker 监听函数复用 + `documentElement` 识别 `document.open()` 重写；`h` hello 让晚加载 iframe 自动补收当前查询。unit **259/259**、单窗探针 **190/190**、页签 **107/107**。全文见 [../docs/changes/2026-12-25.md](../docs/changes/2026-12-25.md) |
| 2026-12-23 | **窗口主题设置 + 页内查找条（Ctrl+F）**：`settings` 新增 `theme`（`system`/`light`/`dark`，缺省 `system`，保存落盘成功后 `nativeTheme.themeSource = mode`，启动建窗前先写入）；`findbar.js`（双壳共用）经 `staged-inject.cjs` 清单分发，单窗口走 bootstrap `findbarJs` + `preload.ts`，页签内容页走 `w2a:tab-findbar` + `tab-preload.ts`。unit **253/253**、单窗探针 **184/184**、页签 **95/95**。全文见 [../docs/changes/2026-12-23.md](../docs/changes/2026-12-23.md) |
| 2026-12-19 | **架构与组织结构复查 + 小问题收口**：依赖图 50 文件 0 环；收拢主窗 / 拖出窗骨架与接线、单窗 / 页签内容行为挂载、页签删除收尾、IPC 信任例外统一入口；补齐 stage 默认模板字段并有测试对照。待决策 4 项见 [../docs/changes/2026-12-19.md](../docs/changes/2026-12-19.md) 与 [../docs/electron-app-architecture-review-2026-12-19.md](../docs/electron-app-architecture-review-2026-12-19.md)。unit 250/250、单窗探针 181/181、页签 94/94 |
| 2026-12-05 | **CI 出包 NSIS 步骤红灯（pwsh 拆参数）**：windows runner 默认 shell 是 pwsh，`-c.extraMetadata.distribution=nsis` 被拆成 `-c` + `.extraMetadata.distribution=nsis`，electron-builder 把后者当 config 文件读 ⇒ `ENOENT`。修法：`electron-ci.yml` 出包步骤加 `shell: bash`（与 `electron-build-custom.yml` 一致）；`check-workflows.py` 新增静态守卫（`--selftest` 13 → 22 条）。全文见根 `docs/changes/2026-12-05.md` |
| 2026-11-19 | **D3 执行：float-layout 导出面 `@internal` 注释级瘦身**：仅测试直接消费的 `decideEdge` / `clampFreeInside` / `rectAt` 标 `@internal`（生产经 `planDrop` / `planPeekCollapse` 组合消费），`float-contract` 新增静态守卫 1 条（本函数 JSDoc 块内判定；500 字符回看假绿已修）。unit **234/234**、typecheck / build ✅；纯注释零行为变化。全文见根 `docs/changes/2026-11-19.md` |
| 2026-11-18 | **架构全面复查（第二轮）+ 两处小修**：依赖图 0 环、11-07 审查全部闭环、过度设计面很轻；修 `sidecar-ship.ts` 重复的「平台→可执行名」规则（改 re-export `sidecar.ts::sidecarExeName`）、`settings-controller.ts` 副作用注入化使回滚矩阵可单测（新增 9 条）。unit **233/233**、probe 三轮 m3 全绿（第 18 节时序项本机间歇抖动）。待决策 3 项见根 `docs/changes/2026-11-18.md` |
| 2026-11-18 | **Electron 自研「网页登录账号密码保存 + 自动填充」**（Chromium content 层无 Chrome 密码管理器 ⇒ 只能自研；`credentials-logic.ts` / `credentials.ts`（safeStorage 异步加密）/ `w2a:pwd-*` IPC / 两 preload 逐字一致的 `installPasswordManager`，提交暂存 60s、确认登录成功才落盘）；同日复审再修 4 处（SPA 同文档登录不落盘等，探针 18i/18j）。unit **215**、单窗探针 **178**、页签 **69**（P13）。全文见根 `docs/changes/2026-11-18.md` |

## 专项文档

| 文档 | 内容 |
|---|---|
| [docs/build-package.md](docs/build-package.md) | pnpm 与镜像、打包坑表、手动打包 workflow、产物核对、绿色版形态、SmartScreen |
| [docs/runtime-data.md](docs/runtime-data.md) | `data_dir` 语义、日志开关与落点、`config.json` 随 asar 与严格校验、`app_name` / `title` |
| [docs/settings-runtime.md](docs/settings-runtime.md) | 运行期 `settings.json`（含窗口主题 `theme`、密码保存开关 `password_save_enabled`）、行为契约表（托盘 / 关闭 / 几何 / 主题 / 密码保存）、设置窗与命令白名单 |
| [docs/probe-sidecar.md](docs/probe-sidecar.md) | `launch.cjs` 必要性、sidecar 进程间契约、探针覆盖明细、安全基线、占位符契约 |
| [docs/float-ball.md](docs/float-ball.md) | 桌面悬浮球：IPC / 布局常量 / `placeFloat`、v1.68–v1.80 演进、守卫与真机验证 |
| [docs/titlebar-scrollbar.md](docs/titlebar-scrollbar.md) | 自绘标题栏与页面滚动条：换滚动根契约、对照实验、判据表与 diag 工具 |
| [docs/changelog.md](docs/changelog.md) | 本壳全量变更记录 |
| [../docs/electron-app-architecture-review-2026-11-07.md](../docs/electron-app-architecture-review-2026-11-07.md) | 本壳架构与组织结构审查（2026-11-07）：分级问题、跨壳漂移、优化批次顺序（批次①–⑥ 已落地，逐批改动见 [../docs/changes/2026-11-07.md](../docs/changes/2026-11-07.md)） |
| [../docs/electron-app-architecture-review-2026-12-19.md](../docs/electron-app-architecture-review-2026-12-19.md) | 本壳架构与组织结构复查（2026-12-19）：依赖图 / 复用收口、本次已修 7 项、4 项待决策 |
