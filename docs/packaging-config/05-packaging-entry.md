# 打包配置 JSON 契约 · 打包入口怎么选

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 7. 打包入口怎么选

### 7.1 手动打包（推荐为每个应用出一份包）

| | Tauri 版 | Electron 绿色版 / 安装版 |
|---|---|---|
| workflow | `build-custom.yml` | `electron-build-custom.yml` |
| 勾选项 | `windows_installer` / `windows_portable` / `android` | `electron_zip` / `electron_portable` / `electron_nsis` |
| 配置来源 | `config_json` 或 `config_url`（二选一，前者优先） | 同左 |
| 产物 | `.msi` / `-portable.zip` / `.apk` | `.zip`（解压即用）/ `-portable.exe`（单文件）/ `-setup.exe`（NSIS 安装向导） |
| 产物体积 | 单文件绿色版 **< 20MB**（自有 exe 11.06MB） | zip ≈147.6MB / portable ≈96.5MB / setup ≈107.3MB（Chromium 载荷） |

**配置怎么给**：

- `config_json`：直接粘贴单行 JSON。JSON 标准不支持注释，**粘贴时请去掉注释**。
- `config_url`：填一个公开可访问、返回该 JSON 的 URL（可指向仓库内 `.json` 的 raw 链接），
  或**仓库内 `.json` 的相对路径**（相对仓库根，如 `webview-app/config.example.json`）。
  「想一键生成某个固定应用」就把 `config_url` 固定指向仓库里那份 `.json`。

> `config_json` 与 `config_url` 都填时，**以 `config_json` 为准**。

⚠️ **别把 JSON 内容填进 `config_url`**：两个输入框在 Actions 表单里挨着、都叫「配置…」，粘错位置
不会有任何提示。2026-10-28 真实踩过：Android job 崩在 `urllib.error.URLError: unknown url type:
{     "app_url`，栈里全是 urllib，看不出是填错了框。现在解析器会：
① 见 `config_url` 以 `{` / `[` 开头 ⇒ **按 `config_json` 处理**并打 `::warning::`（本次照常出包）；
② 无 scheme 且不是存在的文件 ⇒ 报「既不是 http(s) 地址，也不是存在的文件路径」并指出解析后的绝对路径；
③ URL 拉取失败（私有仓库 / 拼错 / 超时）⇒ 报 `::error::` + 原因，不再抛裸栈。

### 7.2 本地打包（`scripts/pack-local.mjs`）

不经过 GitHub Actions，在本机按同一份 JSON 出包。

⚠️ 这里有一个**刻意的取舍**：本脚本是 `.github/scripts/parse-packaging-config.py` 的 **Node 复刻**，
而**不是复用**它。理由是 Python **不是**「拿着这个仓库就一定有」的依赖 —— 2026-09-24 实测：
Windows 上 PATH 里的 `python` 来自会话注入（`~/.workbuddy/binaries/python/…`），系统里既没有
`py.exe` launcher 也没有任何 Python 安装 ⇒ 出了那个会话就 `command not found`。
而打 Electron 包**必然已有 node**（`electron-builder` 本身就是 node 程序，
`pnpm run sidecar/build/stage` 也全是 node 脚本）。

⇒ 代价是解析逻辑**有两份实现**，因此配了**两条护栏**（都已接进 `.github/workflows/ci.yml`
的 `config-contract` 作业）：

| 命令 | 作用 | 需要 Python |
|---|---|---|
| `node scripts/pack-local.mjs --selftest` | 契约自测（字段/默认值/废弃字段报错/类型拒绝/近似名建议） | 否 |
| `node scripts/pack-local.mjs --parity` | 与 Python 解析器**逐项比对**：退出码 / `::warning::` 序列 / 错误文案 / `config.json` 字节 | **是**（缺失时明确报「跳过」，不假装通过） |

