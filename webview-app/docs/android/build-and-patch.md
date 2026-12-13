# Android 专项 · 构建步骤与补丁链契约

> 分册 · 上级索引 [Android 专项](../android.md)（**章节号沿用原编号，未重排**）

---

## 构建步骤（一次性准备 + 构建）

```bash
# 1) 安装 Tauri CLI
cargo install tauri-cli --version "^2"

# 2) 初始化安卓工程（仅首次；生成 gen/android 与 Kotlin 胶水）
#    ⚠️ gen/ 已被 .gitignore 忽略，**不要提交**（CI 每次 `cargo tauri android init --ci` 现生成）
cargo tauri android init

# 3) 构建 APK（调试/直接安装）
#    ⚠️ tauri-cli 的 --target 只接受**架构名**（aarch64/armv7/i686/x86_64），
#       不是 rustup 的完整三元组 aarch64-linux-android —— 写成后者会直接报错。
cargo tauri android build --target aarch64 --apk
# 若需上架 Play Store 的 AAB，去掉 --apk 即可
```

> 本地首次构建前需跑一次 `cargo tauri android init`。该目录已被 `.gitignore` 忽略，**无需提交**；
> `release.yml` 的 Android 任务会在 CI 里用 `cargo tauri android init --ci` 现生成。

### 环境要求（Android）

- JDK 17
- Android SDK + NDK。**平台、build-tools 与 NDK 版本都不要写死**：
  Tauri 模板随 tauri-cli 前移（Tauri 2.12 起 `compileSdk = 37`，且不再指定 `buildToolsVersion`），
  CI 由 `.github/scripts/install-android-sdk.sh` 读模板实际值、再从仓库里真实存在的包名中挑
  （注意 Android 16 起平台包带次版本号：`platforms;android-37.0` 而非 `android-37`，且 37.x 只在 canary 通道）；
  ⚠️ 模板要的平台在仓库里**不存在**时，该脚本会回落最高可用平台并改写 gradle（尽力而为，会打
  `::warning::`）—— 要让它硬失败，调用点设 `ANDROID_SDK_STRICT=1`。
  NDK 版本由 `.github/scripts/install-android-ndk.sh` **单一真源**（三个 workflow 共用，不再各写死一遍）。
- 已执行过 `cargo tauri android init`（见上）

## 共享补丁脚本与补丁链契约

安卓工程（`gen/android`）的所有改写都由 `.github/scripts/` 下的**共享脚本**完成，两个打包
workflow 只调用它们，不各自内联（避免漂移）：

| 脚本 | 职责 |
|---|---|
| `prepare-android-conf.py` | init 前写 version / productName / identifier |
| `apply-android-labels.py` | 应用名 |
| `prepare-wry-kotlin.py` | **补丁链前置**：复刻 wry build.rs 预生成 9 个 Kotlin 模板到 `generated/`，否则补丁跑在 build.rs 生成之前必 FileNotFoundError |
| `inject-gradle-patch-task.py` | 往 `app/build.gradle.kts` 注入 `patchWry<变体>` Exec 任务链：wry build.rs 在 Rust 编译期覆盖 generated/ 后、Kotlin 编译前重放 extras → schemes → fullscreen；Gradle 9 内置 Exec + configuration-cache 安全，按 rustBuild/compile 同名变体配对 |
| `patch-android-insets.py` | 系统栏 insets |
| `set-android-apk-name.py` | APK 文件名 |
| `patch-android-back.py` | 返回键守卫 |
| `patch-android-download.py` | 下载接管 + Manifest 权限 |
| `patch-android-extras.py` | 更多面板 JS 原生桥 + 主框架密钥轮换 |
| `patch-android-schemes.py` | 外部 scheme 外跳 |
| `patch-android-fullscreen.py` | H5 视频全屏：整体替换 wry 0.57 空实现的 onShow/onHide（上游实现后**自动退场**，不再报错） |
| `patch-android-permissions.py` | 恒需权限（`INTERNET` / `ACCESS_NETWORK_STATE`，缺失才补、与打包配置无关）+ 按打包字段 `android_permissions` 按需声明相机/麦克风/定位 |
| `install-android-ndk.sh` | NDK 版本单一真源 |

> **改动边界**：哪些能改、哪些只能改一次、哪些该用自身代码实现 —— 见
> [`docs/android-packaging-freeze.md`](../../../docs/android-packaging-freeze.md)（三层模型 +
> 产品输入面白名单 + 升级免疫机制 + L2 迁移路线）。本表只回答"哪个脚本干什么"。
>
> **升级时默认不用改脚本**：补丁锚点只认平台 override 签名（不认方法体原文）；锚点真没了
> 就降级跳过（`::warning::` + exit 0，见 `android_gen.py` 的 `GUARDED_SCRIPTS`），
> 上游自己实现了就自动退场（如 fullscreen）。想让漂移变门禁：`W2A_ANDROID_PATCH_STRICT=1`。
> 证据：`python3 tests/android-template-rehearsal/rehearse.py --drill`。

