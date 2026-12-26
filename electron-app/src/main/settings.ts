/**
 * 运行期配置文档（`settings.json`）—— 与 Tauri 版（`webview-app/src/store.rs`）**共用同一份契约**。
 *
 * 这是全应用**唯一**的一份持久化 JSON：设置字段平铺在顶层，窗口几何在 `window` 段。
 *
 * ```json
 * {
 *   "wake_hotkey": { "ctrl": false, "alt": true, "shift": false, "key": "Digit4" },
 *   "tray_enabled": true,
 *   "minimize_on_close": false,
 *   "float_enabled": false,
 *   "theme": "system",
 *   "password_save_enabled": true,
 *   "window": { "x": 100, "y": 200, "width": 1100, "height": 650, "maximized": false },
 *   "float_window": { "x": 12, "y": 240, "width": 84, "height": 84, "edge": "left" }
 * }
 * ```
 *
 * 契约四要素（改动任何一项都等于破坏双壳兼容，见 docs/electron-plan.md §3）：
 *   1. **字段名与嵌套结构**：`{ wake_hotkey: { ctrl, alt, shift, key }, tray_enabled,
 *      minimize_on_close, float_enabled, theme, password_save_enabled }`；
 *      `key` 是 JS `KeyboardEvent.code`（`"Digit4"` / `"F1"` / `"KeyA"`）。
 *   2. **文件路径**：`<data_dir>\settings.json` —— **与 Tauri 版同一个规则、同一个位置**
 *      （`portable.ts` 已按 `config.json` 的 `data_dir` 解析出 `dataDir`，这里只拼文件名；
 *      Tauri 侧对应 `webview-app/src/config.rs::store_dir`）。默认 `data_dir = "data"`
 *      ⇒ `<exe 同级>\data\settings.json`：设置与 cookie / 缓存 / 日志**一起**跟着程序走。
 *      ⚠️ `data_dir = ""`（系统默认目录）时两壳的「系统默认」不是同一个磁盘位置
 *      （Tauri `%LOCALAPPDATA%` / Electron `%APPDATA%`，见 `docs/packaging-config.md` §4.3 要点 4）
 *      ⇒ 该模式下这个文件各自落在自己那份数据目录里，属数据目录既有的、已文档化的差异。
 *   3. **默认值**：不设唤醒快捷键、不启用托盘、关闭即退出、不启用悬浮窗、
 *      `theme = "system"`；**网页登录密码保存默认开启**（`password_save_enabled = true`，
 *      2026-12-25：旧版 `settings.json` 缺该字段时必须按开启解析，不影响已有安装）。
 *   4. **键序**：设置六键在前、`window`、`float_window` 在后（与 serde 的字段序一致），
 *      两壳写出来的字节形态必须一样（`writeDocument()` 统一规范化）。
 *
 * **2026-09-23 合并**：此前窗口几何单独占一个 `window-state.json`。现在只剩这一个文件，
 * 旧的 `window-state.json` **不再读也不再写**（已确认不做迁移）—— 升级后窗口会回一次
 * 默认尺寸/位置，那个文件就此成为死文件，可手工删除。
 *
 * ⚠️⚠️ 合并后的唯一真风险是**两段互相覆盖**：写入方有三个（设置窗保存 / 窗口关闭时记几何 /
 * 悬浮球几何落盘），从前各写各的文件天然隔离，现在共用一个文件。所以三个写入方**都必须**走
 * [`updateDocument`] 这条「读盘 → 只替换自己那一段 → 写回」的唯一路径
 * —— 拿内存里的整份文档直接 `writeFileSync` 会在「挪了下窗口 + 改了设置」同时发生时
 * 静默吃掉其中一方。（`window-state.ts` 的文件头正是用这个理由论证过「不该合并」；
 * 既然合并了，就用读-改-写把风险挡掉，并由探针钉住。）
 *
 * ⚠️⚠️ **落点 = 数据目录**（2026-09-23 使用者指出）：此前这个小 JSON 刻意留在
 * `%APPDATA%\<app_name>\`（「与旧版同路径」），结果是选了绿色版（`data_dir = "data"`）后
 * cookie / 缓存 / 日志都跟着 exe 走，**唯独设置文件留在系统盘** —— 同一套「程序的数据」里
 * 唯一不听话的一项。现在写入位置一律是 `<dataDir>\settings.json`，与 `data_dir` 字段
 * （`docs/packaging-config.md` §4.3）完全一致。
 * ⚠️ 旧位置（`%APPDATA%\<app_name>\settings.json`）保留为**读取候选**（升级兼容）：新位置还没有
 *    文件时读它、第一次写盘就落到新位置，此后旧文件是死文件。读取顺序由 [`storeLocation`]
 *    统一给出，**读也用它、写只用主位置** —— 否则「用旧文件的值算出来的新文档」会写到新位置、
 *    而旧文件被绕过，用户看到的是设置被重置。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { sanitizeDirName, toStr } from './util'
// Hotkey 类型 / accelerator 互转 / 文案规则归 hotkey.ts；本文件只负责文档持久化与宽容解析。
import { DEFAULT_HOTKEY, type Hotkey } from './hotkey'

export const SETTINGS_FILE = 'settings.json'

/** 文档里「窗口几何」那一段的键名（Tauri 侧 `store.rs` 的 `window` 字段）。 */
const WINDOW_KEY = 'window'
/** 文档里「悬浮小窗几何」那一段的键名（Tauri 侧 `store.rs` 的 `float_window` 字段）。 */
export const FLOAT_WINDOW_KEY = 'float_window'

