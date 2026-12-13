# 打包配置 JSON 契约 · 校验、报错与配置落点

> 分册 · 上级索引 [打包配置 JSON 契约](../packaging-config.md)（**章节号沿用原编号，未重排**）

---

## 5. 校验与报错行为

解析器（打包期）与 `config.ts`（运行期）**逐条对齐**，任何一边放宽都会让
「CI 通过、双击却起不来」或反过来。

| 情况 | 行为 |
|---|---|
| 未知字段 | **硬失败**，附近似名建议（`proxy_enable` → 是否想写 `proxy_enabled`？） |
| `window_title` / `data_dir_default` | **硬失败**，提示改用 `title` / `data_dir`，并把新旧值对应关系讲清楚 |
| 布尔写成字符串 | **硬失败**，给出正确/错误写法对照 |
| `version` 不是字符串（数字 / bool 等） | **硬失败**（JSON 数字会先被字符串化成 `"1"`，再按格式错拦下） |
| `version` 不符合 `^\d+\.\d+\.\d+$` | **硬失败**：拒绝 v 前缀、第四段、预发布标签（`-beta`）、少于三段 |
| `version` 主次 > 255 或补丁 > 65535 | **硬失败**（超出 Windows MSI / VERSIONINFO 取值范围） |
| `debug` 为 `true` | **不打 warning**，但要清楚：产物会在用户数据目录里留下 `logs\`（§3.5/§3.7）。发布前确认这是有意为之 |
| `data_dir` 不是字符串 | **硬失败**（`true` 若被宽容地转成字符串，会静默建出一个名叫 `True` 的目录） |
| `data_dir` 含 NUL | **硬失败** |
| `data_dir` 含 `<>"\|?*` | warning（Windows 上建目录会失败，届时自动回退系统默认目录） |
| `app_url` 数组但无 `public_key` | **硬失败** |
| `app_url` 空数组 / 空串 | **硬失败** |
| `app_url` 以 `[` 开头但不是合法数组 | **硬失败** |
| `app_url` 不以 `http(s)://` 开头 | warning（本地夹具可能用别的 scheme） |
| `app_url` 是「JSON 数组文本」写法 | warning（建议改真数组） |
| `icon_url` 非 http(s) | warning（打包时下载失败会回落默认图标） |
| `resolve_secret` 未配置 | ⚠️ **仅当 `app_url` 是域名数组**才 warning（共享默认密钥，安全门槛较低）；单 URL 字符串模式只打一行说明、**不告警**——该模式运行期不解密 TXT，`SECRET` 没有任何调用点 |
| **Android**：`app_url` 单 URL 内嵌 `user:pass@` 且 `proxy_enabled=false` | **硬失败**（仅 CI android job 传 `--target android` 时校验）：Android 壳没有 Basic 鉴权钩子，该组合真机必 401；报错给出「开代理 / 删凭据」两种修法。Windows 直连有 WebView2 鉴权钩子，不受此限 |
| **Android**：域名数组 + `proxy_enabled=false` | **不告警**（2026-11-14 起）：密文打包期解不开，真实地址运行时才存在 ⇒ 无从判断，无条件告警等于在**每个默认组合**的 Android 构建里刷噪声（注解变背景墙，真问题被淹没）。目标站需要 Basic Auth 时必须配 `proxy_enabled: true`——Android 壳没有鉴权钩子，只有本地反向代理能注入 `Authorization` |
| `android_*` 出现在 Electron 侧 | 忽略并提示（同一份契约，本壳不实现） |
| 字段值为 `null` | 视为**用默认值** |

> **为什么未知字段要硬失败？** 手误与"字段不生效"在宽容模式下表现完全一样。
> 硬失败 + 近似名建议是唯一能让手误在打包时就现形的做法。

**自测与门禁**：解析器内置契约自测，CI 的 **`config-contract` 作业**（`ci.yml`）里会跑，防止契约悄悄漂移。
该作业同时做另外两件同样只能靠 CI 兜住的事 —— 静态检查所有 workflow 的 YAML 与内联 `python`/`bash` 语法
（这类错「只在 CI 上才炸」，本地不跑就等于没有护栏），以及**逐个校验仓库内仍纳管的配置样例**
（`webview-app/config.example.json` 与 `electron-app/config.example.json` 是否符合契约，
曾停留在字符串布尔，靠这一步在提交时就现形）。

```bash
python3 .github/scripts/parse-packaging-config.py --selftest
python3 .github/scripts/parse-packaging-config.py --print-contract-keys   # 打印字段名，供模板断言
python3 .github/scripts/check-workflows.py                                # workflow YAML + 内联脚本语法 + .github/scripts/*.sh
```

---

## 6. 配置存在哪里（为什么写不进 exe 同级）

| 壳 | 位置 | 可读性 |
|---|---|---|
| Tauri | 值已编进 `web2app.exe`（常量），交付物里**没有配置文件** | 需反编译才可见 |
| Electron | `app.asar` 内的 `out/config.json` | **不可直接读改**；解开 asar 才能看到 |

**Electron 侧为什么不再把 `config.json` 放在 exe 同级？**

早期实现用 electron-builder 的 `extraFiles` 把配置放在 exe 旁边，结果是**任何拿到包的人
都能直接改地址**（记事本打开改成自己的站，再发给别人）——配置就失去了意义。
现在配置随 asar 进包，改动必须重新打包。

> 实现要点：`src/main/index.ts` 里 `configRoot()` 指向 `app.getAppPath()/out`（打包态 = asar 内）；
> 开发态回落到项目根，方便本地调试。
>
> ⚠️ **护栏**：`electron-build-custom.yml` 出包后跑 `scripts/check-asar-config.cjs`，
> 断言 `out/config.json` **确实在 `app.asar` 内**。这条防的是**静默失败**——配置没进包时
> electron-builder 照样出包、双击照样打开，只是静默退回内置默认地址，构建日志全绿。
>
> **sidecar 是否随包也由同一份配置决定**：`electron-builder.yml` 的 `afterPack`
> （`scripts/after-pack.cjs`）按运行期同一判据 `navigate.ts::needsSidecar` 决定保留 / 删除
> `resources/sidecar/w2a-proxy.exe` —— `proxy_enabled=false` 且 `app_url` 是**字符串**时删掉
> （该进程在这种配置下一次都不会被启动）；**`app_url` 是域名数组时必须保留**（DNS TXT +
> Ed25519 验签 + AES-GCM 解密只有 Rust 侧实现）。出包后 `check-asar-config.cjs` 做**双向**断言：
> 该有却没有、不该有却还在都红灯。

---
