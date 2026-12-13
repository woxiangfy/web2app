# 打包配置 JSON 契约（索引）

> **这份文档是打包配置的契约说明。** 字段名、类型、默认值、校验规则的**唯一实现**是
> [`.github/scripts/parse-packaging-config.py`](../.github/scripts/parse-packaging-config.py)（含内置自测）。
> 文档与之冲突时**以脚本为准**；改脚本 = 改契约，必须同步本目录（索引 + 各分册）。
>
> 另有一个运行期对等实现：[`electron-app/src/main/config.ts`](../electron-app/src/main/config.ts)
> （Electron 绿色版读 asar 内的 `config.json`），校验规则逐条对齐。
>
> **机器可读真源**：21 字段的字段表（name / kind / default / 需出现的真源）在
> [`scripts/packaging-fields.json`](../scripts/packaging-fields.json) —— Python 解析器、
> Node 复刻（`scripts/packlib/constants.mjs`）与契约守卫
> （`webview-app/src/contract_tests/packaging_field_contract.rs`）共用同一份，字段的
> **存在性**由守卫按表巡检；各分册是字段的**语义 / 契约**说明（取值链、校验规则、多端行为）。

**阅读约定**：章节号**沿用拆分前编号**（2026-12-13 按体积红线拆入 `packaging-config/`，未重排），
历史 `§x.y` 引用一律按本表定位分册。

| 分册 | 章节 | 内容 |
| --- | --- | --- |
| [01-model-and-fields.md](packaging-config/01-model-and-fields.md) | §1–§2 | 一句话模型（一份配置 → 三个产物）、21 字段总表、已移除字段、类型三条硬规则 |
| [02-field-details.md](packaging-config/02-field-details.md) | §3.1–§3.10 | 重点字段详解：`app_url` / `app_name` vs `title` / 布尔字段 / `resolve_secret` / `debug` / `version` / 日志契约 / `mobile_bar` / `android_permissions` / `extra` |
| [03-behavior-matrix.md](packaging-config/03-behavior-matrix.md) | §4.1–§4.4 | 多端行为对照总表、Android 额外动作、`data_dir` 四种取值、`proxy_bypass` 十处一致 |
| [04-validation-and-storage.md](packaging-config/04-validation-and-storage.md) | §5–§6 | 校验与报错行为、配置存在哪里（为什么写不进 exe 同级） |
| [05-packaging-entry.md](packaging-config/05-packaging-entry.md) | §7.1–§7.3 | 打包入口：手动打包 / `scripts/pack-local.mjs` / `release.yml` |
| [06-migration-and-gaps.md](packaging-config/06-migration-and-gaps.md) | §8–§9、附 | 迁移指引、已知缺口、契约的取证方式（可复核） |