**⚠️ 改任何一侧的解析语义，都必须同步另一侧，并跑 `--parity`。** 它比对的是 43 个 payload
（含全部错误分支与边界），任一项不同即失败。

```bash
# 先看将执行什么命令（不动任何文件）
node scripts/pack-local.mjs --config tests/test1.json --target electron-all --dry-run

# Electron 绿色版（zip + single-file portable exe）
node scripts/pack-local.mjs --config tests/test1.json --target electron-all

# Electron Windows 安装版（NSIS setup exe；与绿色版分开跑，理由见下）
node scripts/pack-local.mjs --config tests/test1.json --target electron-nsis

# Tauri Windows 安装版 / 单文件版（需先 cargo install tauri-cli --version "^2"）
node scripts/pack-local.mjs --config tests/test1.json --target tauri-msi
node scripts/pack-local.mjs --config tests/test1.json --target tauri-portable

# 两条护栏
node scripts/pack-local.mjs --selftest
node scripts/pack-local.mjs --parity
```

要求 **Node ≥ 18**（用到内置 `fetch`），**零第三方依赖**。

`--config` / `--json` / `--url` 三选一；`--target` ∈
`electron-{zip,portable,nsis,all}` / `tauri-{msi,portable,all}`。

> ⚠️ **`electron-nsis` 刻意不并入 `electron-all`**：打安装版必须带
> `-c.extraMetadata.distribution=nsis` 标记（写进 app.asar 内 package.json，运行时据此
> 强制使用系统默认数据目录 `%APPDATA%`，忽略 `data_dir`）；若与 zip/portable 同次构建，
> 绿色产物会被一起误标成安装版。三种形态都要时，绿色版与安装版分别跑一次。

**⚠️⚠️ 本地行为一律由 JSON 决定 —— 不允许有「JSON 之外还得有人再做一步」的隐式前提。**
这条踩过两次，都已修（本地判据与 CI 逐字同源）：

| 事项 | 判据（**只看 JSON**） | CI 里的同一条 | 曾经的错法 |
|---|---|---|---|
| 自定义图标 | `icon_url` **非空** | `if [ -z "$ICON_URL" ] … exit 0`，否则下载 + 应用 | 本地额外要求 `--icon` 开关 ⇒ 同一份 JSON 在 CI 带图标、在本地不带 |
| 产物输出目录 | 不需要人参与 | CI 工作区是一次性的，`electron-app/release/` 由 electron-builder.yml 指定 | 让人**手工删掉**输出目录 |

- `icon_url` 非空时会下载 PNG 并应用：Electron 侧**同时**覆盖 `webview-app/icons/icon.png`
  （托盘图标走 `extraResources`，只设 `-c.win.icon` 对托盘无效），Tauri 侧跑 `cargo tauri icon`
  重新生成整套图标。要**刻意**跳过用 `--no-icon`（逃逸口，不是默认路径）。
