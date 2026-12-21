# electron-app 架构与组织结构审查（2026-12-19）

> - 审计对象：`electron-app/`（`src/main`、`src/renderer`、`test/`、`scripts/`）
> - 方法：相对 import 全量依赖图（含 type-only）、长函数扫描、导出使用面扫描、重复代码块扫描
> - 基线：`docs/electron-app-architecture-review-2026-11-07.md`（本文不复述已闭环项）
> - 原则：小问题本次直接修；需权衡的架构调整暂缓并集中列出

## 一、总体结论

- **依赖图健康**：50 个 TS 源文件，main / renderer 跨层 import 为 0，**依赖环 0 条**。
- **分层基本合理**：配置 / 路径 / 设置 / 页签 / 导航 / 协议各有归属；纯规则模块（`tab-order`、`float-layout`、
  `page-behavior` 规则段、`nav-text`、`window-plan` 等）可脱离 Electron 单测。
- **没有过度设计**：模块数量与职责匹配，主要问题不是「拆得太碎」，而是**同类接线在多处各写一遍**
  （主窗 / 拖出窗、单窗 / 页签内容行为、关闭 / 拖出页签收尾、特权 IPC 信任例外）。
- **既有边界需保持**：`index.ts` 装配中枢与 `probe-single.ts` / `probe-tabs.ts` 的探针结构按
  `electron-app/AGENTS.md` 明确约束**不继续拆**；新代码优先在既有模块内收口公共路径。

## 二、本次已处理的小问题

| # | 问题 | 处理 |
|---|---|---|
| 1 | 主窗与拖出独立窗口重复定义窗口骨架（无边框 / 底色 / 尺寸下限 / 安全基线 `webPreferences`） | `index.ts` 新增 `windowBaseOptions()`，两处窗口共用；拖出窗口 preload 路径也统一走 `preloadPath()` |
| 2 | 两个窗口重复挂「固定标题 / 新窗口拦截 / 导航失败 overlay」 | 新增 `wireCommonWindow()`，失败文案前缀由参数区分 |
| 3 | 单窗口主窗与页签内容视图重复挂 F12 / 右键菜单 / F5 / Ctrl+滚轮 | `page-behavior.ts` 新增 `attachContentBehaviors()`，`index.ts` 与 `tab-spawn.ts` 共同调用 |
| 4 | `TabManager.closeTab()` / `detachTab()` 重复删除视图、隐藏弹窗与激活态收尾 | 抽出 `removeTab()` / `settleAfterRemoval()`，空集关宿主的各自语义保留在调用方 |
| 5 | `app-ipc.ts::assertPrivileged` 用提前 `return` 绕过统一 sender 闸门 | `ipc-guard.ts` 新增 `isTrustedSender()` 与 `SenderGate.alsoAllow`，`isHostSender` / `assertPrivileged` 共用同一判定与拒绝日志 |
| 6 | `stage-assets.cjs` 无 `config.json` 时的默认模板缺 `mobile_bar` / `android_permissions`，与 `DEFAULTS` / 字段表漂移 | 补齐两字段；`test/config.test.ts` 新增三处字段集与类型对照断言 |
| 7 | 过期注释：`tabs.ts` 暗示 `backgroundThrottling` 随探针调整；`tabs-probe-preload.ts` 称打包会多带文件 | 按现状修正（`tabs.ts` 固定 `true`；探针 preload 由 `prune` 删除且 asar 反向断言） |

## 三、待决策问题（暂缓）

### P-E19-1 `app-ipc.ts` 是否按命令族拆分

- **现状**：单文件同时注册窗口 / 页签 / bootstrap / 凭据 / 设置等命令，`registerTabsIpc` 约 114 行，
  闭包共享 `deps` 与若干 sender 判定。