/** 窗口主题偏好（与 Rust `model.rs::ThemeMode` 逐字一致：小写字符串）。 */
export type ThemeMode = 'system' | 'light' | 'dark'

export interface Settings {
  /** 显示 / 隐藏主窗口的全局快捷键 */
  wake_hotkey: Hotkey
  /** 是否显示系统托盘图标 */
  tray_enabled: boolean
  /** 点关闭按钮时隐藏到托盘（需同时启用托盘，否则关闭即退出） */
  minimize_on_close: boolean
  /** 是否创建桌面悬浮小窗（仅 Windows 生效，其他平台持久化但无行为） */
  float_enabled: boolean
  /** 窗口主题：跟随系统（默认）/ 强制浅色 / 强制深色 */
  theme: ThemeMode
  /** 是否保存网页登录账号密码（默认开启；关闭后不再保存新密码，已保存的仍自动填充） */
  password_save_enabled: boolean
}

/** 与 `settings.rs::Settings::default()` 逐字段一致。 */
export const DEFAULT_SETTINGS: Settings = {
  wake_hotkey: { ...DEFAULT_HOTKEY },
  tray_enabled: false,
  minimize_on_close: false,
  float_enabled: false,
  theme: 'system',
  password_save_enabled: true,
}

/**
 * 一个「落在磁盘上的 JSON 小文件」的读写位置。
 *
 * 之所以把「读多个候选、写单个位置」做成显式结构：两个壳并行期间，
 * 文件可能出现在旧版目录、也可能被用户放进绿色目录，靠隐式约定迟早出错。
 */
export interface StoreLocation {
  /** 读取顺序，先命中者生效 */
  read: string[]
  /** 写入位置 */
  write: string
}

export interface StoreLocationOptions {
  /** 数据目录（`data_dir` 解析结果：exe 同级 `data\`、绝对路径、或系统默认程序目录） */
  dataDir: string
  /** `app.getPath('appData')`，即 `%APPDATA%` —— **只用来拼旧位置**（读取候选） */
  appDataDir: string
  /** config.json 的 app_name（会做 Windows 目录名清洗） */
  appName: string
  /** 文件名，如 `settings.json` */
  file: string
}

/**
 * 解析存储位置。
 *
 * 写入：**一律** `<dataDir>\<file>`（= `data_dir` 字段解析出来的数据目录，与 Tauri 版同位置）。
 * 读取：`<dataDir>\<file>` → `%APPDATA%\<app_name>\<file>`（旧位置，升级兼容），先命中者生效。
 *
 * ⚠️⚠️ 写位置只有一个，读位置有两个 —— 这是有意的：写要「搬家搬到位」（数据跟着程序走），
 * 读要「别把老用户的设置弄丢」。⚠️ 但**读-改-写的「读」必须走同一份候选**
 * （[`readRawForUpdate`]），否则升级后第一次保存会用「新位置（空）算出来的文档」
 * 覆盖掉旧位置里的设置与几何。
 */