⚠️ **补丁执行顺序以两份打包 workflow 的步骤为准**（workflow 是唯一权威，本文不再复述顺序，
避免第二个真源）：`build-custom.yml` 与 `release.yml` 必须**同序**，顺序错位会让 Kotlin 模板 /
`override` 的叠加关系静默错乱。当前顺序是 prepare-wry-kotlin + gradle 任务注入（前置）→
insets → back → download → extras → schemes → fullscreen → permissions；
构建期 gradle 再按 rustBuild<变体> → patchWry<变体>Step0..2 → compile<变体>Kotlin
重放 extras → schemes → fullscreen（MainActivity 系补丁不被 build.rs 覆盖，只打一次；
根因与排障见 `docs/changes/2026-10-15.md`）。
download 复用 back 新建的 `onWebViewCreate` override 只插一行；extras 排在 download
调用之后，改 client 的 onPageFinished，与改 shouldOverride 的 schemes 互不耦合；
fullscreen/permissions 详见 `docs/android-improvements.md` #5/#6/#21。
⚠️ permissions 脚本**不是「空数组就整步跳过」**：`ACCESS_NETWORK_STATE` 是 hickory 经 JNI 读
系统 DNS 的前置权限，恒声明（2026-11-19 缺它 ⇒ 启动期「解析目标地址失败」整页失败）。
工程根解析走 `android_gen.py`（CI 的 cwd 是 `webview-app/`，故首选 `gen/android`）。

⚠️ **「脚本有没有被接线」由目录派生，不靠名单**（`contract_tests/android_pipeline_contract.rs` ⑧）：
管线脚本 = `.github/scripts/*.py` 里引用 `android_gen` 或文件名以 `patch-android-` 开头者
（`android_gen.py` 自身除外）；每个都必须被**两份** workflow 真实调用（`echo "::error::…"`
文案行不算），workflow 也不得调用目录里不存在的脚本，且两份 workflow 的调用顺序必须互相一致。
CI 的 `--selftest` 循环同样按目录发现（只跑声明了 `--selftest` 的脚本，且发现结果非空 ⇒ 空集不许假绿）。

⚠️ **注入进 `build.gradle.kts` 的 Kotlin 片段必须能通过脚本编译**（它只在 gradle **配置期**才被编译，
本地 `--selftest` 跑不出来——2026-11-01 就是这个盲区炸的，见 `docs/changes/2026-11-01.md`）：
在脚本作用域里 `java` 是 Gradle 生成的**类型安全访问器**（`JavaPluginExtension`）而**不是包名**
⇒ 禁写 `java.io.File(...)` / `java.nio.*` / `java.util.*`（会得到 `Unresolved reference 'io'`），
派生路径一律用 `File#resolve`（`org.gradle.*` 不受影响，`kotlin.io` 等走隐式导入的也没事）。

⚠️ **注入块里的仓库路径不许「数层数」**（同日第二轮，同一条根因的第二种形态）：
`rootProject.projectDir` 是 `<repo>/webview-app/gen/android`，到仓库根是**三级**；早期写
`parentFile.parentFile`（只上两级）⇒ 得到 `webview-app/.github/scripts`。而 Exec 的 `workingDir`
只在**执行期**校验 ⇒ 配置期照样"成功"、白等 5 分钟 Rust 编译才报
`Working directory ... does not exist`（且日志里看不出是路径算错）。
⇒ 规则：从 `projectDir` 逐级向上找第一个含 `patch-android-extras.py` 的 `.github/scripts` →
再用「注入时固化的绝对路径」兜底 → 两者皆无则在**配置期**抛 `GradleException`。
CI 侧另有「校验注入结果」步骤用同款规则**独立复算**一遍（两 workflow 逐字相同）。

⚠️ **注入的 Kotlin 片段还要做「形参 ↔ 实参」类型核对**（同日第五轮）：wry 0.57 的
`shouldOverrideUrlLoading(view, request: WebResourceRequest)` 第二参**不是** `Uri`，
而 `patch-android-schemes.py` 的辅助方法形参是 `uri: Uri` ⇒ 守卫必须传 `request.url`，
直接传 `request` 会得到 `e: RustWebViewClient.kt:115:47 Argument type mismatch`。
字符串拼接式注入不经过类型检查，**selftest 断言若照抄实现就永远绿** ⇒
每个带辅助方法的补丁都要有一条「形参类型 ↔ 实参文本」核对（见
`patch-android-schemes.py::_assert_helper_call_types`）。离线复现：`rehearse.py` 产物的行号与
CI 报错行号一致。
