/**
 * 页面 User-Agent 合成（单一真源）。
 *
 * Electron 默认 UA 会把 `package.json` 的 `<name>/<version>` 插在
 * `(KHTML, like Gecko)` 之后、`Chrome/…` 之前，形如：
 *
 *   … AppleWebKit/537.36 (KHTML, like Gecko) web2app-electron/0.0.1 Chrome/… Electron/… Safari/537.36
 *
 * 站点做 UA 嗅探时，这段「标准格式之外的前缀」常被当成未知浏览器，兼容性反而比
 * 不带它更差。本壳统一改成把自身标识挪到**末尾**、名字固定 `web2app`：
 *
 *   … AppleWebKit/537.36 (KHTML, like Gecko) Chrome/… Electron/… web2app/<版本>
 *
 * 版本只带产物版本（`app.getVersion()`；打包期由 electron-builder 的
 * `-c.extraMetadata.version` 覆盖成 config.json 的 `version`）。
 *
 * ⚠️ 平台段（`(Windows NT 10.0; Win64; x64)` / `(Macintosh; Intel Mac OS X …)` /
 *    `(X11; Linux x86_64)` …）**一律从 Electron 默认 UA 里原样保留**，本模块不写死、
 *    不自己维护「平台 → 平台段」映射：换 Mac / Linux 或 arm64 时 Chromium 自己给的就是对的，
 *    这里一个字都不用改。
 * ⚠️ 本模块零 Electron 依赖（默认 UA 与版本由调用方传入），`node:test` 才能直接导入。
 */
const GECKO = '(KHTML, like Gecko) '

/**
 * 把 Electron 默认 UA 改写成「平台段原样 + Chrome/… Electron/… web2app/<版本>」。
 *
 * @param defaultUa Electron 的默认 UA（即赋值前的 `app.userAgentFallback`）
 * @param appVersion 产物版本（`app.getVersion()`），形如 `0.0.1`
 * @returns 注入给页面的 UA；`defaultUa` 不是预期形态时原样返回（宁可不改，也不产出残缺 UA）
 */
export function buildUserAgent(defaultUa: string, appVersion: string): string {
  const at = defaultUa.indexOf(GECKO)
  // 形态不认识（上游改了 UA 格式）⇒ 不动，避免拼出比默认值更差的 UA。
  if (at < 0) return defaultUa
  const head = defaultUa.slice(0, at + GECKO.length)
  let tail = defaultUa.slice(at + GECKO.length)
  // 去掉 Electron 追加的 `<name>/<version>` 令牌：Chromium 原生 UA 从 `Chrome/` 开始。
  const chromeAt = tail.indexOf('Chrome/')
  if (chromeAt > 0) tail = tail.slice(chromeAt)
  // 去掉 Chromium 原生的 Safari 尾缀（产品要求的形态里不带）。
  tail = tail.replace(/\s+Safari\/\S+$/, '')
  return `${head}${tail} web2app/${appVersion}`
}
