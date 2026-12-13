# 打包配置 JSON 契约 · 一句话模型与字段总表

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 1. 一句话模型

**一份配置 JSON → 三个产物。** 同一份 JSON，在三条流水线上得到**同样语义**的产物：

| 产物 | 入口 workflow | 配置什么时候被读 |
|---|---|---|
| Windows 安装版（MSI）/ 单文件绿色版（zip） | `.github/workflows/build-custom.yml` | **编译期**：值被写成二进制里的常量 |
| Android APK（已签名） | `.github/workflows/build-custom.yml`（勾选 `android`） | **编译期**：同上 |
| Windows 绿色版 / 安装版（Electron，zip / portable exe / NSIS setup） | `.github/workflows/electron-build-custom.yml` | **打包期**：规范化后写进 `app.asar` |

> ⚠️ **两个壳都是「改配置必须重新打包」**，区别只是 Tauri 侧需要重新**编译**、Electron 侧只需重新**打包**。
> 两者都**不支持**交付后改配置——这正是配置被放进程序本体的原因（见 §6）。
>
> 另有一条**不打自定义包**的发版路径：`release.yml`（在 Release 页 **Publish 一个 Release**
> 时触发；光 push tag 不触发），配置来自**仓库变量 / Secrets**，字段名不同
>（`TITLE` / `PROXY_ENABLED` …）。见 §7.3。
>
> 还有一条**本机**路径：`scripts/pack-local.mjs`（不用 Actions，直接在本机出包，只依赖 Node）。
> ⚠️ 它是本解析器的 **Node 复刻**而不是复用（Python 不是必然存在的依赖）⇒ 两侧靠
> `--parity` 逐项比对钉住等价。见 §7.2。

---

## 2. 字段总表

共 **21 个字段**。除 `app_url` 必填外，其余全部可省略并自动合并默认值。

