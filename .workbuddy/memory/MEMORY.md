# web2app（双壳：Tauri + Electron 绿色版）

`webview-app/`=Rust+Tauri2（含 Android）；`electron-app/`=仅 Win 绿色版。单一真源：`webview-app/src/{titlebar,loading,findbar,tab_title,tab_keys,dnd_polyfill}.js`、`shell.html`、`splash.html`、`floaticon.html`、`dist/settings.html`、`icons/*`、`src/{proxy,resolve}.rs`→sidecar `w2a-proxy.exe`；改任一 ⇒ 双壳验证。

> 全量历史细节 → `topics/{repo-shape,electron-app,tauri-contracts,lessons,float-ball}.md`、`topics/archive-2026-11-14-memory-full.md`、`docs/`、本目录日志、两壳 `AGENTS.md`。计数一律实跑取证。

## 最容易踩
1. 两壳必须同级；跨壳相对路径禁改。
2. 配置字段改必过三处（解析器唯一真源 **19 键** / `config.ts` / Rust），布尔禁 `bool()`，`app_url`+`extra` 在 `str()` 循环前取。
3. 同一文件多处编辑禁同批发出；改完 grep。
4. 新增守卫必须反向对照；匹配前剥注释；`contains` 判据取「唯一真源代码独有字面量」；`cfg!` 分支把平台判定提成参数。
5. `.invoke_handler(...)` 全项目只能一次（替换非追加）；平台差异写命令项 `#[cfg]`。
6. 运行期只有一个 `settings.json`，两个写入方必须读-改-写。
7. Android UI 线程禁调阻塞型 webview getter（`url()` 等），改用 payload / 缓存。
8. Electron 出包入口三处：`package.json` 的 `pack`/`dist*`、`tests/build-electron-all.bat`、`electron-build-custom.yml`；顺序 `sidecar→build→stage→prune→electron-builder`。
9. `gen/android` 一切改写只走 `.github/scripts/` 共享脚本；CI cwd 已是 `webview-app/`。
10. 球：销毁用 `destroy()`；球窗不设任何窗口区域；`show_ball()` 是唯一显示入口。

## 本机环境硬限制（都会伪装成「代码坏了」）
1. 递归删除走安全垫片（逐文件 unlink，配额 ≈50 次/轮）⇒ 产物先确认已被 `.gitignore` 锚定，构建换全新输出目录。
2. `node -e` 不可靠 ⇒ 取证写脚本文件。
3. PATH 上 `python` 是 reparse point ⇒ Node `spawnSync` 恒 EBUSY，`--parity` 只能留「未能验证」。
4. 系统临时区会被外部脚本清掉 ⇒ 唯一副本别只放临时区。
5. UI 目视取证：WebView2 走 DWM 合成截不到 ⇒ 用 Electron 渲染同一份共享 HTML 截图。
6. Android 交叉验证一律走 GitHub CI，本地不下载交叉工具链 / NDK。

## 状态与契约
- 仓库 v1.80（tauri 2.12.1 / wry 0.57.0 / tao 0.37.1）；Electron M0–M7 全交付；测试基数以实跑为准。
- 未决：Tauri 本地打包未实跑（无 tauri-cli）、M4「另存为」无人验、两壳 `0.1.0` 无 tag、`core.autocrlf` 与 LF 冲突、本机 Electron 探针间歇死机（重试即可）。
- 动态解析两类失败别混：解析失败（「服务器连接失败」⇒ 查 sidecar stderr）vs 导航失败（`chrome-error://` ⇒ 密文 URL 不可用，重签 TXT 不必重打包）。
- `debug` = 诊断开关（日志 + 屏幕可见性，两壳同义）；屏幕侧唯一闸门 `window.__web2appDiag`（缺省 false）；Tauri 走 `debug_log::enabled()`；守卫 `diagnostics_visibility_contract.rs`。
- Android 打包冻结契约 → `docs/android-packaging-freeze.md`（L0/L1/L2 三层，产品输入面仅 APP_NAME/TITLE/VERSION/ANDROID_PERMISSIONS，升级免疫 AnchorDrift 降级）；Manifest 恒需 INTERNET + ACCESS_NETWORK_STATE。
- 文档拆分契约：分册沿用原章节编号不重排，索引给映射；零丢失校验做行多重集比对。
- 2026-12-23：窗口主题设置（`theme`: system/light/dark）+ 页内查找条 Ctrl+F（共用 `findbar.js`，Shadow DOM + CSS Custom Highlight API，退化 `window.find()`）。
- 2026-12-25：**Ctrl+F 查找条支持 iframe**（根因：`findbar.js` 开头 `window.self !== window.top` 早退）。顶层=控制器 / 子框架=worker，`postMessage` 协议 `__web2app_find_v1__`（`q` 下传 / `r` 计数上抛 / `s` 选中下传 / `v` iframe 滚动上抛 / `o` 子框架 Ctrl+F 上抛 / `h` worker 就绪 hello 触发补发当前 q）；防重 `__web2appFindInstalled` / 子框架 `__web2appFindFrameInst`（监听函数复用 + `documentElement` 识别 `document.open()` 重写）。Electron 内容窗口（单窗 `!TABS_MODE` / 拖出窗 / 页签 `WebContentsView`）开 `nodeIntegrationInSubFrames`；两 preload 子框架分支只取公开 `findbar.js`（通道 `w2a:findbar-src`），不暴露 bridge/extra/bootstrap → **子框架 preload 新增能力必须放进顶层闸门内**。**Electron preload 不进 about:blank 帧** ⇒ `page-behavior.ts::attachFindbarFrameInjection`（`did-frame-finish-load` + Ctrl+F `before-input-event`，遍历 `framesInSubtree` 补注入；单窗/拖出/页签三路径挂）。`findbar.js` 递归进入**开放 shadow root** 收集 iframe 与文本。Tauri 无注入改动（init script 注所有 frame）。详情 `docs/findbar.md`、`docs/changes/2026-12-25.md`。
- 2026-12-25 补：**PDF 查看器帧禁止 postMessage**（Electron 45.3.2 实测：MimeHandlerView 帧里 `window.parent.postMessage` → 主进程 `Terminating renderer for bad IPC message, reason 319`，整页灰白无报错、标题不更新；ERP 打印预览空白真根因）。`findbar.js::isFindbarExcludedFrame()` 在子框架分支先判排除（扩展协议 / `contentType==='application/pdf'` / `location.ancestorOrigins` 含扩展源）再 `installFrameWorker()`；守卫 Rust ⑤e + `electron-app/test/findbar-pdf-guard.test.ts`。另：Electron 45 PDF 查看器在非安全上下文缺 `crypto.randomUUID` ⇒ 两 preload 顶部 `installRandomUuidPolyfill()`（`test/pdf-viewer-polyfill.test.ts`）。
