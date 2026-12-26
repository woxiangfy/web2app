/*
 * 页内查找条（Ctrl+F）—— 双壳共用的单一真源。
 *
 * 注入方式：
 *   · Tauri：`initialization_script(include_str!("findbar.js"))`（主窗 / tab 窗 / 拖出窗），
 *     document-start 在主世界执行，且 WebView2 会注入到**所有 frame**；
 *   · Electron：preload 经 bootstrap（单窗口）/ `w2a:findbar-src`（页签）取到源码后
 *     `webFrame.executeJavaScript` 在主世界执行；内容窗口开启
 *     `nodeIntegrationInSubFrames` 让 preload 也进子框架（子框架分支只注入本脚本）。
 *     注入清单见 `scripts/staged-inject.cjs`。
 *
 * 为什么不用原生 API：Tauri（WebView2）与 Electron 都没有可直接复用的「查找条 UI」；
 * 两边共用这一份脚本才能保证按键、计数、高亮、翻页行为完全一致。
 *
 * 实现要点：
 *   · 顶层框架（`window.self === window.top`）= 控制器：持有查找条 UI 与键盘监听。
 *   · 子框架（iframe）= 工作节点：不建 UI、不挂任何窗口桥，只响应直接父框架的 postMessage
 *     （`q` 查询 / `s` 选中 / 向上回 `r` 计数、`v` 请求把所在 iframe 滚进视口、`o` 上报
 *     子框架内按下的 Ctrl+F、`h` worker 就绪上报）。每个节点同时把 `q` / `s` 转发给自己的
 *     直接子框架，`r` / `v` 逐级上抛，因此任意嵌套层级的同源 / 跨源 iframe 都能查到。
 *   · 覆盖真实站点常见形态：iframe 与正文都可能位于**开放 shadow root**（Web Components /
 *     Lit）内 —— iframe 收集与文本收集都递归进入开放 shadow root；`about:blank` 帧
 *     （Electron preload 不注入）由主进程在子框架加载完成 / 用户按 Ctrl+F 时补注入，worker
 *     按 documentElement 身份识别 `document.open()` 重写并重挂监听；晚于搜索才就绪的
 *     iframe 通过 `h`（hello）让父框架补发当前查询。
 *   · 键盘监听挂在 window 捕获阶段，并 `stopImmediatePropagation()`：页面自己的 Ctrl+F
 *     处理器（编辑器 / 站点搜索）不能抢在壳前面；子框架内按 Ctrl+F 也会转给顶层打开面板。
 *   · 高亮走 CSS Custom Highlight API（`CSS.highlights` + `::highlight()`，Chromium 105+）。
 *     不改动页面 DOM（不插 `<mark>`，避免把 React / Vue 的节点树撑爆）；每个 frame 的
 *     高亮都登记在**该 frame 自己的 document** 上。
 *   · 不支持 Highlight API 的极老内核退化为 `window.find()`（`searchInFrames=true` 本身
 *     就会搜子框架；无总计数，仅逐次定位）。
 *   · UI 挂在 Shadow DOM 里并使用 `all: initial`，不受页面 CSS 污染；深浅色跟随
 *     `prefers-color-scheme`（两壳的窗口主题覆写会作用到它上面）。
 *   · 调试/自动化入口：`window.__web2appFind`（open / close / search，仅顶层框架）。
 */
