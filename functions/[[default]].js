/*
 * EdgeOne Makers Node 云函数入口（v1.2）
 * ------------------------------------------------------------
 * - 全捕获路由 functions/[[default]].js → onRequest({ request, env })
 * - 把 Web Request 适配为 Node 风格 req/res，复用 server.js 的 handleRequest（与本地完全同一逻辑路径）
 * - 存储：env.SURVEY_KV（EdgeOne KV 绑定）→ lib/store-kv.js；未绑定时回退本地文件（仅调试）
 * - 管理员哈希 / 计时配置存 KV（setting_admin / setting_timingconfig）
 */
'use strict';
const { EventEmitter } = require('events');

let serverModule = null;
let kvStore = null;
let initialized = false;

async function ensureInit(env) {
  if (initialized) return;
  serverModule = require('../server.js');
  const binding = (env && (env.SURVEY_KV || env.KV || env.survey_kv)) || null;
  if (binding && typeof binding.put === 'function') {
    const { KvStore } = require('../lib/store-kv.js');
    const os = require('os');
    kvStore = new KvStore(binding, require('os').tmpdir ? require('path').join(os.tmpdir(), 'ai-survey-kv') : '/tmp/ai-survey-kv');
    await kvStore.init();
    serverModule.setStore(kvStore);
    // 管理员哈希走 KV
    if (serverModule.auth && typeof serverModule.auth.attachRemote === 'function') {
      serverModule.auth.attachRemote({
        getAdmin: () => kvStore.getSetting('admin'),
        setAdmin: (cfg) => kvStore.setSetting('admin', cfg)
      });
    }
    if (typeof serverModule.auth.init === 'function') await serverModule.auth.init();
    console.log('[edgeone] KV 存储已就绪，答卷:', kvStore.all().length);
  } else {
    console.log('[edgeone] 未绑定 SURVEY_KV，使用容器本地存储（仅调试，重启丢数据）');
    if (typeof serverModule.store.init === 'function') await serverModule.store.init();
    if (typeof serverModule.auth.init === 'function') await serverModule.auth.init();
  }
  initialized = true;
}

/** 把 Node 风格 res 的输出收集为 Web Response */
function makeMockRes() {
  const state = { statusCode: 200, headers: {}, body: [], done: false };
  const listeners = {};
  const res = {
    headersSent: false,
    statusCode: 200,
    socket: { remoteAddress: '127.0.0.1' },
    writeHead(code, headers) {
      state.statusCode = code;
      if (headers) Object.keys(headers).forEach(k => {
        if (Array.isArray(headers[k])) state.headers[k.toLowerCase()] = headers[k].join(', ');
        else state.headers[k.toLowerCase()] = String(headers[k]);
      });
      this.headersSent = true;
      state.headersSent = true;
      this.statusCode = code;
      return this;
    },
    setHeader(k, v) { state.headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v); this.headersSent = true; state.headersSent = true; return this; },
    getHeader(k) { return state.headers[k.toLowerCase()]; },
    removeHeader(k) { delete state.headers[k.toLowerCase()]; },
    write(chunk) { state.body.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
    end(chunk) {
      if (chunk) state.body.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      state.done = true;
      if (listeners.end) listeners.end.forEach(fn => fn());
      return this;
    },
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return this; },
    once(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return this; },
    emit(ev, ...args) { (listeners[ev] || []).forEach(fn => fn(...args)); return this; },
    flushHeaders() { this.headersSent = true; state.headersSent = true; },
    _state: state
  };
  return res;
}

/** 把 Web Request 适配为 Node 风格 req（事件流 + 属性） */
async function makeMockReq(request) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const req = new EventEmitter();
  req.method = request.method;
  req.url = url.pathname + url.search;
  req.headers = headers;
  req.socket = { remoteAddress: (headers['x-forwarded-for'] || '').split(',')[0].trim() || '0.0.0.0' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const buf = Buffer.from(await request.arrayBuffer());
    // 下一轮宏任务再发出 body，确保 readJson 已绑定 data/end 监听
    setImmediate(() => {
      if (buf.length) req.emit('data', buf);
      req.emit('end');
    });
  } else {
    setImmediate(() => req.emit('end'));
  }
  return req;
}

function waitForRes(res) {
  return new Promise((resolve) => {
    if (res._state.done) return resolve();
    res.on('end', () => resolve());
  });
}

export async function onRequest({ request, env }) {
  try {
    await ensureInit(env);
    const req = await makeMockReq(request);
    const res = makeMockRes();
    const done = waitForRes(res);
    await serverModule.handleRequest(req, res).catch(e => {
      console.error('[edgeone] handleRequest 错误:', e);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '服务器内部错误，请稍后重试' }));
      } else { try { res.end(); } catch (_) { /* ignore */ } }
    });
    await done;
    const st = res._state;
    return new Response(Buffer.concat(st.body), {
      status: st.statusCode,
      headers: st.headers
    });
  } catch (e) {
    console.error('[edgeone] onRequest 错误:', e);
    return new Response(JSON.stringify({ ok: false, error: '服务器内部错误，请稍后重试' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}
