/*
 * AI使用与实际需求调查平台 - 服务端（零外部依赖，Node.js >= 18）
 * ------------------------------------------------------------
 * 运行：node server.js   （默认端口 3000，可用 PORT 环境变量覆盖）
 * 环境变量：
 *   PORT             监听端口（托管平台自动注入）
 *   DATA_DIR         数据目录（默认 ./data）
 *   ADMIN_PASSWORD   管理员密码（设置后优先于 data/admin.json）
 * 路由：
 *   公开页面  /  /survey  /done  /privacy
 *   管理页面  <ADMIN_PATH>  <ADMIN_PATH>/viz  <ADMIN_PATH>/export（独立入口，需登录；不在公开目录）
 *   公开接口  GET /api/health  GET /api/schema  POST /api/submit
 *   管理接口  /api/admin/*（除 login 外均需登录 Cookie）
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA = require('./lib/schema.js');
const LOGIC = require('./lib/logic.js');
const { Store } = require('./lib/store.js');
const { PgStore } = require('./lib/store-pg.js');
const { WorkbuddyCloudStore } = require('./lib/store-workbuddy.js');
const { NetlifyBlobsStore } = require('./lib/store-netlify.js');
const STATS = require('./lib/stats.js');
const EXPORTERS = require('./lib/exporters.js');
const { Auth, RateLimiter } = require('./lib/auth.js');
const ADMIN_PATH = require('./lib/admin-path.js').path;
const TIMING = require('./lib/timing.js');
const QUALITY = require('./lib/quality.js');

const ROOT = process.env.AI_SURVEY_ROOT || (fs.existsSync(path.join(__dirname, 'admin', 'admin.html')) ? __dirname : process.cwd());
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.PORT) || 3000;

fs.mkdirSync(DATA_DIR, { recursive: true });
// 持久化存储优先级：显式 Netlify Blobs 模式 > WorkBuddy Cloud Service > CloudBase PostgreSQL > 本地文件
const USE_WB = !!(process.env.SURVEY_WB_ENDPOINT && process.env.SURVEY_WB_KEY);
const USE_PG = !USE_WB && !!(process.env.SURVEY_PG_URL && process.env.SURVEY_PG_KEY);
const USE_BLOBS = process.env.SURVEY_STORE === 'netlify-blobs';
let store = USE_BLOBS
  ? new NetlifyBlobsStore(DATA_DIR)
  : USE_WB
  ? new WorkbuddyCloudStore(process.env.SURVEY_WB_ENDPOINT, process.env.SURVEY_WB_KEY, DATA_DIR)
  : USE_PG
    ? new PgStore(process.env.SURVEY_PG_URL, process.env.SURVEY_PG_KEY, DATA_DIR)
    : new Store(DATA_DIR);
// v1.2：EdgeOne Makers KV 存储（云函数入口通过 setStore 注入）
function setStore(s) { store = s; }
const auth = new Auth(DATA_DIR, (USE_BLOBS || USE_WB || USE_PG) ? {
  remote: {
    getAdmin: () => store.getSetting('admin'),
    setAdmin: (cfg) => store.setSetting('admin', cfg),
    getSecret: async () => {
      if (typeof store.getSetting !== 'function') return null;
      const cfg = await store.getSetting('sessionSecret').catch(() => null);
      return cfg && cfg.secret ? cfg.secret : null;
    },
    setSecret: async (secret) => {
      if (typeof store.setSetting !== 'function') return;
      await store.setSetting('sessionSecret', { secret, createdAt: new Date().toISOString() });
    }
  }
} : {});
const limiter = new RateLimiter();

// 计时质量阈值配置（管理员后台可改；新提交即时生效，旧答卷可用重算接口刷新标记）
let timingCfgCache = null;
function loadTimingConfigRaw() {
  // KV / PG 模式均通过 store 的通用设置接口存取；本地文件模式存 DATA_DIR/timing.json
  if (USE_PG || typeof store.getSetting === 'function') return store.getSetting('timingConfig').catch(() => null);
  try { return Promise.resolve(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'timing.json'), 'utf8'))); }
  catch (e) { return Promise.resolve(null); }
}
async function saveTimingConfigRaw(cfg) {
  if (USE_PG || typeof store.setSetting === 'function') await store.setSetting('timingConfig', cfg);
  else {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'timing.json'), JSON.stringify(cfg, null, 1), 'utf8'); }
    catch (e) { throw new Error('保存计时配置失败：' + e.message); }
  }
}
async function getTimingConfig() {
  if (timingCfgCache) return timingCfgCache;
  timingCfgCache = TIMING.clampConfig((await loadTimingConfigRaw()) || {});
  return timingCfgCache;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json'
};
const PAGES = { '/': 'index.html', '/survey': 'survey.html', '/done': 'done.html', '/privacy': 'privacy.html' };
// 管理后台页面放在 public 之外的 admin/ 目录，只能经独立入口路径访问
const ADMIN_DIR = path.join(ROOT, 'admin');
const ADMIN_PAGES = { '': 'admin.html', '/viz': 'viz.html', '/export': 'export.html' };

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, extraHeaders || {}));
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (size > limit) { done = true; req.removeAllListeners('data'); req.resume(); reject(Object.assign(new Error('请求体过大'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}

async function readJson(req, limit) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) throw Object.assign(new Error('不支持的请求格式'), { status: 415 });
  const buf = await readBody(req, limit || 256 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch (e) { throw Object.assign(new Error('请求内容不是合法的 JSON'), { status: 400 }); }
}

// 北京时间
function beijingParts(d) {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  const iso = t.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
}

function genRecordId(dateStr) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    const b = crypto.randomBytes(5);
    let s = '';
    for (let i = 0; i < 5; i++) s += chars[b[i] % chars.length];
    const id = 'R' + dateStr.replace(/-/g, '') + '-' + s;
    if (!store.findById(id)) return id;
  }
  throw new Error('无法生成唯一答卷编号');
}

/* ================= 提交处理 ================= */
async function handleSubmit(body, ip) {
  // 蜜罐字段：正常用户不会填写
  if (body.website) {
    return { status: 400, json: { ok: false, error: '提交失败，请稍后重试' } };
  }
  if (!limiter.hit('submit:' + ip, 30, 60 * 1000)) {
    return { status: 429, json: { ok: false, error: '提交过于频繁，请稍后再试' } };
  }
  const token = typeof body.token === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.token) ? body.token : null;

  // 幂等：同一 token 重复提交直接返回已生成的答卷编号（刷新/重试不会产生重复数据）
  if (token) {
    const exist = store.findByToken(token);
    if (exist) return { status: 200, json: { ok: true, id: exist.id, duplicate: true } };
  }

  const result = LOGIC.validate(body.answers, body.consent);
  if (!result.ok) {
    return { status: 400, json: { ok: false, error: '问卷填写不完整或格式有误', errors: result.errors } };
  }

  const now = new Date();
  const { date, time } = beijingParts(now);
  const timingCfg = await getTimingConfig();
  // v1.2：优先使用服务端会话的开始时间（前端提交 sessionId）
  let session = null;
  if (typeof body.sessionId === 'string' && /^S[A-Za-z0-9]{6,40}$/.test(body.sessionId)) {
    try { session = await store.getSession(body.sessionId); } catch (e) { session = null; }
  }
  const timing = TIMING.buildRecordFields(body, result.cleaned, now.getTime(), timingCfg, session);
  const quality = QUALITY.analyze(result.cleaned);
  const record = {
    id: genRecordId(date),
    token: token || undefined,
    version: SCHEMA.version,
    submittedAt: now.toISOString(),
    ts: now.getTime(),
    date,
    timeCN: time,
    answers: result.cleaned,
    notApplicable: result.notApplicable,
    minor: result.minor,
    guardianConsent: result.guardianConsent,
    valid: true,
    test: false,
    invalidReasons: [],
    // 隐藏式计时（受访者不可见）：服务端可信总时长 + 前端活跃时长 + 质量标记（只标记不处罚）
    surveyStartedAt: timing.surveyStartedAt,
    elapsedSeconds: timing.elapsedSeconds,
    activeSeconds: timing.activeSeconds,
    timeQualityFlag: timing.timeQualityFlag,
    timeQualityNote: timing.timeQualityNote,
    timingRaw: timing.timingRaw,
    // v1.2 内容质量（辅助判断，只标记不处罚）
    answeredCount: quality.answeredCount,
    applicableCount: quality.applicableCount,
    completeness: quality.completeness,
    qualityFlag: quality.flag,
    qualitySignals: quality.contradictions.concat(quality.mechanical)
  };
  const saved = await store.append(record);
  if (session) {
    try {
      const branch = LOGIC.branchQuestion ? LOGIC.branchQuestion(result.cleaned) : null;
      const ev = Object.assign({ opened: false, started: false, partComplete: {}, partExit: {}, branchComplete: {} }, session.events || {});
      if (branch) ev.branchComplete[branch] = true;
      await store.putSession(session.sid || body.sessionId, {
        submitted: true, submittedAt: now.toISOString(), recordId: saved.id,
        branch: branch || session.branch || null, events: ev,
        elapsedSeconds: timing.elapsedSeconds, activeSeconds: timing.activeSeconds
      });
    } catch (e) { /* 会话更新失败不影响已保存答卷 */ }
  }
  // token 并发冲突时 store 会返回已存在的那份答卷，保证幂等
  return { status: saved.id === record.id ? 201 : 200, json: { ok: true, id: saved.id, duplicate: saved.id !== record.id } };
}