export function storeLocation(opts: StoreLocationOptions): StoreLocation {
  const legacy = join(opts.appDataDir, sanitizeDirName(opts.appName), opts.file)
  const main = join(opts.dataDir, opts.file)

  // 系统默认模式下两者可能是同一个目录（Android 之外，Electron 的 dataDir 恒为具体目录，
  // 这里只是防御性地去重，避免 read 列表里出现同一个路径两次）。
  if (main === legacy) return { read: [main], write: main }

  return { read: [main, legacy], write: main }
}

/** 空串 / 非字符串按默认值处理；宽容解析（上游模板里布尔值是字符串）。 */
function toBool(v: unknown, dflt: boolean): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === '') return dflt
    return s === 'true' || s === '1' || s === 'yes' || s === 'on'
  }
  return dflt
}

/** 解析 hotkey。缺字段按 false / 空串补齐，非法类型不抛错。 */
export function parseHotkey(v: unknown): Hotkey {
  if (!v || typeof v !== 'object') return { ...DEFAULT_HOTKEY }
  const o = v as Record<string, unknown>
  return {
    ctrl: toBool(o.ctrl, false),
    alt: toBool(o.alt, false),
    shift: toBool(o.shift, false),
    key: toStr(o.key).trim(),
  }
}

/** 解析主题偏好：只认 `system` / `light` / `dark`，其余（含缺省）一律回 `system`。 */
export function parseTheme(v: unknown): ThemeMode {
  if (typeof v !== 'string') return DEFAULT_SETTINGS.theme
  const s = v.trim().toLowerCase()
  return s === 'light' || s === 'dark' || s === 'system' ? s : DEFAULT_SETTINGS.theme
}

export function parseSettings(v: unknown): Settings {
  if (!v || typeof v !== 'object') return { ...DEFAULT_SETTINGS, wake_hotkey: { ...DEFAULT_HOTKEY } }
  const o = v as Record<string, unknown>
  return {
    wake_hotkey: parseHotkey(o.wake_hotkey),
    tray_enabled: toBool(o.tray_enabled, DEFAULT_SETTINGS.tray_enabled),
    minimize_on_close: toBool(o.minimize_on_close, DEFAULT_SETTINGS.minimize_on_close),
    float_enabled: toBool(o.float_enabled, DEFAULT_SETTINGS.float_enabled),
    theme: parseTheme(o.theme),
    // ⚠️ 旧版 settings.json 没有该字段 ⇒ 必须按默认值 true 解析（已有安装升级后仍保存密码）
    password_save_enabled: toBool(o.password_save_enabled, DEFAULT_SETTINGS.password_save_enabled),
  }
}

/**
 * 设置页入参收敛（2026-11-07，架构审查 H-2）。
 *
 * 与 [`parseSettings`] 的区别只在「缺省字段怎么办」：
 *   - `parseSettings` 是**读盘**语义，缺字段 → 默认值（文件被手改坏时的兜底）；
 *   - 这里是**界面提交**语义，缺字段 → 沿用 `current`（当前内存态）。
 *
 * ⚠️ 为什么必须沿用而不是重置：设置窗的兜底页（`FALLBACK_HTML`）只渲染三个开关、
 *    只提交这三个字段；若把「没提交的 `wake_hotkey`」当成空值，用户只改一次托盘开关点保存，
 *    已配置的唤醒快捷键就会被静默清空并落盘。正常设置页提交整份 `Settings`，
 *    两种形态共用这一条入口。
 *
 * 显式提交但类型不对的字段仍按严格语义收敛（布尔只认 `true`，字符串 trim）——
 * 与旧实现一致，不放大对「页面传怪值」的容忍度。
 */