(function () {
  'use strict';

  var HL_ALL = 'web2app-find-all';
  var HL_CUR = 'web2app-find-current';
  var MAX_MATCHES = 5000;
  var HOST_ID = '__web2app_findbar__';
  /** 框架间协议命名空间（只在同一标签页的父子 frame 之间投递；不承载任何敏感数据）。 */
  var NS = '__web2app_find_v1__';

  var SKIP_TAGS = {
    SCRIPT: 1,
    STYLE: 1,
    NOSCRIPT: 1,
    TEXTAREA: 1,
    SELECT: 1,
    OPTION: 1,
    IFRAME: 1,
    FRAME: 1,
    CANVAS: 1,
    TITLE: 1,
  };

  // 顶层框架才有的状态：子框架模式下 host 恒为 null（collectTextNodes / 高亮都不排除任何宿主）。
  var host = null;
  var highlightStylesInstalled = false;
  var highlightSupported = !!(
    window.CSS &&
    window.CSS.highlights &&
    typeof window.Highlight === 'function'
  );

  // =========================================================================
  // 双模式共用：高亮样式 / 文本节点收集 / 搜索 / 视口定位
  // =========================================================================

  // 高亮样式（document 级 adoptedStyleSheets；CSP style-src 不拦 CSSOM 构造的样式表）
  function installHighlightStyles() {
    if (highlightStylesInstalled || !highlightSupported) return;
    highlightStylesInstalled = true;
    var css =
      '::highlight(' + HL_ALL + '){background-color:rgba(255,214,0,.45);color:inherit;}' +
      '::highlight(' + HL_CUR + '){background-color:#ff9632;color:#111;}' +
      '@media (prefers-color-scheme: dark){' +
      '::highlight(' + HL_ALL + '){background-color:rgba(255,214,0,.32);}' +
      '::highlight(' + HL_CUR + '){background-color:#ff9632;color:#111;}' +
      '}';
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      var cur = document.adoptedStyleSheets || [];
      document.adoptedStyleSheets = cur.concat([sheet]);
    } catch (e) {
      // 退路：普通 <style>（某些受限环境可能被页面 CSP 拦截，失败不影响查找）。
      try {
        var st = document.createElement('style');
        st.textContent = css;
        (document.head || document.documentElement).appendChild(st);
      } catch (e2) {
        /* 忽略：无高亮但仍可定位 */
      }
    }
  }

  function clearHighlights() {
    if (!highlightSupported) return;
    try {
      window.CSS.highlights.delete(HL_ALL);
      window.CSS.highlights.delete(HL_CUR);
    } catch (e) {
      /* 忽略 */
    }
  }

  function applyHighlights(list, currentIdx) {
    if (!highlightSupported) return;
    installHighlightStyles();
    try {
      var all = new window.Highlight();
      var cur = new window.Highlight();
      for (var i = 0; i < list.length; i++) {
        if (i === currentIdx) cur.add(list[i]);
        else all.add(list[i]);
      }
      window.CSS.highlights.set(HL_ALL, all);
      window.CSS.highlights.set(HL_CUR, cur);
    } catch (e) {
      /* 忽略：高亮失败不影响计数与定位 */
    }
  }

  /** 文本节点是否参与查找（跳过查找条自身、脚本 / 表单等不可见语义标签、`[hidden]` 子树）。 */
  function acceptTextNode(node) {
    var text = node.nodeValue;
    if (!text || !text.length) return false;
    var p = node.parentNode;
    if (!p || (p.nodeType !== 1 && p.nodeType !== 11)) return false;
    if (p.nodeType === 1) {
      if (host && (p === host || (host.contains && host.contains(p)))) return false;
      if (SKIP_TAGS[p.tagName]) return false;
      // 被 hidden 隐藏的子树不参与查找（CSS display:none 的常见形态）
      if (p.closest && p.closest('[hidden]')) return false;
    }
    return true;
  }

  /**
   * 收集参与查找的文本节点（文档顺序）。
   *
   * 手动 DFS 而不是 `createTreeWalker`：TreeWalker 不会进入 **shadow root**，而用
   * Web Components（Lit 等）的页面会把正文渲染在 shadow DOM 里 —— 那样整页/整个 iframe
   * 的可见文字都会搜不到。这里对每个元素顺带进入它的**开放** shadow root（闭 root 不可达）。
   * 跳过 `SKIP_TAGS` 子树与 `[hidden]` 子树（与旧 TreeWalker 的 acceptNode 判据等价）。
   */
  function collectTextNodes() {
    var out = [];
    var body = document.body;
    if (!body) return out;
    var stack = [body];
    while (stack.length) {
      var node = stack.pop();
      if (node.nodeType === 3) {
        if (acceptTextNode(node)) out.push(node);
        continue;
      }
      var sr = null;
      if (node.nodeType === 1) {
        if (host && (node === host || (host.contains && host.contains(node)))) continue;
        if (SKIP_TAGS[node.tagName]) continue;
        try {
          if (node.hasAttribute && node.hasAttribute('hidden')) continue;
        } catch (e) {
          /* 忽略 */
        }
        try {
          sr = node.shadowRoot;
        } catch (e2) {
          sr = null;
        }
      }
      // 逆序入栈保证按文档顺序出栈；有 shadow root 时其内容先于（通常只是 slot 的）light 子节点
      var kids = node.childNodes;
      if (kids) {
        for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
      if (sr) {
        var sk = sr.childNodes;
        for (var j = sk.length - 1; j >= 0; j--) stack.push(sk[j]);
      }
    }
    return out;
  }

  /** 在当前文档里搜 `query`，返回所有命中 Range（与高亮 / 选中逻辑解耦）。 */
  function searchDocument(query) {
    var out = [];
    var needle = String(query || '').toLowerCase();
    if (!needle) return out;
    var nodes = collectTextNodes();
    outer: for (var n = 0; n < nodes.length; n++) {
      var node = nodes[n];
      var text = node.nodeValue || '';
      var lower = text.toLowerCase();
      var from = 0;
      while (from <= lower.length - needle.length) {
        var at = lower.indexOf(needle, from);
        if (at < 0) break;
        try {
          var range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          out.push(range);
        } catch (e) {
          /* 节点在遍历期间被改写：跳过 */
        }
        if (out.length >= MAX_MATCHES) break outer;
        from = at + Math.max(1, needle.length);
      }
    }
    return out;
  }

  /**
   * 收集本页所有 iframe / frame 元素，**包含开放 shadow root 里的**。
   *
   * `querySelectorAll` 不穿透 shadow 边界；用 Web Components（Lit 等）的页面可能把 iframe
   * 放进 shadow DOM，只查 light DOM 会完全看不见它（命中数为 0）。闭 shadow root 从页面
   * 脚本无法访问，属于已知不可达边界。
   */
  function frameElements() {
    var out = [];
    collectFrameElements(document, out);
    return out;
  }

  function collectFrameElements(root, out) {
    if (!root) return;
    var all;
    try {
      all = root.querySelectorAll('*');
    } catch (e) {
      return;
    }
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var tag = el.tagName;
      if (tag === 'IFRAME' || tag === 'FRAME') out.push(el);
      var sr = null;
      try {
        sr = el.shadowRoot;
      } catch (e2) {
        sr = null;
      }
      if (sr) collectFrameElements(sr, out);
    }
  }

  /** 直接子框架窗口（按 DOM 顺序；`iframe` / `frame` 都算，含开放 shadow root 内的）。 */
  function childWindows() {
    var els = frameElements();
    var out = [];
    for (var i = 0; i < els.length; i++) {
      var w = null;
      try {
        w = els[i].contentWindow;
      } catch (e) {
        w = null;
      }
      if (w) out.push(w);
    }
    return out;
  }

  function isChildWindow(win) {
    if (!win) return false;
    var els = frameElements();
    for (var i = 0; i < els.length; i++) {
      var cw = null;
      try {
        cw = els[i].contentWindow;
      } catch (e) {
        cw = null;
      }
      if (cw === win) return true;
    }
    return false;
  }

  function childFrameElement(win) {
    var els = frameElements();
    for (var i = 0; i < els.length; i++) {
      var cw = null;
      try {
        cw = els[i].contentWindow;
      } catch (e) {
        cw = null;
      }
      if (cw === win) return els[i];
    }
    return null;
  }

  function postTo(win, msg) {
    try {
      win.postMessage(msg, '*');
    } catch (e) {
      /* 目标已销毁 / 不可达：忽略 */
    }
  }

  /** 把命中节点滚进本 frame 视口；已经可见就不动（避免无谓跳动）。 */
  function revealMatch(list, idx) {
    var r = list[idx];
    if (!r) return;
    var rect;
    try {
      rect = r.getBoundingClientRect();
    } catch (e) {
      return;
    }
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var topLimit = 0;
    if (host) {
      try {
        topLimit = host.getBoundingClientRect().bottom + 8;
      } catch (e) {
        topLimit = 0;
      }
    }
    if (rect.top >= topLimit && rect.bottom <= vh - 16 && rect.left >= 0 && rect.right <= vw) return;
    var node = r.startContainer;
    var target = node && node.nodeType === 1 ? node : node && node.parentElement;
    if (target && target.scrollIntoView) {
      try {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
      } catch (e) {
        try {
          target.scrollIntoView();
        } catch (e2) {
          /* 忽略 */
        }
      }
    }
  }

  /** 父框架把命中的子 iframe 滚进自己的视口（已经完整可见就不动）。 */
  function scrollFrameIntoView(el) {
    if (!el) return;
    try {
      var r = el.getBoundingClientRect();
      var vw = window.innerWidth || document.documentElement.clientWidth || 0;
      var vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw) {
        return;
      }
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch (e) {
      try {
        el.scrollIntoView();
      } catch (e2) {
        /* 忽略 */
      }
    }
  }

  function isFindShortcut(e) {
    if (e.altKey || e.shiftKey) return false;
    if (!(e.ctrlKey || e.metaKey)) return false;
    return e.key === 'f' || e.key === 'F' || e.code === 'KeyF';
  }

  /**
   * PDF 查看器帧（Electron 内置扩展 chrome-extension://mhjfb… 及它内嵌的 PDF 文档帧）：
   * 不装 worker。2026-12-25 实测（Electron 45.3.2 / Chromium 156）：这类 MimeHandlerView 帧里
   * 只要 `window.parent.postMessage(...)` 一次，主进程就判为 bad IPC 并**终止整个渲染进程**
   *（`content\browser\bad_message.cc: Terminating renderer for bad IPC message, reason 319`）
   * ⇒ 点打印后 PDF 预览页签整页灰白、无控制台报错、标题也不变成文件名。PDF 文档本来也没有
   * 可用 DOM 文本可搜，直接跳过，不影响普通 iframe。
   *
   * 判据（任一命中即排除）：
   *   · 自身是扩展协议（PDF 查看器的 chrome-extension 帧）；
   *   · 文档类型是 application/pdf（PDF 主文档）；
   *   · 祖先源里有扩展（PDF 查看器内嵌的 PDF 子框架自身仍是 http，只有跨源安全的
   *     `location.ancestorOrigins` 看得到外层的 chrome-extension 源）。
   * 取不到就按普通 iframe 处理（宁可多装一次也不误伤正常 iframe）。
   */
  function isFindbarExcludedFrame() {
    try {
      var p = location.protocol;
      if (p === 'chrome-extension:' || p === 'moz-extension:' || p === 'safari-web-extension:') {
        return true;
      }
      if (document.contentType === 'application/pdf') return true;
      var anc = location.ancestorOrigins;
      if (anc && anc.length) {
        for (var i = 0; i < anc.length; i++) {
          if (/^(chrome-extension|moz-extension|safari-web-extension):\/\//.test(String(anc[i]))) {
            return true;
          }
        }
      }
    } catch (e) {
      /* 取不到就按普通 iframe：不改行为 */
    }
    return false;
  }

  // =========================================================================
  // 子框架模式：只做工作节点（无 UI / 无键盘面板 / 不暴露窗口能力）
  // =========================================================================
  if (window.self !== window.top) {
    if (isFindbarExcludedFrame()) return;
    installFrameWorker();
    return;
  }

  // =========================================================================
  // 顶层框架模式：查找条 UI + 本页搜索 + 子框架协调
  // =========================================================================
  // 顶层只装一次（同一 document 重复注入是 no-op；导航会换 window 重新执行脚本）。
  if (window.__web2appFindInstalled) return;
  window.__web2appFindInstalled = true;

  var open = false;
  var root = null;
  var input = null;
  var countEl = null;
  var matches = [];
  var current = -1;
  var lastQuery = '';
  var savedFocus = null;
  /** 直接子框架 WindowProxy → 该子树命中数（按当前 searchId 有效）。 */
  var frameCounts = new Map();
  var activeChild = null;
  var searchId = 0;
  var settled = false;
  var settleTimer = null;

  // -------------------------------------------------------------------------
  // 查找条 UI
  // -------------------------------------------------------------------------
  var BAR_CSS =
    ':host{all:initial}' +
    '.w2f-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;background:#fff;color:#1f2937;' +
    'border:1px solid #c9cdd4;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.18);' +
    'font:13px/1.2 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}' +
    '.w2f-input{width:200px;box-sizing:border-box;padding:4px 6px;border:1px solid #c9cdd4;border-radius:5px;' +
    'font:inherit;color:inherit;background:#fff;outline:none}' +
    '.w2f-input:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.2)}' +
    '.w2f-input.w2f-empty{border-color:#dc2626}' +
    '.w2f-count{min-width:46px;text-align:center;color:#6b7280;font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.w2f-btn{all:unset;box-sizing:border-box;width:24px;height:24px;display:inline-flex;align-items:center;' +
    'justify-content:center;border-radius:5px;cursor:pointer;color:#4b5563;font:14px/1 system-ui,sans-serif;' +
    'user-select:none;-webkit-user-select:none}' +
    '.w2f-btn:hover{background:#ebedf0;color:#1f2937}' +
    '@media (prefers-color-scheme: dark){' +
    '.w2f-bar{background:#23272f;color:#e6ebf2;border-color:#3f4652;box-shadow:0 6px 22px rgba(0,0,0,.5)}' +
    '.w2f-input{background:#181b21;color:#e6ebf2;border-color:#3f4652}' +
    '.w2f-input:focus{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,.25)}' +
    '.w2f-count{color:#9aa3af}' +
    '.w2f-btn{color:#b8c0cc}.w2f-btn:hover{background:#343a44;color:#fff}' +
    '}';

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function ensureBar() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    // 顶栏存在时让出 38px 自绘标题栏；页签模式的标签栏在壳窗口里，内容页顶部无遮挡。
    var hasTitlebar = !!document.getElementById('__web2app_titlebar__');
    host.style.cssText =
      'all:initial;position:fixed;top:' +
      (hasTitlebar ? 46 : 10) +
      'px;right:14px;z-index:2147483647;display:block;';
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

    var style = document.createElement('style');
    style.textContent = BAR_CSS;
    root.appendChild(style);

    var bar = el('div', 'w2f-bar');
    input = el('input', 'w2f-input');
    input.type = 'text';
    input.setAttribute('placeholder', '在页面中查找');
    input.setAttribute('aria-label', '在页面中查找');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('autocomplete', 'off');
    input.addEventListener('input', function () {
      runSearch();
    });
    countEl = el('span', 'w2f-count', '');
    var prevBtn = el('button', 'w2f-btn', '↑');
    prevBtn.type = 'button';
    prevBtn.title = '上一个 (Shift+Enter)';
    prevBtn.setAttribute('aria-label', '上一个');
    prevBtn.addEventListener('click', function () {
      step(-1);
    });
    var nextBtn = el('button', 'w2f-btn', '↓');
    nextBtn.type = 'button';
    nextBtn.title = '下一个 (Enter)';
    nextBtn.setAttribute('aria-label', '下一个');
    nextBtn.addEventListener('click', function () {
      step(1);
    });
    var closeBtn = el('button', 'w2f-btn', '✕');
    closeBtn.type = 'button';
    closeBtn.title = '关闭 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.addEventListener('click', function () {
      closeFind();
    });

    bar.appendChild(input);
    bar.appendChild(countEl);
    bar.appendChild(prevBtn);
    bar.appendChild(nextBtn);
    bar.appendChild(closeBtn);
    root.appendChild(bar);
    (document.body || document.documentElement).appendChild(host);
  }

  // -------------------------------------------------------------------------
  // 搜索协调（本页 + 子框架）
  // -------------------------------------------------------------------------
  function totalCount() {
    var t = matches.length;
    frameCounts.forEach(function (c) {
      t += c || 0;
    });
    return t;
  }

  function broadcastChildren(msg) {
    var kids = childWindows();
    for (var i = 0; i < kids.length; i++) postTo(kids[i], msg);
  }

  function clearSettleTimer() {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  }

  function resetLocalSearch() {
    current = -1;
    activeChild = null;
    matches = [];
    frameCounts = new Map();
    settled = false;
    clearSettleTimer();
    clearHighlights();
  }

  function updateCount() {
    if (!countEl) return;
    if (!lastQuery) {
      countEl.textContent = '';
      if (input) input.classList.remove('w2f-empty');
      return;
    }
    var total = totalCount();
    if (total > 0) {
      var cur = current >= 0 && current < total ? current : 0;
      countEl.textContent = cur + 1 + '/' + total;
      if (input) input.classList.remove('w2f-empty');
    } else {
      countEl.textContent = settled ? '无结果' : '…';
      if (input) input.classList.toggle('w2f-empty', settled);
    }
  }

  function fallbackFind(backwards) {
    try {
      // window.find(string, caseSensitive, backwards, wrapAround, wholeWord, searchInFrames, showDialog)
      return window.find(lastQuery, false, !!backwards, true, false, true, false);
    } catch (e) {
      return false;
    }
  }

  function selectCurrent(idx) {
    current = idx;
    activeChild = null;
    // 先清掉本页与所有子框架的「当前」高亮（保留全部命中的黄色底）
    if (matches.length) applyHighlights(matches, -1);
    else clearHighlights();
    broadcastChildren({ ns: NS, t: 's', id: searchId, idx: -1 });
    if (idx < 0) {
      updateCount();
      return;
    }
    if (idx < matches.length) {
      applyHighlights(matches, idx);
      revealMatch(matches, idx);
      updateCount();
      return;
    }
    var rem = idx - matches.length;
    var kids = childWindows();
    for (var i = 0; i < kids.length; i++) {
      var c = frameCounts.get(kids[i]) || 0;
      if (rem < c) {
        activeChild = kids[i];
        postTo(kids[i], { ns: NS, t: 's', id: searchId, idx: rem });
        break;
      }
      rem -= c;
    }
    updateCount();
  }

  function runSearch() {
    if (!input) return;
    var q = input.value || '';
    lastQuery = q;
    resetLocalSearch();
    var id = ++searchId;
    if (!q) {
      broadcastChildren({ ns: NS, t: 'q', id: id, q: '' });
      updateCount();
      return;
    }
    if (!highlightSupported) {
      var ok = fallbackFind(false);
      countEl.textContent = ok ? '已定位' : '无结果';
      return;
    }
    matches = searchDocument(q);
    if (matches.length) applyHighlights(matches, -1);
    // 同一份 id 广播给所有直接子框架；各节点自行转发到嵌套子框架并逐级回包
    broadcastChildren({ ns: NS, t: 'q', id: id, q: q });
    if (totalCount() > 0) {
      settled = true;
      selectCurrent(0);
    } else {
      updateCount();
      // 子框架回包是异步的：等一小段时间还没命中才显示「无结果」
      settleTimer = setTimeout(function () {
        settleTimer = null;
        if (id !== searchId) return;
        settled = true;
        updateCount();
      }, 200);
    }
  }

  function step(dir) {
    if (!lastQuery) return;
    if (!highlightSupported) {
      var ok = fallbackFind(dir < 0);
      countEl.textContent = ok ? '已定位' : '无结果';
      return;
    }
    var total = totalCount();
    if (!total) {
      // 打开后页面内容变了（SPA 渲染 / 子框架晚到）：重搜一次再决定
      runSearch();
      return;
    }
    var next;
    if (current < 0) next = dir > 0 ? 0 : total - 1;
    else next = (current + dir + total) % total;
    selectCurrent(next);
  }

  // 顶层接收子框架回包：h 子框架就绪 / r 计数 / v 请求把子 iframe 滚进视口 / o 子框架内按了 Ctrl+F
  window.addEventListener('message', function (ev) {
    var m = ev.data;
    if (!m || typeof m !== 'object' || m.ns !== NS) return;
    var src = ev.source;
    if (m.t === 'h') {
      // 子框架 worker 就绪（晚加载 / 导航到新文档 / about:blank 写入后补注入）：
      // 正在搜索就把当前查询补发给它，避免「先搜后加载」的 iframe 永远漏掉
      if (!isChildWindow(src)) return;
      if (open && lastQuery) postTo(src, { ns: NS, t: 'q', id: searchId, q: lastQuery });
      return;
    }
    if (m.t === 'r') {
      if (!open || m.id !== searchId) return;
      if (!isChildWindow(src)) return;
      var n = typeof m.count === 'number' && m.count > 0 ? m.count : 0;
      frameCounts.set(src, n);
      var total = totalCount();
      if (total > 0) {
        if (current < 0 || current >= total) current = 0;
        selectCurrent(current);
      } else {
        updateCount();
      }
      return;
    }
    if (m.t === 'v') {
      if (!open || m.id !== searchId) return;
      if (!activeChild || src !== activeChild) return;
      scrollFrameIntoView(childFrameElement(src));
      return;
    }
    if (m.t === 'o') {
      if (isChildWindow(src)) openFind();
    }
  });

  // -------------------------------------------------------------------------
  // 开 / 关
  // -------------------------------------------------------------------------
  function openFind() {
    var wasOpen = open;
    if (!wasOpen) {
      savedFocus = document.activeElement;
      ensureBar();
      open = true;
      var sel = '';
      try {
        sel = String(window.getSelection() || '');
      } catch (e) {
        sel = '';
      }
      if (input && !input.value && sel && sel.length <= 200 && sel.indexOf('\n') < 0) {
        input.value = sel;
      }
    }
    if (host) host.style.display = 'block';
    if (input) {
      try {
        input.focus();
        input.select();
      } catch (e) {
        /* 忽略 */
      }
      if (input.value) runSearch();
      else {
        lastQuery = '';
        resetLocalSearch();
        searchId++;
        broadcastChildren({ ns: NS, t: 'q', id: searchId, q: '' });
        updateCount();
      }
    }
  }

  function closeFind() {
    if (!open) return;
    open = false;
    resetLocalSearch();
    lastQuery = '';
    searchId++;
    broadcastChildren({ ns: NS, t: 'q', id: searchId, q: '' });
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    root = null;
    input = null;
    countEl = null;
    var f = savedFocus;
    savedFocus = null;
    if (f && f.isConnected && typeof f.focus === 'function') {
      try {
        f.focus({ preventScroll: true });
      } catch (e) {
        /* 忽略 */
      }
    }
  }

  // -------------------------------------------------------------------------
  // 键盘
  // -------------------------------------------------------------------------
  window.addEventListener(
    'keydown',
    function (e) {
      if (isFindShortcut(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openFind();
        return;
      }
      if (!open) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeFind();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        step(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        e.stopImmediatePropagation();
        step(e.shiftKey ? -1 : 1);
      }
    },
    true
  );

  // 自动化 / 探针入口（不暴露任何敏感能力，仅开关查找条）
  try {
    window.__web2appFind = {
      open: openFind,
      close: closeFind,
      search: function (q) {
        openFind();
        if (input) {
          input.value = String(q == null ? '' : q);
          runSearch();
        }
      },
    };
  } catch (e) {
    /* 忽略 */
  }

  // =========================================================================
  // 子框架工作节点实现（函数声明提升：顶层分支已早退，这里只被子框架调用）
  // =========================================================================
  function installFrameWorker() {
    if (!highlightSupported) return;
    var inst = window.__web2appFindFrameInst;
    var docEl = document.documentElement;
    if (!inst) {
      inst = createFrameWorker();
      window.__web2appFindFrameInst = inst;
      inst.docEl = docEl;
    }
    // document.open() 会清掉 window 上的监听器、保留 window 全局与同一个 Document 对象，
    // 但替换 documentElement ⇒ 用它判断「文档被重写过」，重写后重置状态并重新登记。
    var changed = inst.docEl !== docEl;
    if (changed) {
      inst.docEl = docEl;
      inst.reset();
    }
    window.__web2appFindFrameInstalled = true;
    // 同一函数重复 addEventListener 会被浏览器去重：文档未重写时（preload 与主进程补注入
    // 各跑一次）是 no-op；被 document.open() 清掉后这一句把它重新挂回去。
    window.addEventListener('message', inst.onMessage);
    window.addEventListener('keydown', inst.onKeydown, true);
    if (changed || !inst.announced) {
      inst.announced = true;
      inst.hello();
    }
  }

  /**
   * 子框架 worker 的状态与监听函数只创建一次，存在 `window.__web2appFindFrameInst` 上：
   * `document.open()` 会移除 window 监听但保留 window 全局与同一个 Document 对象，且
   * `addEventListener` 对「同一函数 + 同一 capture」去重 —— 重装时复用同一组监听函数即可：
   * 没被清掉是 no-op，被清掉了就重新挂上。
   */
  function createFrameWorker() {
    var st = {
      id: 0,
      q: '',
      matches: [],
      current: -1,
      /** 直接子框架 WindowProxy → 该子树命中数。 */
      children: new Map(),
      activeChild: null,
    };

    function subtreeTotal() {
      var t = st.matches.length;
      st.children.forEach(function (c) {
        t += c || 0;
      });
      return t;
    }

    function postUp(msg) {
      try {
        window.parent.postMessage(msg, '*');
      } catch (e) {
        /* 父框架不可达：忽略 */
      }
    }

    function clearCurrentDeep() {
      st.current = -1;
      st.activeChild = null;
      if (st.q && st.matches.length) applyHighlights(st.matches, -1);
      else if (st.q) clearHighlights();
      var kids = childWindows();
      for (var i = 0; i < kids.length; i++) postTo(kids[i], { ns: NS, t: 's', id: st.id, idx: -1 });
    }

    function onQuery(m) {
      st.id = m.id;
      st.q = typeof m.q === 'string' ? m.q : '';
      st.matches = [];
      st.current = -1;
      st.children = new Map();
      st.activeChild = null;
      clearHighlights();
      if (st.q) {
        st.matches = searchDocument(st.q);
        if (st.matches.length) applyHighlights(st.matches, -1);
      }
      // 先回本层计数，等子框架回包后再逐次更新子树总数
      postUp({ ns: NS, t: 'r', id: st.id, count: subtreeTotal() });
      var kids = childWindows();
      for (var i = 0; i < kids.length; i++) {
        postTo(kids[i], { ns: NS, t: 'q', id: st.id, q: st.q });
      }
    }

    function onChildCount(m, src) {
      if (m.id !== st.id) return;
      if (!isChildWindow(src)) return;
      var n = typeof m.count === 'number' && m.count > 0 ? m.count : 0;
      st.children.set(src, n);
      postUp({ ns: NS, t: 'r', id: st.id, count: subtreeTotal() });
    }

    function onSelect(m) {
      if (m.id !== st.id) return;
      var idx = typeof m.idx === 'number' ? m.idx : -1;
      if (idx < 0) {
        clearCurrentDeep();
        return;
      }
      if (idx < st.matches.length) {
        st.current = idx;
        st.activeChild = null;
        applyHighlights(st.matches, idx);
        revealMatch(st.matches, idx);
        // 请各级父框架把自己所在的 iframe 滚进视口
        postUp({ ns: NS, t: 'v', id: st.id });
        return;
      }
      var rem = idx - st.matches.length;
      var kids = childWindows();
      for (var i = 0; i < kids.length; i++) {
        var c = st.children.get(kids[i]) || 0;
        if (rem < c) {
          st.current = -1;
          st.activeChild = kids[i];
          if (st.matches.length) applyHighlights(st.matches, -1);
          else clearHighlights();
          postTo(kids[i], { ns: NS, t: 's', id: st.id, idx: rem });
          return;
        }
        rem -= c;
      }
    }

    function onChildReveal(m, src) {
      if (m.id !== st.id) return;
      if (!st.activeChild || src !== st.activeChild) return;
      scrollFrameIntoView(childFrameElement(src));
      // 继续上抛：本层 iframe 在更上一层也需要被滚进视口
      postUp({ ns: NS, t: 'v', id: st.id });
    }

    return {
      docEl: null,
      announced: false,
      reset: function () {
        st.id = 0;
        st.q = '';
        st.matches = [];
        st.current = -1;
        st.children = new Map();
        st.activeChild = null;
      },
      // 告诉父框架「本 frame 的 worker 就绪」：父框架若正在搜索会把当前查询补发过来
      //（覆盖 iframe 晚于搜索才加载 / 导航到新文档 / about:blank 写入后补注入等场景）。
      hello: function () {
        postUp({ ns: NS, t: 'h' });
      },
      onMessage: function (ev) {
        var m = ev.data;
        if (!m || typeof m !== 'object' || m.ns !== NS) return;
        if (ev.source === window.parent) {
          if (m.t === 'q') onQuery(m);
          else if (m.t === 's') onSelect(m);
          else if (m.t === 'o') postUp({ ns: NS, t: 'o' });
          return;
        }
        if (isChildWindow(ev.source)) {
          if (m.t === 'r') onChildCount(m, ev.source);
          else if (m.t === 'v') onChildReveal(m, ev.source);
          else if (m.t === 'o') postUp({ ns: NS, t: 'o' });
          else if (m.t === 'h' && st.q) postTo(ev.source, { ns: NS, t: 'q', id: st.id, q: st.q });
        }
      },
      // 焦点在 iframe 里按下 Ctrl+F：事件不会冒泡到顶层页面，这里接住并请顶层打开面板
      onKeydown: function (e) {
        if (!isFindShortcut(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        postUp({ ns: NS, t: 'o' });
      },
    };
  }
})();