| 字段 | 类型 | 默认值 | 平台 | 含义 |
|---|---|---|---|---|
| `app_url` | **`string` \| `string[]`** | 必填 | 全平台 | 要嵌入的地址。两种形态见 §3.1 |
| `app_name` | string | `"Web2App"` | 全平台 | **安装名**：安装包名 / 快捷方式 / 安装目录 / "程序和功能"显示名；**同时是数据目录名**，并派生出 **Android 包名**（见 §4.2） |
| `title` | string | `""` → 回落 `app_name` | 全平台 | **显示名**：窗口标题 / 托盘悬停 / 设置窗标题（Win）；Android 应用名（桌面图标下） |
| `version` | string | `"0.0.1"` | 全平台（**构建期消费**） | **打包产物版本号**：三段数字 `"主.次.补丁"`，主次 ≤ 255、补丁 ≤ 65535。写入 Tauri 的 `tauri.conf.json.version`（MSI ProductVersion / exe 版本资源 / Android versionName）与 Electron 的 `extraMetadata.version`（产物文件名 / exe 版本资源）。规则与边界见 §3.6 |
| `extra` | 任意 JSON | `{}` | 全平台 | 注入被包裹网页的附加参数，前端读 `window.web2appExtra`。**窗模式与页签模式（`tabs_enabled`）都生效**；`{}` 时该全局在 Electron 侧不定义（Tauri 侧为 `{}`），前端一律写 `window.web2appExtra \|\| {}`。见 §3.10 |
| `icon_url` | string | `""` | 全平台（**构建期消费**） | 应用图标 PNG 的 URL；空 = 沿用仓库默认图标 |
| `proxy_enabled` | **`bool`** | `false` | 全平台（`proxy_http` / `proxy_https` / `proxy_bypass` 三个外部代理字段仅 Windows） | 启用本地反向代理（统一注入 Basic 鉴权，覆盖 WebSocket）。移动端没有 `--proxy-server`，开它就是本地反向代理 |
| `proxy_http` | string | `""` | 仅 Windows | 外部 HTTP 代理地址 |
| `proxy_https` | string | `""` | 仅 Windows | 外部 HTTPS 代理地址（留空 = 复用 `proxy_http`） |
| `proxy_bypass` | string | `"localhost;127.0.0.1;<-loopback>"` | 仅 Windows | 不走代理的地址，**分号分隔** |
| `data_dir` | **string** | `"data"` | Win + Electron | 应用数据目录。`"data"` = 程序所在目录下的 `data\`（跟着程序走）；`""` = 系统默认程序目录（由 `app_name` 命名）。运行期文件（`settings.json` / `logs\`）都落在这个目录下。见 §4.3 |
| `tabs_enabled` | **`bool`** | `false` | Windows / Electron / **Android**（形态不同） | 多页签模式。Win/Electron = 多 webview；Android = 底栏内单 webview 页签记录（需同时开 `mobile_bar`）。见 §3.8 |
| `mobile_bar` | **`bool`** | `false` | 仅移动端 | 移动端底栏模式（底部常驻导航条：首页 / 后退 / 前进 / 列表）。桌面端忽略。见 §3.8 |
| `debug` | **`bool`** | `false` | 全平台 | 诊断开关：`true` = 写 `<数据目录>\logs\startup.log` 并同时打印，**且**失败卡 / 启动页显示完整技术细节；`false` = **不建目录、不写文件，控制台输出也一并静默，屏幕上只留普通用户可执行的结论**。见 §3.5 |
| `public_key` | string | `""` | 全平台 | Ed25519 公钥（裸 base64 或 SPKI PEM）。**`app_url` 为数组时必填** |
| `resolve_secret` | string | `""` → 代码内置默认 | 全平台 | AES 对称 Secret，须与服务端生成密文时一致。⚠️ **编译期**注入 |
| `android_keystore_base64` | string | `""` | 仅 Android | keystore(.jks/.keystore) 的 base64；优先于仓库 Secrets |
| `android_key_alias` | string | `""` | 仅 Android | keystore 别名（给了 keystore 则必填） |
| `android_keystore_password` | string | `""` | 仅 Android | keystore 密码（给了 keystore 则必填） |
| `android_key_password` | string | `""` | 仅 Android | key 密码（可空 = 同 keystore 密码） |
| `android_permissions` | **`string[]`** | `[]` | 仅 Android（桌面端接受但忽略） | 按需声明的**可选**运行时权限，白名单三值 `camera` / `microphone` / `location`（映射到 4 条 Manifest 权限）。空数组 = 零额外可选项（恒需 `INTERNET` / `ACCESS_NETWORK_STATE` 由同一补丁脚本无条件保证）。见 §3.9 |

### 已移除的字段

| 字段 | 状态 | 改用 |
|---|---|---|
| `window_title` | **已移除**，配置里出现即**报错** | `title`（语义完全相同） |
| `data_dir_default` | **已移除**（旧为布尔），配置里出现即**报错** | `data_dir`（字符串）：`false` → `"data"`、`true` → `""`（详见 §3.3 / §4.3 / §8） |

移除原因：同一个「显示名」概念曾有三套名字（JSON 的 `title` / `window_title`、仓库变量的
`APP_TITLE` / `WINDOW_TITLE`）。名字越多，越容易出现「同一份配置在两个壳里标题不同」这种
不报错的缺陷。`data_dir_default` 是布尔，表达不了「相对路径 / 绝对路径 / 系统目录」三种取值，
改成字符串 `data_dir` 后两壳同名同义（§3.3 / §4.3）。

### 类型约定（三条硬规则）

1. **布尔一律写真 `bool`，不带引号。** `"proxy_enabled": "false"` 这种字符串写法**已不再接受**，
   会直接失败并给出改法。
2. **`app_url` 支持真 JSON 类型 `string` 或 `string[]`**，不再是「字符串里套 JSON」。
3. **未知字段硬失败**（含近似名建议）。历史上未知字段只打 `::warning::` 就跳过，
   于是「字段名拼错」和「字段不生效」表现完全一样，只能靠猜。

---