- 输出目录：本地打包的**交付产物一律落到仓库根 `tests/` 下** —— 那是根 `AGENTS.md` §4.3 约定的本地测试
  产物目录，根 `.gitignore` 已**逐条锚定**忽略 `/tests/pack/`、`/tests/json/`（⚠️ **不是** `/tests/` 整目录，
  往 `tests/` 下写其它一次性文件不会被自动忽略），**不会进版本库**；CI 不受影响（工作区一次性，
  仍走各自默认路径）。两壳默认**分子目录**（绿色版都叫 `<app_name>.exe`，混放会互相覆盖）：
  - **Electron → `tests/pack/electron/`**：win-unpacked/ 整树、zip/portable 与 NSIS setup exe（单次约 150MB）
    由 electron-builder 直接输出到这里；CI 里仍走 `electron-builder.yml` 指定的 `electron-app/release/`。
    （在 `electron-app/` 下直接跑 `pnpm run dist:installer` 是不经本脚本的另一条手工入口，
    其输出仍重定向到 `tests/pack/`。）
    脚本**不自己清空**输出目录，先让 electron-builder 按常规流程清；**只有它因「删不掉」而失败时**，
    脚本才自动换 `tests/pack/electron-local-<时间戳>/` 重试一次（全新目录没东西可清 ⇒ 必然能出包）。
    ⚠️ 不要改成「脚本先自己清一遍」：本机的删除有配额，清一次上千个文件会把配额烧光，害得
    electron-builder 连自己的中间产物都删不掉 ⇒「产物已出、构建却报失败」（2026-09-24 实测）。
  - **Tauri → `tests/pack/tauri/`**：Tauri 无法配置 cargo 的输出目录，脚本在构建成功后**归集**：
    单文件绿色版由 `target/release/web2app.exe`（cargo 增量编译产物，**复制不搬走**）复制为
    `<app_name>.exe`；`bundle/msi/*.msi` 与 `bundle/nsis/*` 安装包（`tauri.conf.json` 的
    `bundle.targets` 同时含两种）**移动**到该目录。默认目录每次构建整目录重建（清掉升版前的旧安装包）；
    自定义 `--out` 目录则只覆盖同名文件、不清空。
  - 可用 `--out <DIR>` 覆盖；相对路径以**各自壳工程目录**为基准（Electron 锚定 `electron-app/`、
    Tauri 锚定 `webview-app/`），在根 tests/ 下换目录写 `--out ../tests/<名字>`，绝对路径原样使用。

**为什么两壳的本地步骤不一样**——配置在哪一刻被读，决定本地要做什么：

| 壳 | 配置被读的时刻 | 本地要做的 | 对应本地命令 |
|---|---|---|---|
| Tauri | **编译期**（`option_env!` → 二进制常量） | 在 `cargo tauri build` **之前**把环境变量设好 | `cargo tauri build` |
| Electron | **打包期**（读 `config.json` → 进 `app.asar`） | 先落一份**规范化**的 `config.json` | `pnpm run dist`（sidecar → tsc → stage → prune → electron-builder） |

> ⚠️ Electron 侧**三条出包入口的步骤必须一致**：① `electron-app/package.json` 的 `pack` / `dist*`
> （sidecar → build → stage → **prune** → builder）；② 本地打包脚本的 `packlib/driver-electron.mjs`
> （同序，另加出包后的 `check-asar-config.cjs` 校验）；③ `.github/workflows/electron-build-custom.yml`
> 自己拼的那一段（go 组合出包，不调 `pnpm run dist`）。`prune` 漏了不会让构建失败，只是把
> `out/main/probe*`（约 2300 行探针）与 `tabs-probe-preload.js` 静默打进 `app.asar` —— 由护栏报红。
> （2026-11-07 加 prune 时只改了①，②③ 漏到 2026-11-14 才发现：本地实测报红、CI 侧为同型缺陷一并补上；
> 现由 `electron-app/test/probe-isolation.test.ts` 分别钉住三条入口的顺序。）

**⚠️ 「写 env 文件」那条路的三个坑**（Node 版完全不走这条路 ⇒ 天然不存在；手工用解析器的
`--env-out` 或读 CI 的 `$GITHUB_ENV` 时会踩）：

1. **不要 `source` 解析器写出的 env 文件。** Windows 上 `--env-out` 落盘是 **CRLF**
   （解析器里 `open(path, "a", encoding="utf-8")` 按 `os.linesep` 把 `\n` 翻成 `\r\n`）⇒
   `source` 后每个值尾部粘一个 `\r`，`APP_URL` 直接变成带 `\r` 的地址；
   `PROXY_BYPASS=localhost;127.0.0.1;<-loopback>` 含 `;`（bash 当命令分隔符拆断）；
   `public_key` 是多行 PEM 时写的是 **GitHub heredoc**（`KEY<<EOF…EOF`，bash 不认）。
   ⇒ Node 版把 `env` 对象**直接传给子进程**，既不落也不读 env 文件。