/* ================= 管理接口 ================= */
function requireAdmin(req, res) {
  if (auth.isAuthed(req)) return true;
  sendJson(res, 401, { ok: false, error: '未登录或会话已过期，请重新登录' });
  return false;
}

function buildStatsFromQuery(query) {
  const filters = STATS.parseFilters(query);
  return { filters, stats: STATS.buildStats(store.all(), filters) };
}

function filteredRecordsFromQuery(query) {
  const filters = STATS.parseFilters(query);
  // 默认数据类型为正式数据（自动排除测试数据/无效数据）；dataType=test 可单独查询/导出测试数据
  let recs = STATS.filterRecords(store.all(), filters);
  recs = recs.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return recs;
}

function attachmentHeaders(filename, mime, asciiFallback) {
  const fallback = asciiFallback || filename.replace(/[^\x20-\x7E]/g, '_');
  return {
    'Content-Type': mime,
    'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store'
  };
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method.toUpperCase();
  const ip = clientIp(req);
  const query = Object.fromEntries(url.searchParams.entries());

  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, version: SCHEMA.version, time: new Date().toISOString(), records: store.all().length });
  }

  if (p === '/api/schema' && method === 'GET') {
    const cfg = await getTimingConfig();
    return sendJson(res, 200, {
      ok: true,
      schema: SCHEMA,
      clientTiming: { idleSeconds: cfg.idleSeconds, enabled: cfg.enabled }
    }, { 'Cache-Control': 'no-cache' });
  }

  // v1.2：开始填写会话（开始时间由服务端生成并保存；前端携带会话 ID 提交）
  if (p === '/api/session/start' && method === 'POST') {
    if (!limiter.hit('start:' + ip, 60, 60 * 1000)) {
      return sendJson(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });
    }
    const cfg = await getTimingConfig();
    const sid = 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const session = await store.putSession(sid, { startedAt: new Date().toISOString(), ip: ip, version: SCHEMA.version });
    return sendJson(res, 200, { ok: true, sessionId: sid, startedAt: session.startedAt, clientTiming: { idleSeconds: cfg.idleSeconds, enabled: cfg.enabled } });
  }

  // v1.2：匿名填写漏斗事件（仅部分级事件，不记录逐题答案或按键内容）
  if (p === '/api/track' && method === 'POST') {
    if (!limiter.hit('track:' + ip, 180, 60 * 1000)) return sendJson(res, 200, { ok: true });
    const body = await readJson(req, 4096);
    const sid = body && typeof body.sessionId === 'string' && /^S[A-Za-z0-9]{6,40}$/.test(body.sessionId) ? body.sessionId : '';
    if (!sid) return sendJson(res, 400, { ok: false, error: '无效会话' });
    const event = typeof body.event === 'string' ? body.event : '';
    const data = body.data && typeof body.data === 'object' ? body.data : {};
    const session = await store.getSession(sid);
    if (!session) return sendJson(res, 200, { ok: true, ignored: true });
    const ev = Object.assign({ opened: false, started: false, partComplete: {}, partExit: {}, branchComplete: {} }, session.events || {});
    if (event === 'open') { ev.opened = true; ev.openedAt = ev.openedAt || new Date().toISOString(); }
    else if (event === 'start') { ev.started = true; ev.startedAt = ev.startedAt || new Date().toISOString(); }
    else if (event === 'part_complete' || event === 'part_exit') {
      const part = Number(data.part);
      if (Number.isInteger(part) && part >= 1 && part <= 7) {
        if (event === 'part_complete') ev.partComplete[String(part)] = true;
        else ev.partExit[String(part)] = (Number(ev.partExit[String(part)]) || 0) + 1;
      }
    }
    else if (event === 'branch_complete') {
      const b = typeof data.branch === 'string' && /^[A-K]$/.test(data.branch) ? data.branch : '';
      if (b) ev.branchComplete[b] = true;
    }
    await store.putSession(sid, { events: ev });
    return sendJson(res, 200, { ok: true });
  }

  // v1.2：后续参与意愿登记（独立存储，不与答卷关联）
  if (p === '/api/optin' && method === 'POST') {
    if (!limiter.hit('optin:' + ip, 10, 60 * 1000)) {
      return sendJson(res, 429, { ok: false, error: '提交过于频繁，请稍后再试' });
    }
    const body = await readJson(req, 4096);
    if (!body || body.agree !== true) return sendJson(res, 400, { ok: false, error: '请先勾选同意用途说明' });
    const contact = typeof body.contact === 'string' ? body.contact.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (!contact || contact.length > 120) return sendJson(res, 400, { ok: false, error: '联系方式需为 1—120 个字符' });
    const rec = await store.appendOptin({
      id: 'O' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      contact: contact.slice(0, 120),
      agreedAt: new Date().toISOString(),
      retentionUntil: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString()
    });
    return sendJson(res, 201, { ok: true, id: rec.id, message: '已登记，感谢你的参与意愿。可随时在隐私页了解删除方式。' });
  }

  if (p === '/api/submit' && method === 'POST') {
    const body = await readJson(req, 128 * 1024);
    const r = await handleSubmit(body, ip);
    return sendJson(res, r.status, r.json);
  }

  if (p === '/api/admin/login' && method === 'POST') {
    if (auth.isLocked(ip)) return sendJson(res, 429, { ok: false, error: '尝试次数过多，请10分钟后再试' });
    const body = await readJson(req, 4096);
    if (!(await auth.verifyPassword(body.password))) {
      auth.recordFail(ip);
      return sendJson(res, 401, { ok: false, error: '密码不正确' });
    }
    auth.clearFail(ip);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.loginCookie(req) });
  }

  if (p === '/api/admin/logout' && method === 'POST') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.logoutCookie(req) });
  }

  if (p === '/api/admin/me' && method === 'GET') {
    return sendJson(res, 200, { ok: true, authed: auth.isAuthed(req) });
  }

  // ---- 以下接口均需登录 ----
  if (p.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return;

    if (p === '/api/admin/timing-config' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const cfg = await getTimingConfig();
      return sendJson(res, 200, { ok: true, config: cfg, defaults: TIMING.DEFAULT_CONFIG, flags: TIMING.FLAGS });
    }
    if (p === '/api/admin/timing-config' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readJson(req, 8192);
      const prev = await getTimingConfig();
      const cfg = TIMING.clampConfig(body && typeof body === 'object' ? body : {});
      if (!body || typeof body.enabled !== 'boolean') cfg.enabled = prev.enabled;
      await saveTimingConfigRaw(cfg);
      timingCfgCache = cfg;
      return sendJson(res, 200, { ok: true, config: cfg, message: '计时阈值已保存；新提交答卷即时按新阈值标记，已有答卷可点击“重算计时标记”刷新。' });
    }
    if (p === '/api/admin/timing-recompute' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const cfg = await getTimingConfig();
      let changed = 0;
      const nowMs = Date.now();
      for (const rec of store.all()) {
        const sid = rec.timingRaw && rec.timingRaw.serverSessionId;
        let session = null;
        if (sid) { try { session = await store.getSession(sid); } catch (e) { session = null; } }
        const ev = TIMING.evaluate(rec.timingRaw || {}, rec.answers, Date.parse(rec.submittedAt) || nowMs, cfg, session);
        const q = QUALITY.analyze(rec.answers);
        const same = rec.timeQualityFlag === ev.flag && rec.timeQualityNote === ev.note &&
          rec.elapsedSeconds === ev.elapsedSeconds && rec.activeSeconds === ev.activeSeconds &&
          rec.qualityFlag === q.flag && rec.answeredCount === q.answeredCount &&
          rec.applicableCount === q.applicableCount && rec.completeness === q.completeness;
        if (same) continue;
        await store.setTiming(rec.id, Object.assign({}, ev, {
          answeredCount: q.answeredCount, applicableCount: q.applicableCount,
          completeness: q.completeness, qualityFlag: q.flag,
          qualitySignals: q.contradictions.concat(q.mechanical)
        }));
        changed++;
      }
      return sendJson(res, 200, { ok: true, changed, message: '已按当前阈值重算 ' + changed + ' 份答卷的计时标记' });
    }

    if (p === '/api/admin/stats' && method === 'GET') {
      const { filters, stats } = buildStatsFromQuery(query);
      try {
        const sessions = store.listSessions ? await store.listSessions() : [];
        stats.funnel = STATS.buildFunnel(sessions);
      } catch (e) { stats.funnel = STATS.buildFunnel([]); }
      return sendJson(res, 200, { ok: true, filters, stats });
    }

    if (p === '/api/admin/crosstab' && method === 'GET') {
      const row = query.row, col = query.col;
      const filters = STATS.parseFilters(query);
      const recs = STATS.filterRecords(store.all(), filters).filter(r => r.valid === true && !r.test);
      const table = STATS.crossTab(recs, row, col);
      if (!table) return sendJson(res, 400, { ok: false, error: '交叉分析仅支持单选题之间，请检查参数' });
      return sendJson(res, 200, { ok: true, table });
    }

    if (p === '/api/admin/responses' && method === 'GET') {
      const recs = filteredRecordsFromQuery(query);
      const page = Math.max(1, parseInt(query.page, 10) || 1);
      const size = Math.min(200, Math.max(1, parseInt(query.size, 10) || 20));
      const kw = (query.q || '').trim();
      const list = kw ? recs.filter(r => (r.id + ' ' + (r.date || '')).toLowerCase().includes(kw.toLowerCase())) : recs;
      return sendJson(res, 200, {
        ok: true, total: list.length, page, size,
        records: list.slice((page - 1) * size, page * size)
      });
    }

    if (p === '/api/admin/responses/flag' && method === 'POST') {
      const body = await readJson(req, 4096);
      if (typeof body.id !== 'string' || !body.id.trim()) return sendJson(res, 400, { ok: false, error: '请提供答卷编号' });
      // v1.2：action = test | formal | review | formalFromReview | invalid | restore；兼容旧参数 test:true/false
      const ACTION_LABELS = { test: '标记为测试数据', formal: '恢复为正式数据', review: '标记为待复核', formalFromReview: '恢复为正常', invalid: '标记为无效数据', restore: '恢复为有效数据' };
      let action = typeof body.action === 'string' ? body.action : (body.test === true ? 'test' : body.test === false ? 'formal' : null);
      if (!action || !ACTION_LABELS[action]) return sendJson(res, 400, { ok: false, error: 'action 必须为 test/formal/review/formalFromReview/invalid/restore' });
      let note;
      if (Object.prototype.hasOwnProperty.call(body, 'note')) {
        if (typeof body.note !== 'string') return sendJson(res, 400, { ok: false, error: '备注必须为文本' });
        note = body.note.trim().slice(0, 200);
      }
      const rec = await store.setMark(body.id.trim(), action, note);
      if (!rec) return sendJson(res, 404, { ok: false, error: '答卷不存在' });
      return sendJson(res, 200, { ok: true, record: rec, message: ACTION_LABELS[action] + '完成' });
    }

    // v1.2：后续参与意愿登记（独立存储，不与答卷关联；仅管理员可查看/删除）
    if (p === '/api/admin/optins' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const list = await store.listOptins(200);
      return sendJson(res, 200, { ok: true, total: list.length, records: list });
    }
    if (p === '/api/admin/optins' && method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      const body = await readJson(req, 4096);
      if (typeof body.id !== 'string' || !body.id.trim()) return sendJson(res, 400, { ok: false, error: '请提供登记编号' });
      const removed = await store.deleteOptin(body.id.trim());
      return sendJson(res, 200, { ok: true, removed });
    }

    if (p === '/api/admin/responses' && method === 'DELETE') {
      const body = await readJson(req, 64 * 1024);
      if (body.mode === 'invalid') {
        // 删除无效答卷 + 测试标记答卷
        const removed = await store.deleteInvalid();
        return sendJson(res, 200, { ok: true, removed });
      }
      const ids = Array.isArray(body.ids) ? body.ids.filter(x => typeof x === 'string') : [];
      if (!ids.length) return sendJson(res, 400, { ok: false, error: '请提供要删除的答卷编号' });
      if (ids.length > 500) return sendJson(res, 400, { ok: false, error: '单次最多删除500条' });
      const removed = await store.deleteIds(ids);
      return sendJson(res, 200, { ok: true, removed });
    }

    if (p === '/api/admin/export' && method === 'GET') {
      const format = query.format || 'csv';
      const recs = filteredRecordsFromQuery(query);
      const stamp = beijingParts(new Date()).date.replace(/-/g, '');
      if (format === 'csv') {
        const csv = EXPORTERS.toCSV(EXPORTERS.recordsToRows(recs));
        res.writeHead(200, attachmentHeaders(`AI调查报告_原始数据_${stamp}.csv`, 'text/csv; charset=utf-8', `ai-survey-raw-${stamp}.csv`));
        return res.end(csv);
      }
      if (format === 'xlsx') {
        const buf = EXPORTERS.recordsToXlsx(recs);
        res.writeHead(200, attachmentHeaders(`AI调查报告_原始数据_${stamp}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `ai-survey-raw-${stamp}.xlsx`));
        return res.end(buf);
      }
      if (format === 'summary_csv' || format === 'summary_xlsx') {
        const { stats } = buildStatsFromQuery(query);
        if (format === 'summary_csv') {
          res.writeHead(200, attachmentHeaders(`AI调查报告_统计汇总_${stamp}.csv`, 'text/csv; charset=utf-8', `ai-survey-summary-${stamp}.csv`));
          return res.end(EXPORTERS.summaryToCSV(stats));
        }
        const buf = EXPORTERS.summaryToXlsx(stats);
        res.writeHead(200, attachmentHeaders(`AI调查报告_统计汇总_${stamp}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `ai-survey-summary-${stamp}.xlsx`));
        return res.end(buf);
      }
      return sendJson(res, 400, { ok: false, error: '不支持的导出格式' });
    }

    if (p === '/api/admin/backup' && method === 'GET') {
      const stamp = beijingParts(new Date()).date.replace(/-/g, '');
      const payload = JSON.stringify({
        exportedAt: new Date().toISOString(), version: SCHEMA.version,
        count: store.all().length, records: store.all()
      });
      res.writeHead(200, attachmentHeaders(`AI调查_数据备份_${stamp}.json`, 'application/json; charset=utf-8', `ai-survey-backup-${stamp}.json`));
      return res.end(payload);
    }

    if (p === '/api/admin/restore' && method === 'POST') {
      const body = await readJson(req, 50 * 1024 * 1024);
      const records = Array.isArray(body) ? body : body.records;
      let added;
      try { added = await store.restore(records); }
      catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      return sendJson(res, 200, { ok: true, added, total: store.all().length });
    }

    if (p === '/api/admin/backup-file' && method === 'POST') {
      const info = store.backup();
      return sendJson(res, 200, { ok: true, name: info.name, count: info.count });
    }

    if (p === '/api/admin/password' && method === 'POST') {
      const body = await readJson(req, 4096);
      if (!(await auth.verifyPassword(body.oldPassword))) return sendJson(res, 400, { ok: false, error: '原密码不正确' });
      try { await auth.setPassword(body.newPassword); }
      catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      return sendJson(res, 200, { ok: true, message: '密码已更新，请重新登录。' }, { 'Set-Cookie': auth.logoutCookie(req) });
    }

    return sendJson(res, 404, { ok: false, error: '接口不存在' });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

/* ================= 管理后台页面（独立入口，不对外链接） ================= */
function serveAdminPage(req, res, sub) {
  const name = ADMIN_PAGES[sub];
  if (!name) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('页面不存在');
  }
  let html;
  try { html = fs.readFileSync(path.join(ADMIN_DIR, name), 'utf8'); }
  catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('页面不存在');
  }
  html = html.split('__ADMIN_BASE__').join(ADMIN_PATH);
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow'
  });
  if (req.method === 'HEAD') return res.end();
  res.end(buf);
}

