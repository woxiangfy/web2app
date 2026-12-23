/*
 * 页内查找条（Ctrl+F）—— 双壳共用的单一真源。
 *
 * 注入方式：
 *   · Tauri：`initialization_script(include_str!("findbar.js"))`（主窗 / tab 窗 / 拖出窗），
 *     document-start 在主世界执行；
 *   · Electron：preload 经 bootstrap（单窗口）/ `w2a:tab-findbar`（页签）取到源码后
 *     `webFrame.executeJavaScript` 在主世界执行；注入清单见 `scripts/staged-inject.cjs`。
 *
 * 为什么不用原生 API：Tauri（WebView2）与 Electron 都没有可直接复用的「查找条 UI」；
 * 两边共用这一份脚本才能保证按键、计数、高亮、翻页行为完全一致。
 *
 * 实现要点：
 *   · 只作用于顶层框架（`window.self !== window.top` 早退；init script 会注入所有 frame）。
 *   · 键盘监听挂在 window 捕获阶段，并 `stopImmediatePropagation()`：页面自己的 Ctrl+F
 *     处理器（编辑器 / 站点搜索）不能抢在壳前面。
 *   · 高亮走 CSS Custom Highlight API（`CSS.highlights` + `::highlight()`，Chromium 105+）。
 *     不改动页面 DOM（不插 `<mark>`，避免把 React / Vue 的节点树撑爆）。
 *   · 不支持 Highlight API 的极老内核退化为 `window.find()`（无总计数，仅逐次定位）。
 *   · UI 挂在 Shadow DOM 里并使用 `all: initial`，不受页面 CSS 污染；深浅色跟随
 *     `prefers-color-scheme`（两壳的窗口主题覆写会作用到它上面）。
 *   · 调试/自动化入口：`window.__web2appFind`（open / close / search）。
 */
(function () {
  'use strict';

  if (window.self !== window.top) return;
  if (window.__web2appFindInstalled) return;
  window.__web2appFindInstalled = true;

  var HL_ALL = 'web2app-find-all';
  var HL_CUR = 'web2app-find-current';
  var MAX_MATCHES = 5000;
  var HOST_ID = '__web2app_findbar__';

  var open = false;
  var host = null;
  var root = null;
  var input = null;
  var countEl = null;
  var matches = [];
  var current = -1;
  var lastQuery = '';
  var savedFocus = null;
  var highlightStylesInstalled = false;
  var highlightSupported = !!(window.CSS && window.CSS.highlights && typeof window.Highlight === 'function');

  // -------------------------------------------------------------------------
  // 高亮样式（document 级 adoptedStyleSheets；CSP style-src 不拦 CSSOM 构造的样式表）
  // -------------------------------------------------------------------------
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
  // 搜索
  // -------------------------------------------------------------------------
  var SKIP_TAGS = {
    SCRIPT: 1,
    STYLE: 1,
    NOSCRIPT: 1,
    TEXTAREA: 1,
    SELECT: 1,
    OPTION: 1,
    IFRAME: 1,
    CANVAS: 1,
    TITLE: 1,
  };

  function collectTextNodes() {
    var out = [];
    var body = document.body;
    if (!body) return out;
    var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var text = node.nodeValue;
        if (!text || !text.length) return NodeFilter.FILTER_REJECT;
        var p = node.parentNode;
        if (!p || p.nodeType !== 1) return NodeFilter.FILTER_REJECT;
        if (p === host || (host && host.contains && host.contains(p))) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS[p.tagName]) return NodeFilter.FILTER_REJECT;
        // 被 hidden 隐藏的子树不参与查找（CSS display:none 的常见形态）
        if (p.closest && p.closest('[hidden]')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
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

  function applyHighlights() {
    if (!highlightSupported) return;
    installHighlightStyles();
    try {
      var all = new window.Highlight();
      var cur = new window.Highlight();
      for (var i = 0; i < matches.length; i++) {
        if (i === current) cur.add(matches[i]);
        else all.add(matches[i]);
      }
      window.CSS.highlights.set(HL_ALL, all);
      window.CSS.highlights.set(HL_CUR, cur);
    } catch (e) {
      /* 忽略：高亮失败不影响计数与定位 */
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

  function updateCount() {
    if (!countEl) return;
    if (!lastQuery) {
      countEl.textContent = '';
      if (input) input.classList.remove('w2f-empty');
      return;
    }
    if (matches.length) {
      countEl.textContent = current + 1 + '/' + matches.length;
      if (input) input.classList.remove('w2f-empty');
    } else {
      countEl.textContent = highlightSupported ? '无结果' : '—';
      if (input) input.classList.toggle('w2f-empty', highlightSupported);
    }
  }

  function revealCurrent() {
    var r = matches[current];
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

  function runSearch() {
    if (!input) return;
    lastQuery = input.value || '';
    current = -1;
    matches = [];
    clearHighlights();
    if (!lastQuery) {
      updateCount();
      return;
    }
    if (!highlightSupported) {
      var ok = fallbackFind(false);
      lastQuery = input.value;
      countEl.textContent = ok ? '已定位' : '无结果';
      return;
    }
    var needle = lastQuery.toLowerCase();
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
          matches.push(range);
        } catch (e) {
          /* 节点在遍历期间被改写：跳过 */
        }
        if (matches.length >= MAX_MATCHES) break outer;
        from = at + Math.max(1, needle.length);
      }
    }
    if (matches.length) {
      current = 0;
      applyHighlights();
      revealCurrent();
    }
    updateCount();
  }

  function step(dir) {
    if (!lastQuery) return;
    if (!highlightSupported) {
      var ok = fallbackFind(dir < 0);
      countEl.textContent = ok ? '已定位' : '无结果';
      return;
    }
    if (!matches.length) {
      // 打开后页面内容变了（SPA 渲染）：重搜一次再决定
      runSearch();
      return;
    }
    current = (current + dir + matches.length) % matches.length;
    applyHighlights();
    revealCurrent();
    updateCount();
  }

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
        matches = [];
        current = -1;
        clearHighlights();
        updateCount();
      }
    }
  }

  function closeFind() {
    if (!open) return;
    open = false;
    clearHighlights();
    matches = [];
    current = -1;
    lastQuery = '';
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
  function isFindShortcut(e) {
    if (e.altKey || e.shiftKey) return false;
    if (!(e.ctrlKey || e.metaKey)) return false;
    return e.key === 'f' || e.key === 'F' || e.code === 'KeyF';
  }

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
})();
