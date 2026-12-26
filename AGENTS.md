# 仓库总览与开发约定

> 本文档为仓库全局通用规范（L1 根文档）。执行任务前**必须**优先读取并严格遵循以下约定。
> 只放「不知道就会踩坑的硬约束」+ 索引指针；专项细节一律下沉 `docs/`（由文档目录承担索引职责）；L3 子项目规范不得与本文件冲突。

## 一、项目概述

- **项目名称**：web2app（「网页转桌面」双壳仓库，远端 `git@github.com:woxiangfy/web2app.git`）
- **核心定位**：把指定 Web 站点封装为桌面应用（Windows 为主，Tauri 壳另有 Android 移动端）。对外表现为自绘标题栏窗口、托盘最小化、全局快捷键、多页签、下载接管、窗口几何持久化与设置页；入口地址由 DNS TXT + Ed25519 签名 / AES-256-GCM 解密下发，并支持本地反向代理统一注入鉴权。两壳共享同一份前端真源与配置语义，同一份打包配置 JSON 驱动两侧产物。
- **技术栈**：Rust + Tauri 2（wry / tao）；Electron + TypeScript；零依赖 Node 脚本（`.mjs`，Node ≥ 18）；Python 3（仅 `.github/scripts/` 下的打包补丁）；GitHub Actions。

## 二、仓库结构

| 路径 | 类型 | 说明 |
| --- | --- | --- |
| `webview-app/` | 子项目 | Rust + Tauri 2 主工程（Windows + Android），cargo workspace 四成员；业务 / 配置 / 接口见 `webview-app/AGENTS.md` |
| `electron-app/` | 子项目 | Electron + TS 的 Windows 免安装绿色版壳；见 `electron-app/AGENTS.md` |
| `docs/` | 全局文档 | 跨模块专项文档（`archive/` 归档稿、`changes/` 按日变更记录）；索引见「六」 |
| `.github/` | CI | 统一 workflow（工作目录落 `webview-app`，产物路径带 `webview-app/` 前缀）；打包补丁脚本在 `.github/scripts/` |
| `scripts/` | 工具脚本 | 零依赖 Node：`init-env.mjs` 环境初始化、`pack-local.mjs` 本地出包、`check-js-syntax.mjs` 注入脚本语法门禁；见 `docs/local-scripts.md` |
| `tests/` | 测试目录 | 一次性产物落点（探针日志 / 截图 / 产物副本 / 手工打包配置）。**非整目录忽略**：`ci-sdk-step/`、`android-build-step/`、`android-template-rehearsal/`、`build-*.bat` 有意入库 |
| `.workbuddy/`、`.trae/` | 工具与历史 | AI 记忆目录 / 历史 spec（均已入库） |
| `signing/` | 凭据 | keystore、`secrets.env`（**未入库**，本地按需创建；见 4.4） |

> **维护规则**：新增、删除或重命名顶层目录时，**必须**同步更新上表及对应子项目 `AGENTS.md`。

## 三、常用命令

> 验证修改、跑测试或构建前优先使用下列标准命令（均在仓库根目录执行）。断言条数是时点值，以实跑输出为准。

| 用途 | 命令 |
| --- | --- |
| 依赖初始化（两壳一次拉齐） | `node scripts/init-env.mjs`（`--check` 只体检；`--all-targets` 拉 Android 依赖；`--frozen` = CI 语义） |
| Tauri 测试门禁（单元 + 静态契约守卫） | `cargo test --all --manifest-path webview-app/Cargo.toml` |
| Tauri 格式 / lint | `cargo fmt --all --manifest-path webview-app/Cargo.toml -- --check`、`cargo clippy --all-targets --manifest-path webview-app/Cargo.toml -- -D warnings` |
| 注入脚本语法门禁（两壳共用真源） | `node scripts/check-js-syntax.mjs`（`--selftest` 反向对照，确认检测器自己会报错） |
| Electron 类型检查 / 纯函数单测 | `pnpm -C electron-app run typecheck`、`pnpm -C electron-app run unit` |
| Electron 探针 / 冒烟（退出码即结论） | `pnpm -C electron-app run probe`、`pnpm -C electron-app run smoke`；页签断言在 `electron-app/` 下 `pnpm run probe --tabs` |
| Electron 启动 / 布局取证 | `pnpm -C electron-app run start`、`pnpm -C electron-app run shot` |
| 本地出包（与 CI 同语义） | `node scripts/pack-local.mjs --config tests/<cfg>.json --target <tauri-msi / tauri-portable / electron-all / electron-nsis>`（先加 `--dry-run` 演一遍） |
| 打包契约自测 / 双解析器比对 | `node scripts/pack-local.mjs --selftest`、`--parity`（缺 Python 时报「跳过」，不假装通过） |