/* ================= 静态文件 ================= */
function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (PAGES[pathname]) pathname = '/' + PAGES[pathname];
  // 问卷定义与逻辑前后端共用同一份源码，避免出现两份不一致的题库
  if (pathname === '/js/schema.js') pathname = '/../lib/schema.js';
  if (pathname === '/js/logic.js') pathname = '/../lib/logic.js';
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(path.normalize(path.join(ROOT, 'lib'))) && !file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('页面不存在');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : (pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'public, max-age=300')
    });
    fs.createReadStream(file).pipe(res);
  });
}

/** 请求处理核心（http.createServer 与 EdgeOne 云函数入口共用同一逻辑路径） */
async function handleRequest(req, res) {
  securityHeaders(res);
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { res.writeHead(400); return res.end('Bad Request'); }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      let pn = url.pathname;
      if (pn.length > 1) pn = pn.replace(/\/+$/, '');
      if (pn === ADMIN_PATH) serveAdminPage(req, res, '');
      else if (pn.startsWith(ADMIN_PATH + '/')) serveAdminPage(req, res, pn.slice(ADMIN_PATH.length));
      else serveStatic(req, res, url);
    } else {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
    }
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error('[server] 未处理错误:', e);
    if (!res.headersSent) sendJson(res, status, { ok: false, error: e.status ? e.message : '服务器内部错误，请稍后重试' });
    else { try { res.end(); } catch (_) { /* ignore */ } }
  }
}

const server = http.createServer(async (req, res) => {
  await handleRequest(req, res);
});

let initPromise = null;
function initApp() {
  if (!initPromise) {
    initPromise = (async () => {
      if (typeof store.init === 'function') await store.init();
      await auth.init();
    })();
  }
  return initPromise;
}

if (require.main === module) {
  initApp().then(() => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`[ai-survey] 服务已启动: http://localhost:${PORT}  存储: ${USE_BLOBS ? 'Netlify Blobs' : USE_WB ? 'WorkBuddy Cloud' : USE_PG ? 'CloudBase PostgreSQL' : '本地文件'}  已加载答卷: ${store.all().length}`);
    });
  }).catch((e) => {
    console.error('[ai-survey] 数据存储初始化失败:', e.message);
    process.exit(1);
  });
}

module.exports = { server, store, handleRequest, setStore, SCHEMA, TIMING, QUALITY, auth, initApp };
