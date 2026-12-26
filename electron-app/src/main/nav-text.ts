/**
 * 导航相关文本 / 判定的小工具（零 Electron 依赖，2026-11-07 架构审查 M-4）。
 *
 * 「无法打开 …（desc，code）」这条文案此前在 `index.ts` 与 `tab-spawn.ts` 各写一份，
 * 改一处漏一处时用户看到的提示就会分叉；内置页判定同理（单窗口只认 `splash:`，
 * 而 wry 在 Windows/Android 会把启动页改写成 `https://splash.localhost/`）。
 */

/**
 * 加载失败的统一文案（单窗口与页签共用，改文案只改这里）。
 *
 * `debug=false`（打包默认）只给最终用户可执行的结论 —— 完整 URL 与 Chromium 的
 * net error code（`ERR_CONNECTION_REFUSED，-102`）属诊断：屏幕上帮不上用户，还会把
 * 内部入口（`127.0.0.1:<port>`、上游主机名）暴露出去。`debug=true` 时保持原样。
 */
export function navFailText(url: string, desc: string, code: number, debug = false): string {
  if (debug) return `无法打开 ${url}（${desc}，${code}）`
  return '页面无法打开，请检查网络连接后重试。'
}

/**
 * 内置启动页判定：原生 `splash://` scheme，与 wry 在 Windows/Android 改写后的
 * `https://splash.localhost/` 两形态都要认（与 `webview-app/src/titlebar.js`
 * 的 isBuiltinUrl 逐字对齐）。
 */
export function isSplashUrl(url: string): boolean {
  return /^splash:/i.test(url) || /^https?:\/\/splash\.localhost(?:[/?#]|$)/i.test(url)
}

/**
 * 内部页面判定（不该被当成用户可访问的目标地址）：启动页 + `about:` / `chrome:` / `devtools:`
 * + 本应用自己的 `settings:` / `shell:` / `floaticon:`。用于「新窗口请求一律拒绝」这类闸门 ——
 * 这些地址没有可独立显示的实体页（与 `preload.ts::isInternalPage` 的 scheme 表保持一致）。
 */
export function isInternalUrl(url: string): boolean {
  if (!url) return true
  return isSplashUrl(url) || /^(about|chrome|devtools|settings|shell|floaticon):/i.test(url)
}

/**
 * 外部协议 scheme 判定（DEBUG 诊断用，2026-12-25）：返回「不是本壳自己消费的协议」
 * —— 如 `webclientprintvi:` / `mailto:` / `ms-settings:`；本壳 / Chromium 自己的协议
 * （http(s) / file / data / blob / javascript / about / chrome / devtools / 四个内部页）
 * 返回 `null`，非法或空 URL 也返回 `null`。
 *
 * 为什么单独抽出来：ERP 打印插件 WebClientPrint 6 的 `getPrinters()` 用
 * `<a href="webclientprintvi:…">` 合成点击拉起本机 `wcpp.exe`，这条导航不经过
 * `window.open`、壳里没有任何钩子，DEBUG 日志默认对它一无所知（详见 nav-diagnostics.ts）。
 */
export function externalSchemeOf(url: string): string | null {
  if (!url) return null
  let scheme: string
  try {
    scheme = new URL(url).protocol
  } catch {
    return null
  }
  if (/^(https?|file|data|blob|javascript):$/i.test(scheme)) return null
  return isInternalUrl(url) ? null : scheme
}