export function mergeIncomingSettings(v: unknown, current: Settings): Settings {
  if (!v || typeof v !== 'object') return { ...current }
  const o = v as Record<string, unknown>
  const bool = (x: unknown, fallback: boolean): boolean => (x === undefined ? fallback : x === true)
  const hkOf = (x: unknown, fallback: Hotkey): Hotkey => {
    // 缺省 / 结构不对一律沿用当前值；结构对但字段缺失的，逐字段沿用。
    if (!x || typeof x !== 'object') return fallback
    const h = x as Record<string, unknown>
    return {
      ctrl: bool(h.ctrl, fallback.ctrl),
      alt: bool(h.alt, fallback.alt),
      shift: bool(h.shift, fallback.shift),
      key: h.key === undefined ? fallback.key : toStr(h.key).trim(),
    }
  }
  const themeOf = (x: unknown, fallback: ThemeMode): ThemeMode => {
    if (x === undefined) return fallback
    return x === 'light' || x === 'dark' || x === 'system' ? x : fallback
  }
  return {
    wake_hotkey: hkOf(o.wake_hotkey, current.wake_hotkey),
    tray_enabled: bool(o.tray_enabled, current.tray_enabled),
    minimize_on_close: bool(o.minimize_on_close, current.minimize_on_close),
    float_enabled: bool(o.float_enabled, current.float_enabled),
    theme: themeOf(o.theme, current.theme),
    // 兜底设置页不提交该字段 ⇒ 沿用当前值（旧配置读出来是 true），不得被重置
    password_save_enabled: bool(o.password_save_enabled, current.password_save_enabled),
  }
}

export interface LoadedSettings {
  settings: Settings
  /** 实际命中的文件；都没有时为 null（用默认值） */
  source: string | null
  /** 非致命提示，用于启动日志 */
  warnings: string[]
}

export interface LoadedDocument extends LoadedSettings {
  /**
   * `window` 段的原始值（没写过时为 undefined）。
   * ⚠️ 刻意保持 `unknown`：语义解释是 `window-state.ts` 的事（`parseWindowState` 宽容解析），
   * 这里只负责「原样取出来 / 原样写回去」，免得两个模块各有一份几何校验。
   */
  window: unknown
  /**
   * `float_window` 段的原始值（没写过时为 undefined）。语义解释归 `float-window.ts`
   * （`parseFloatGeometry`），这里同样只做「原样取出 / 原样写回」。
   */
  floatWindow: unknown
}

function defaultDoc(): { settings: Settings; window: undefined; floatWindow: undefined } {
  return {
    settings: { ...DEFAULT_SETTINGS, wake_hotkey: { ...DEFAULT_HOTKEY } },
    window: undefined,
    floatWindow: undefined,
  }
}

/**
 * 读整份文档（设置 + `window` 段）。文件不存在 / 不是合法 JSON 都回落到默认值，**绝不抛错**。
 *
 * 理由：文档里只有 3 个开关和一段几何，为了它让应用起不来是完全错误的取舍；
 * 而 Tauri 侧（`store::load`）同样是「解析失败即默认值」。
 */
