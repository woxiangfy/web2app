# Electron 多页签（M5）设计方案

> **文档定位**：把 `docs/electron-plan.md` §5 的 M5 多页签细化为可直接施工的方案。
> **当前状态**：**已实现并完成真机验收（T0–T4 全部 ✅；V1–V4 目视项 2026-09-18 全部关闭）**。
> `tabs_enabled=true` 走多页签模式（壳页面 + 子 `WebContentsView`）；`tabs_enabled=false`（默认）
> 单窗口模式行为逐条不变。真机清单与实测结论见 `electron-tabs-test-steps.md`；
> 里程碑状态与命令以 `../electron-app/AGENTS.md` 为准。本文是**决策与架构记录**，不再保留逐日过程
> （原 §13 变更记录已精简为一行要点，见分册末）。

| 分册 | 章节 | 内容 |
| --- | --- | --- |
| [design.md](electron-tabs-design/design.md) | §1–§6 | 业务目标与验收标准、调研结论、前置实测、架构选型（A′）、目标结构、双模式差异矩阵 |
| [delivery-and-verification.md](electron-tabs-design/delivery-and-verification.md) | §7–§13 | 落地清单、探针与验证清单（成对判据 / 命令 / 目视项 / V4）、风险与对策、分阶段计划、决策点、参考来源 |

> 2026-12-13 按体积红线拆分；章节号沿用原编号，未重排。