- Electron 一切启动必须经 `scripts/launch.cjs`（`start` / `smoke` / `probe`），不要直接 `npx electron .`；`pnpm run` 传参不写 `--` 分隔符。
- Android 交叉验证一律走 GitHub CI（决策：本地不下载交叉工具链 / NDK）；本机 `cargo test` 只覆盖宿主平台。

## 四、开发与交付约定

### 4.1 架构优先与变更原则

- **全局视野，拒绝临时凑合**：修 Bug 或实现小功能时，严禁为图快绕过既有架构、硬编码或破坏模块分层。
- **边界防御**：修改前先理清上下游依赖；引入跨模块调用、新公共方法或改变既有数据流向，必须遵循既定架构设计，不得私自打破模块隔离。
- **重构与修复并重**：发现技术债导致 Bug 频发时，优先在合理范围内做内聚性修复，或标记并列入「待决策问题」。

### 4.2 工作流与决策机制

- **同步更新（强约束）**：任何代码或核心逻辑变更，必须在**同一次任务**中同步更新对应测试用例与文档（`docs/changes/YYYY-MM-DD.md` + 受影响的 L2 专项文档 + 子项目 `AGENTS.md`），禁止只改代码不改测试 / 文档。
- **延迟汇总决策**：
  - 常规 / 低风险问题（命名、局部实现细节、常规边界处理）：按行业最佳实践或默认约定直接处理，并在最终汇报中简述处理方式。
  - 高风险 / 阻塞性决策（架构变动、破坏性接口修改、跨模块依赖调整、需求歧义）：暂缓该分支，先完成无阻塞部分，任务结束时集中列出「待决策问题」。
- **待决策问题**：须给出分析、可选方案、优劣对比与建议。既有登记台账见 `docs/architecture-todo.md`（处理完划掉并回填结论）。

### 4.3 测试规范

- **目录隔离**：一次性测试产物、探针日志、截图、产物副本统一落根 `tests/`。**例外（架构决定，不可搬动）**：两壳的自动化断言必须在应用进程内运行 —— `webview-app/src/contract_tests/`、`electron-app/test/` 及各自 `src/` 内的测试模块；它们的存放位置见各子项目 `AGENTS.md`。
- **零污染**：严禁在业务源码目录生成测试日志、临时文件或中间产物（已生成须在任务结束前清理）。往 `tests/` 写东西前先 `git status` 确认落在根 `.gitignore` 的**逐条锚定**规则内（教训见 `docs/changes/2026-10-12.md`）。
- **回归必补**：新增功能、核心逻辑变更或 Bug 修复必须补单测 / 回归断言，且全部通过后再交付；门禁命令见「三」。

### 4.4 其他约定（仓库硬约束，不知道就会踩坑）

1. **单一真源 · 改一必双壳验证**（按「是否真被两壳消费」分三类，别混为一谈）：
   - **真共用**（`electron-app/scripts/stage-assets.cjs` 打包时从 `webview-app/` 复制）：`titlebar.js`、`loading.js`、`findbar.js`、`shell.html`、`splash.html`、`dist/settings.html`、`icons/*` —— 改动**必须双壳同步验证**。
   - **行为契约对齐、实现不同**：Ctrl+W 关当前页签（Tauri 注入 `tab_keys.js` → 核心事件 `web2app:close-tab`；Electron 主进程 `before-input-event`）、页签真实标题回传（`tab_title.js` vs Electron 原生）—— 改一侧必须对照另一侧行为，**文件本身不共用**。
   - **单壳专属**：`mobilebar/*.js`（Tauri 移动端；分片由 `lib.rs` 按序拼成同一 IIFE）、`tab_title.js` / `tab_keys.js` / `tab_doc_ready.js` / `dnd_polyfill.js`（WebView2 / Tauri 注入，Electron **不消费**）、`floaticon.html`（**Electron 专属** —— Tauri 球是 Win32 分层窗口 + 位图 alpha，不加载页面）。
   - 代理 / 解析链路（`proxy.rs` / `resolve.rs` → sidecar）走 `#[path]` **同源复用**，改一必双壳验证。