- **方案 A（保持单文件）**：改动面最小，注册顺序与安全边界一眼可见；缺点是继续增长后单文件偏长。
- **方案 B（按 `window-ipc.ts` / `tabs-ipc.ts` / `bootstrap-ipc.ts` / `credentials-ipc.ts` 拆分）**：
  职责更清晰、单测切面更小；缺点是注册顺序 / 闭包依赖 / 探针与现有单测路径都要同步改，回归面较大。
- **建议**：暂缓；若后续新增第 3 类以上命令族再拆，拆时先补「全量 channel 注册清单」守卫防漏注册。

### P-E19-2 `page-behavior.ts` 是否把纯规则段抽为零 Electron 依赖模块

- **现状**：纯规则与 `WebContents` 挂载器同处一文件（含 ~150 行下载接管），单测只能从同文件导入。
- **方案 A（抽出 `page-rules.ts`）**：规则与运行时解耦，纯 Node 单测更稳；缺点是多个导入路径 / 测试同步迁移。
- **方案 B（维持现状）**：零迁移风险；缺点是「纯规则模块零 Electron 依赖」的约束只靠约定。
- **建议**：暂缓；若下次改动下载接管或快捷键规则时一并抽，避免为搬迁而搬迁。

### P-E19-3 两份 preload 的密码管理器逐字重复是否消除

- **现状**：`preload.ts` 与 `tab-preload.ts` 各有一份 294 行 `installPasswordManager`（`sandbox: true` 下
  preload 不能相对 `require` 共享模块），目前由 `password-contract.test.ts` 锁逐字一致。
- **方案 A（维持逐字重复 + 契约守卫）**：不引入构建期代码生成，运行期行为确定；缺点是改一处需同步改两处。
- **方案 B（构建期注入共享片段）**：单一源码；缺点是 preload 产物依赖生成步骤，`tsc` / 探针 / 打包链都需改。
- **建议**：维持方案 A；已有契约测试可立即发现漂移，收益不足以抵消构建复杂度。

### P-E19-4 `protocols.ts` 内部协议路径收紧

- **现状**：`settings://` / `shell://` 对任意路径都返回同一页面；`splash://` 非 GET 访问 `/retry`
  只打警告不返回 405。
- **方案 A（收紧为仅 `/` 返回页面、非 GET 返回 405）**：减少无效入口；缺点是需确认两壳页面 / 探针 /
  历史书签不依赖其它路径或方法。
- **方案 B（维持现状）**：兼容性零风险；缺点是无谓请求仍落到页面处理器。
- **建议**：暂缓；先盘点调用面，再决定是否收紧。

> 明确**不建议**再提的项：继续拆 `index.ts`、按段函数化 `probe-single.ts` / `probe-tabs.ts`
> （见 `electron-app/AGENTS.md` 既有约定）。

## 四、验证结果

| 门禁 | 结果 |
|---|---|
| `pnpm run typecheck` | ✅ |
| `pnpm run build` | ✅ |
| `pnpm run unit` | ✅ 250/250 |
| `node scripts/check-js-syntax.mjs` | ✅ |
| `pnpm run smoke` | ✅ 退出码 0 |
| `node scripts/launch.cjs --probe` | ✅ 181/181（本机需额外 `--no-sandbox`，见下） |
| `node scripts/launch.cjs --probe --tabs` | ✅ 94/94（首次 93/94，最大化后内容区 2px 时序抖动，重跑通过） |

**本机环境备注**：2026-12-19 本机 Electron 45.3.2 的 GPU 进程在 Chromium 沙箱下稳定崩溃
（`GPU process exited unexpectedly: exit_code=5` + `GPUPersistentCache\DawnGraphiteCache` 报
`0x20 另一个程序正在使用此文件`），用**最小 Electron 脚本**可独立复现，非本项目代码回归；
本地验证探针时追加了 Chromium 的 `--no-sandbox` 仅用于绕过本机环境限制，应用代码的
`webPreferences.sandbox: true` 安全基线未改动。CI / 正常机器仍按原命令执行。
