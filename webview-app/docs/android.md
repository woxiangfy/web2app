# Android 专项（构建 · 补丁链 · 排障）

> 本文是 webview-app Android 端的详细记录入口（**索引**）：构建准备、Kotlin 补丁链契约、移动端底栏、启动问题排障史与数据目录，按主题分为下列分册。
> 概览见 [../AGENTS.md](../AGENTS.md)；优化任务清单（P0/P1/P2 与真机验收）见
> [../../docs/android-improvements.md](../../docs/android-improvements.md)。

| 分册 | 内容 |
| --- | --- |
| [android/build-and-patch.md](android/build-and-patch.md) | 构建步骤、Android 环境要求、共享补丁脚本与补丁链契约 |
| [android/mobile-bar.md](android/mobile-bar.md) | 移动端底栏（`mobile_bar`）、自适应配色与拆分后逐项真机验证 |
| [android/troubleshooting.md](android/troubleshooting.md) | 启动问题排障史（v1.60–v1.65 与 2026-11 两例）；改启动流程前必读 |
| [android/runtime.md](android/runtime.md) | 数据存在哪 / 包名 / `tauri.conf` 字段 |

> 2026-12-13 按体积红线拆分：正文逐节搬迁、内容零删减，拆分点即原 `##` 节边界，节内标题层级不变。
> Android 打包层的「冻结契约」（三层模型 / 产品输入面白名单）见 [../../docs/android-packaging-freeze.md](../../docs/android-packaging-freeze.md)。