2. **文本编码**：文档统一 UTF-8（无 BOM）、LF 换行，避免混用导致整文件 diff。
3. **路径引用**：跨目录引用一律相对仓库根书写（如 `docs/electron-plan.md`）；同目录内可直接写文件名。
4. **敏感文件**：`signing/` 下的 keystore、`secrets.env` 等凭据不得提交或外发（已由根 `.gitignore` 忽略）；提交前确认 `git status` 内不含 `signing/`。
5. **本地打包工作文件（不入库）**：手工打包用的 `test1.json` / `test2.json` 放 `tests/`。入库的配置样例只有两个 `config.example.json`（CI 契约门禁校验）；新建一次性目录前先 `git status` 复查忽略规则。
6. **单仓库 · 跨壳路径契约（禁改）**：两壳同处一仓（2026-09-22 由 `webview-app/` 上移，**未做历史重写**，逐文件历史需 `git log --follow`）；CI 统一在根 `.github/workflows/`。`electron-app/` 的 sidecar 构建 `--manifest-path ../webview-app/Cargo.toml`、`stage-assets.cjs` 取 `../webview-app/icons/`、注入脚本 / `settings.html` / `shell.html` / sidecar 产物全指向 `webview-app/` —— **两壳同级是前提**，不得把 `electron-app/` 挪进 `webview-app/`。发版待办：两壳版本号均 `0.1.0` 且无 tag，首次发版前需约定 tag 前缀（`tauri-v*` / `electron-v*`）。

## 五、三级文档体系与管理规范

### 5.1 层级定义

| 层级 | 路径 | 职责范围 |
| --- | --- | --- |
| **L1 根文档** | `AGENTS.md` | 仓库全局规则、工作流约束与通用规范（本文件，每次任务都会加载）。 |
| **L2 专项文档** | `docs/<topic>.md` | 跨模块设计、架构说明、全局规范与变更记录（`docs/changes/`）。 |
| **L3 子项目文档** | `webview-app/AGENTS.md`、`electron-app/AGENTS.md`、`<subproject>/docs/` | 特定子项目 / 模块的局部约定与专属说明。 |

- **覆盖规则**：L3 局部规则在其适用范围内优先；但不得放宽 L1 的跨壳硬约束 —— 确有必要时须在 L3 写明理由并登记到 `docs/architecture-todo.md`。
- **单一维护**：同一信息仅一处维护，其余位置只留相对路径引用；全局规则变更仅更新 L1。
- **登记义务**：全局 L2 文档须在「六」登记；子项目专题放 `<subproject>/docs/`，并在该子项目 `AGENTS.md` 登记 + 交叉引用。
- ⚠️ 文档层级 `L1 / L2 / L3` 与 `docs/android-packaging-freeze.md` 的**打包层级** `L0 / L1 / L2`（恒需常量 / 可选能力 / 版本适配）是两套概念，不要混用。

### 5.2 编写与拆分硬性限制

- **命名规范**：文档文件与目录统一**小写字母 + 中划线**（如 `docs/architecture-design.md`）；变更记录文件名为 `YYYY-MM-DD.md`（例外）。
- **精简原则**：高密度、易读；发现过期或冗余信息主动清理（重复内容一律合并到单一真源）。
- **体积红线（触发即拆分）**：单份 Markdown **不得超过 30KB 且总行数不得超过 500 行**；变更记录（`docs/changes/`、子项目 changelog）例外。
- **拆分方式**：建立同名目录存放子文档，原文件降级为目录索引（`docs/pro-abc.md` 超限 → `docs/pro-abc/` + 索引）。分册**沿用原章节编号、不重排**，索引给出「章节 → 分册」映射，如此历史 `§x.y` 引用仍然可定位。
- **存量超限清账（2026-12-13）**：4 份超限文档已按上述方式拆分 —— `docs/packaging-config/`（6 分册）、`docs/android-improvements/`（3 分册）、`webview-app/docs/android/`（4 分册）、`docs/electron-tabs-design/`（2 分册）；拆后最大单册 23KB / 319 行。`electron-app/docs/changelog.md` 属变更记录，豁免。过程见 `docs/changes/2026-12-13.md`。

