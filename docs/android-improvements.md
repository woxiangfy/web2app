# Android 端优化清单与实施跟踪

> 本清单是 Android 壳（`webview-app/` 的 `#[cfg(mobile)]` 部分 + CI 安卓补丁链路）
> 易用性 / 功能优化的**唯一任务清单**。每条建议保留原始编号可追溯；实施状态在分册内维护，
> 详细变更过程写入 `docs/changes/YYYY-MM-DD.md`。

| 基线（取证于 2026-10-14） | 版本 |
| --- | --- |
| Tauri | 2.12.1 |
| wry | 0.57.0 |
| tao | 0.37.x |
| minSdk / target | 24 / 模板默认（compileSdk 随模板） |
| 产物 | aarch64 APK（CI 现签名） |

**分册**（2026-12-13 按体积红线拆分，章节号与条目编号 `#n` 沿用原编号）：

| 分册 | 范围 | 内容 |
| --- | --- | --- |
| [01-conventions-and-matrix.md](android-improvements/01-conventions-and-matrix.md) | §0–§1 | 实施约定（补丁链固定顺序 / `--selftest` / 工程根解析）、总映射矩阵 |
| [02-acceptance.md](android-improvements/02-acceptance.md) | §2 | 已实施项的真机验收要点：#1–#8、P2 批次、P0/P1 静态验证记录 |
| [03-backlog-and-closures.md](android-improvements/03-backlog-and-closures.md) | §3–§5 | P1/P2 待办方案要点、真机能力验收清单（#20）、结项记录（#13 / #14 / #17 / #19） |
