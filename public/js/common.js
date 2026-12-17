/* 前端公共工具 */
(function () {
  'use strict';

  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 统一请求：网络异常/非2xx 都抛出带中文 message 的错误 */
  async function api(url, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    let resp;
    try {
      resp = await fetch(url, init);
    } catch (e) {
      const err = new Error('网络连接失败，请检查网络后重试');
      err.network = true;
      throw err;
    }
    let data = null;
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('application/json')) { try { data = await resp.json(); } catch (e) { data = null; } }
    if (!resp.ok) {
      const msg = (data && data.error) || ('请求失败（' + resp.status + '），请稍后重试');
      const err = new Error(msg);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(msg, type) {
    let el = $('.toast');
    if (!el) { el = document.createElement('div'); document.body.appendChild(el); }
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.display = 'none'; }, 2600);
  }

  function qs(obj) {
    const p = new URLSearchParams();
    Object.keys(obj || {}).forEach(function (k) {
      const v = obj[k];
      if (v !== undefined && v !== null && v !== '' && v !== 'all' && v !== 'valid') p.set(k, v);
    });
    const s = p.toString();
    return s ? '?' + s : '';
  }

  /** 管理后台独立入口路径（由服务端在后台页面注入 meta，不在公开页面暴露） */
  function adminBase() {
    const m = document.querySelector('meta[name="admin-base"]');
    if (m && m.content) return m.content;
    return location.pathname.replace(/\/(viz|export)\/?$/, '') || '';
  }

  function showLoginGuard(message) {
    // 管理页面未登录时跳到独立入口的登录页，并带上回跳地址
    const back = encodeURIComponent(location.pathname + location.search);
    location.replace(adminBase() + '?next=' + back + (message ? '&reason=' + encodeURIComponent(message) : ''));
  }

  window.App = { $: $, $: $, esc: esc, api: api, toast: toast, qs: qs, adminBase: adminBase, showLoginGuard: showLoginGuard };
})();