export function loadDocument(loc: StoreLocation): LoadedDocument {
  const warnings: string[] = []
  for (const p of loc.read) {
    let text: string
    try {
      text = readFileSync(p, 'utf8')
    } catch {
      continue // 不存在（或读不动）→ 试下一个候选
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (e) {
      // 存在但坏了：明确记一条警告再用默认值，而不是静默换文件 ——
      // 「设置莫名其妙回到默认」是最难查的一类反馈。
      warnings.push(`配置文件解析失败，已改用默认值：${p}（${(e as Error).message}）`)
      return { ...defaultDoc(), source: p, warnings }
    }
    const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    // ⚠️ 三段各自独立解释：`window` / `float_window` 段坏掉（比如手改成字符串）不该把四个
    //    开关一起打回默认；反之亦然 —— 这是 `parseSettings` / `parseWindowState` /
    //    `parseFloatGeometry` 各自宽容解析的意义。
    return {
      settings: parseSettings(parsed),
      window: o[WINDOW_KEY],
      floatWindow: o[FLOAT_WINDOW_KEY],
      source: p,
      warnings,
    }
  }
  return { ...defaultDoc(), source: null, warnings }
}

/** 只要设置那一段（探针 / 启动日志用得最多）。 */
export function loadSettings(loc: StoreLocation): LoadedSettings {
  const { settings, source, warnings } = loadDocument(loc)
  return { settings, source, warnings }
}

/**
 * 读**写入用**的那份文档原文：按 `loc.read` 的顺序取第一份**存在**的文件。
 *
 * ⚠️⚠️ 必须是「第一份存在的候选」而不是「写入位置」，也不能只认写入位置：
 * 升级到「落点 = 数据目录」之后，用户的老设置还在 `%APPDATA%\<app_name>\` 里，
 * 写入位置此时**还不存在**。若这里读的是写入位置，第一次保存就会拿着空文档去算新内容
 * ⇒ 用户勾过的托盘开关、`window` 段几何一并归零（表现为「升级后设置被重置」）。
 * 文件不存在 / 坏 JSON 一律给空对象：坏的那份马上就会被整份覆盖成规范形态。
 */
export function readRawForUpdate(loc: StoreLocation): Record<string, unknown> {
  for (const p of loc.read) {
    if (existsSync(p)) return readRawDocument(p)
  }
  return {}
}

/** 读某一份文件的原文（不存在 / 坏 JSON → 空对象，绝不抛错）。 */
function readRawDocument(path: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * 写整份文档。返回实际写入路径；写失败时抛出（调用方负责转成给用户看的错误）。
 *
 * ⚠️ 键序固定为「设置五键 → window → float_window」，与 Tauri 侧 `store.rs` 的 `DocOut`
 *    字段序一致；格式对齐 `serde_json::to_string_pretty`（2 空格缩进），让两个壳写出来的
 *    文件在 diff / 人工查看时长得一样 —— 否则「同一个文件两版写出来的东西不同」会被当成
 *    bug 排查。
 * ⚠️ 传入的 `window` / `float_window` 原样写回（不在这里校验），`undefined` / `null`
 *    时不写这一段。
 */
export function writeDocument(
  loc: StoreLocation,
  doc: { settings: Settings; window?: unknown; float_window?: unknown }
): string {
  // parseSettings 顺带做规范化：缺字段补默认、布尔写成字符串这类脏值也一并纠正。
  const out: Record<string, unknown> = { ...parseSettings(doc.settings) }
  if (doc.window !== undefined && doc.window !== null) out[WINDOW_KEY] = doc.window
  if (doc.float_window !== undefined && doc.float_window !== null) {
    out[FLOAT_WINDOW_KEY] = doc.float_window
  }
  mkdirSync(dirname(loc.write), { recursive: true })
  // **原子替换**：先写同目录临时文件（flush 落盘）再 rename（Windows 上
  // libuv 用 MOVEFILE_REPLACE_EXISTING，目标存在也能整体替换）。直接覆盖写的风险是
  // 写一半进程被杀 / 断电，留下截断的 settings.json —— 下次启动整份解析失败，设置全丢。
  // 临时文件必须与目标同目录：跨卷 rename 会退化成非原子的复制+删除。
  const tmp = `${loc.write}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, JSON.stringify(out, null, 2), { encoding: 'utf8', flush: true })
    renameSync(tmp, loc.write)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return loc.write
}

/**
 * 读-改-写的**唯一**入口：读盘 → 只替换 `patch` 里出现的段 → 写回。
 *
 * `patch` 里**出现**的键（含显式 `undefined`）表示「这一段要改」，缺省的键原样保留
 * （`window` / `float_window` 保持 `unknown` 原样透传，语义解释归各自的模块）。
 * 三个写入方（[`saveSettings`] / `window-state.ts::saveWindowState` /
 * `float-window.ts::persistFloatWinGeometry`）都收敛到这里，各自只替换自己那一段，
 * 「挪窗口 + 改设置」同时发生时谁也不会吃掉谁。
 * ⚠️ 「读」走 [`readRawForUpdate`]（候选顺序，主位置优先）而不是写入位置：
 * 落点刚搬到数据目录时，写入位置还没有文件，老设置还在旧位置 —— 见那里的说明。
 */
export function updateDocument(
  loc: StoreLocation,
  patch: { settings?: Settings; window?: unknown; float_window?: unknown }
): string {
  const cur = readRawForUpdate(loc)
  return writeDocument(loc, {
    settings: patch.settings ?? parseSettings(cur),
    window: 'window' in patch ? patch.window : cur[WINDOW_KEY],
    float_window: 'float_window' in patch ? patch.float_window : cur[FLOAT_WINDOW_KEY],
  })
}

/**
 * 保存设置。返回实际写入路径；写失败时抛出。
 *
 * 只替换设置段；两段几何经 [`updateDocument`] 原样保留（整体覆盖会把「挪窗口」
 * 那一方刚写进去的几何抹掉 —— 这正是当初分成两个文件的理由；既然合并了，
 * 就必须在这里把风险挡掉）。`window-state.ts` 的 `saveWindowState` 同理。
 */
export function saveSettings(loc: StoreLocation, s: Settings): string {
  return updateDocument(loc, { settings: s })
}
