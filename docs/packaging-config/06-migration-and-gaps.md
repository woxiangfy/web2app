# 打包配置 JSON 契约 · 迁移指引、已知缺口与取证方式

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 8. 迁移指引

**从旧配置升级到本契约，只需四步：**

1. **删掉 `window_title`** —— 若与 `title` 并存，确认保留哪个；只留 `title`。
2. **`data_dir_default` 改成 `data_dir`（字符串）** —— `false` → `"data"`、`true` → `""`。
   旧字段出现会**直接报错**并给出这个对应关系，照报错改即可。
3. **布尔去掉引号** —— `"false"` → `false`、`"true"` → `true`
   （现在有四个布尔字段：`proxy_enabled` / `tabs_enabled` / `mobile_bar` / `debug`）。
4. **`app_url` 数组改成真数组** —— `"[\"a.com\",\"b.com\"]"` → `["a.com","b.com"]`。

**模板**：

- [`webview-app/config.example.json`](../../webview-app/config.example.json) —— Tauri / Android 侧（含全部 21 字段）
- [`electron-app/config.example.json`](../../electron-app/config.example.json) —— Electron 绿色版侧（17 键）

> **两份样例的键集差异为有意裁剪（2026-10-25 P2-2 定性）**：Electron 侧省略的恰是 4 个 Android
> 签名键（`android_keystore_base64` / `android_key_alias` / `android_keystore_password` / `android_key_password`）——
> Electron 壳不出 Android 产物、本壳将它们列入 `ANDROID_ONLY_KEYS`（接受但忽略），且签名口令不宜进样例；
> `android_permissions` 虽仅 Android 生效，但非敏感、随 config.json 正常分发，故仍收录。
> 键集差异由 `scripts/packaging-fields.json` 的 sources 标注 + `webview-app/src/contract_tests/packaging_field_contract.rs` 钉住。

---

## 9. 已知缺口（待办，不在本次改造范围）

| 编号 | 字段 | 现状 | 影响 |
|---|---|---|---|
| P0 | `resolve_secret` | Electron 侧须在编译 sidecar 前注入 | 顺序错则**静默失效**；workflow 已按正确顺序编排 |
| P1 | `app_name` | 语义过载（安装名 + 数据目录名 + Android 包名前缀来源） | 发布后改名 = 丢登录态；同时换掉 Android 包名（在手机上等于另一个应用） |
| P1 | `android_*` 4 键 | 与「产物参数」混在同一个 JSON 里 | 一个 base64 keystore + 明文密码塞进配置 JSON |
| P2 | Android 包名前缀 | 固定 `com.web2app.`，只能用改 workflow 源码的方式更换 | 上架应用市场若要换成自己公司域名，需改代码而非配置 |

> ✅ **本次已解决**：`data_dir_default` 两壳同名反义（改为 `data_dir`，两壳同一套规则）；
> Android 包名固定为 `com.example.web2app`（改为由 `app_name` 派生）。

---

## 附：契约的取证方式（可复核）

| 内容 | 位置 |
|---|---|
| 字段 / 类型 / 默认值 / 校验 | `.github/scripts/parse-packaging-config.py`（`DEFAULTS` / `BOOL_KEYS` / `REMOVED_KEYS` / `selftest`） |
| Electron 运行期对等实现 | `electron-app/src/main/config.ts`（`DEFAULTS` / `mustBool` / `toAppUrl` / `rejectUnknownKeys`） |
| 编译期常量 | `webview-app/src/config.rs` |
| 落盘日志（Tauri 侧） | `webview-app/src/debug_log.rs`；`dlog!` 宏定义在 `src/lib.rs`，sidecar 侧的同名宏在 `crates/proxy-server/src/main.rs` |
| 落盘日志（Electron 侧） | `electron-app/src/main/startup-log.ts`；装配（`DEBUG` 判定 / `silenceConsole()`）在 `src/main/index.ts` |
| 打包入口（Tauri / Android） | `.github/workflows/build-custom.yml` |
| 打包入口（Electron 绿色版 / 安装版） | `.github/workflows/electron-build-custom.yml` |
| 打 tag 自动发布 | `.github/workflows/release.yml` |
| asar 配置护栏 | `electron-app/scripts/check-asar-config.cjs` |
| 静态检查所有 workflow（YAML + 内联脚本 + `.github/scripts/*.sh`） | `.github/scripts/check-workflows.py` |