2. **`--env-out` 不传时解析器静默跳过**（`main()` 里是 `if args.env_out:`）——
   本地忘传就「解析成功但一个变量都没设」。
3. **`--env-out` 是 append 模式**（`open(path, "a")`）⇒ 反复跑会累积、新值盖不住旧值。

**⚠️ 本地打包会改写文件，脚本一律备份 + `finally` 还原**（`--keep-config` 可保留）：

| 文件 | 为什么被改写 | 是否纳管 |
|---|---|---|
| `webview-app/tauri.conf.json` | `app_name` → `productName`（安装包/快捷方式/安装目录名）+ `version` → `version`（产物版本，默认 0.0.1）+ 固定 `mainBinaryName` | **tracked** |
| `webview-app/icons/*` | `icon_url` 非空时 `cargo tauri icon` 重新生成整套图标（Electron 侧同步覆盖其中 `icon.png` 供托盘用） | **tracked** |
| `electron-app/config.json` | 落规范化配置 | 未纳管，但通常是开发者本地调试那一份 ⇒ **同样还原** |

> CI 不还原是因为工作区一次性；本地会脏工作区 / 覆盖本地调试配置。

**本地做不了 Android**：`ring` 的 build script 需要 `aarch64-linux-android-clang`（NDK），
脚本会明确拒绝而不是产半成品 ⇒ Android 只能走 CI。

### 7.3 `release.yml`（Publish Release 触发，打 tag 不触发）

> 触发条件（2026-09-27 订正）：workflow 监听 `release.types:[published]` —— 必须在
> GitHub 的 Release 页**发布一个 Release**；只 `git push tag` 不会触发。

配置来自**仓库变量 / Secrets**，字段名与 JSON 不同：

| JSON 字段 | 仓库变量 / Secret |
|---|---|
| `app_url` | `APP_URL`（Secret 优先，回落 Variable） |
| `app_name` | `APP_NAME` |
| `title` | **`TITLE`**（旧名 `APP_TITLE` / `WINDOW_TITLE` 仅作回落） |
| `version` | **暂不支持**：Release 路径按 git tag 发版，Tauri 版本取自 Release/tag，本字段不生效（自定义构建 workflow 才消费 `VERSION`） |
| `extra` | `EXTRA` |
| `icon_url` | `ICON_URL` |
| `public_key` | `PUBLIC_KEY`（Secret 优先） |
| `resolve_secret` | `RESOLVE_SECRET`（Secret 优先） |
| `proxy_enabled` / `proxy_http` / `proxy_https` / `proxy_bypass` | 同名大写 |
| `data_dir` / `tabs_enabled` / `mobile_bar` / `debug` | 同名大写（`DEBUG` 未配置 = 关闭） |
| `android_*`（4 个签名字段） | `ANDROID_KEYSTORE_BASE64` / `ANDROID_KEY_ALIAS` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_PASSWORD` |
| `android_permissions` | `ANDROID_PERMISSIONS`（紧凑 JSON 数组字符串，未配置 = `'[]'` 零权限，见 §3.9） |

> ⚠️ `EXTRA` 与 `ICON_URL` 历史上在 `release.yml` 里**缺失**，等于 Release 路径下
> `window.web2appExtra` 恒为 `{}`、且不能用自定义图标。现已补齐（两条 job 都有）。
>
> ⚠️ **`release.yml` 的 `DATA_DIR` 默认是「空串」（= 系统默认目录），与 JSON 侧的默认 `"data"` 不同。**
> 这是有意的：`release.yml` 产出的是 MSI 安装版，装进 `Program Files` 后 exe 同级不可写，
> 系统默认目录对它才是最稳的默认值。要让它也「跟着程序走」，设仓库变量 `DATA_DIR=data`。
> ⚠️ 该行**不能**写成 `vars.DATA_DIR || 'data'`：`||` 会把「已配置但为空」也替换成 `data`，
> 于是仓库变量里再也表达不出「用系统默认目录」这个取值。

---