## 六、文档索引

| 文档名称 | 相对路径 | 说明 |
| --- | --- | --- |
| 项目全盘分析与优化建议 | `docs/project-analysis.md` | 现状评估、问题分级与优化方向 |
| 架构待决策清单 | `docs/architecture-todo.md` | Rust / Electron 两侧待决策台账（含 2026-11-19 第二轮复核改判）；处理完划掉并回填结论 |
| Tauri 侧架构审查（2026-11-19） | `docs/architecture-review-2026-11-19.md` | 模块划分 / 依赖 / 复用 / 过度设计，重点 Android |
| electron-app 架构与组织结构审查（2026-11-07） | `docs/electron-app-architecture-review-2026-11-07.md` | 模块边界 / 依赖 / 跨壳复用，含分级问题与优化批次 |
| electron-app 架构与组织结构复查（2026-12-19） | `docs/electron-app-architecture-review-2026-12-19.md` | 依赖图 / 复用收口 / 已修小问题 / 4 项待决策 |
| 本地脚本说明 | `docs/local-scripts.md` | `scripts/` 三个入口脚本的唯一说明 |
| 页内查找条（Ctrl+F） | `docs/findbar.md` | 双壳共用 `findbar.js` 的行为（含 iframe 子框架查找与框架协议）、两壳注入点与契约守卫 |
| 打包配置 JSON 契约 | `docs/packaging-config.md` | **索引 + 6 分册**（字段语义 / 校验 / 目标矩阵 / 打包入口） |
| Android 端优化清单 | `docs/android-improvements.md` | **索引 + 3 分册**，唯一任务清单（含 §5 已定不做项） |
| Android 打包「冻结契约」 | `docs/android-packaging-freeze.md` | 三层模型 / 产品输入面白名单 / L2 用自身代码替代的迁移路线 |
| 动态解析本机手动生成步骤 | `docs/txttest-verify-materials.md` | 密钥 → TXT 密文 → 打包 |
| Electron 方案族 | `docs/electron-plan.md`、`docs/electron-analysis.md`、`docs/electron-tabs-design.md`（索引 + 2 分册）、`docs/electron-tabs-test-steps.md`、`docs/electron-size-reduction.md` | 落地 M0–M7 / 分析 / 多页签设计 / 多页签真机 / 打包瘦身 |
| 溯源稿 | `docs/config-fields-2026-09-22.md`、`docs/config-json-review-2026-09-22.md` | 配置字段总表、打包 JSON 评审（历史依据） |
| 历史归档 | `docs/archive/` | 已失效方案与超期文档 |
| 变更记录 | `docs/changes/` | 按日归档 `YYYY-MM-DD.md`，同日多条追加不覆盖 |
| 子项目说明 | `webview-app/AGENTS.md`、`electron-app/AGENTS.md` | Web2App（Tauri）使用说明 / Electron 绿色版说明 |

> **维护规则**：新增全局专项文档时**必须**同步登记至上表；子项目内部文档除本表登记外，还需在其目录 `AGENTS.md` 中交叉引用。

## 七、变更记录规范

- 完成实质性代码修改、重构、配置变更或文档体系调整后，**必须**将详细变更写入 `docs/changes/YYYY-MM-DD.md`；当天文件已存在则分条追加（时间倒序或分条均可），**勿覆盖历史内容**。
- 每条记录至少包含：改了什么、根因 / 为什么、验证方式与结果（命令 + 结论）、影响的文档或待办项。
- 变更记录**不受体积红线约束**。
- 本文件不维护变更摘要表（避免与 `docs/changes/` 重复维护）；查最近变更直接读该目录下日期最新的文件。
