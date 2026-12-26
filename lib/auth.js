/*
 * 管理员认证
 * ------------------------------------------------------------
 * 密码来源（按运行模式）：
 * - 云托管 + CloudBase PostgreSQL 模式（传入 remote={getAdmin,setAdmin}）：
 *     密码哈希持久化在 PostgreSQL survey_settings 表（key='admin'），后台修改立即生效，容器重启/重新部署不丢。
 *     首次启动若云端没有记录，用环境变量 ADMIN_PASSWORD 初始化并写入云端；之后以云端记录为准。
 * - 本地文件模式：
 *     环境变量 ADMIN_PASSWORD 优先；否则读写 data/admin.json；
 *     都没有时随机生成初始密码并写入 data/INITIAL_ADMIN_PASSWORD.txt。
 * 会话：HMAC-SHA256 签名的 HttpOnly Cookie，默认 12 小时过期；修改密码后旧会话立即失效。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COOKIE_NAME = 'aisurvey_admin';
const SESSION_TTL = 12 * 3600 * 1000;
const MAX_FAILS = 8;
const FAIL_WINDOW = 10 * 60 * 1000;

class Auth {
  constructor(dataDir, opts) {
    opts = opts || {};
    this.dataDir = dataDir;
    this.adminFile = path.join(dataDir, 'admin.json');
    this.secretFile = path.join(dataDir, '.session-secret');
    this.remote = opts.remote || null; // { getAdmin: async () => cfg|null, setAdmin: async (cfg) => void }
    this.remoteAdmin = null;
    // 远程模式：会话签名密钥必须从共享存储读取，不能每个 serverless 实例随机生成
    this._secret = this.remote ? (process.env.SESSION_SECRET || '') : this._loadSecret();
    this.fails = new Map(); // ip -> {count, first}
    if (!this.remote) this._ensureInitialized();
  }

  _loadSecret() {
    if (fs.existsSync(this.secretFile)) return fs.readFileSync(this.secretFile, 'utf8').trim();
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(this.secretFile, s, { encoding: 'utf8', mode: 0o600 });
    return s;
  }

  /** 异步初始化（云托管模式需在 server.listen 之前 await） */
  /** v1.2：运行时注入云端凭据存取（EdgeOne KV 模式使用） */
  attachRemote(remote) {
    this.remote = remote;
    this.remoteAdmin = null;
  }

  async init() {
    if (!this.remote) return;
    try { await this._refresh(); } catch (e) { console.error('[auth] 读取云端管理员凭据失败:', e.message); }
    try {
      let secret = process.env.SESSION_SECRET || '';
      if (!secret && typeof this.remote.getSecret === 'function') {
        secret = (await this.remote.getSecret()) || '';
      }
      if (!secret) {
        secret = crypto.randomBytes(32).toString('hex');
        if (typeof this.remote.setSecret === 'function') await this.remote.setSecret(secret);
      }
      this._secret = secret;
    } catch (e) {
      console.error('[auth] 读取云端会话密钥失败:', e.message);
      if (!this._secret) this._secret = this._loadSecret();
    }
  }

  async _refresh() {
    if (!this.remote) return null;
    const cfg = await this.remote.getAdmin();
    if (cfg && cfg.hash && cfg.salt) { this.remoteAdmin = cfg; return cfg; }
    return null;
  }

  _ensureInitialized() {
    if (process.env.ADMIN_PASSWORD) return; // 环境变量优先（仅本地文件模式）
    if (fs.existsSync(this.adminFile)) return;
    const initial = this._genPassword();
    this._writeLocalCfg(this._makeCfg(initial));
    const note = path.join(this.dataDir, 'INITIAL_ADMIN_PASSWORD.txt');
    fs.writeFileSync(note, '初始管理员密码：' + initial + '\n请登录后台后立即修改密码，并删除本文件。\n', 'utf8');
    console.log('[auth] 已生成初始管理员密码: ' + initial + '（同时写入 data/INITIAL_ADMIN_PASSWORD.txt）');
  }

  _genPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    let s = '';
    const buf = crypto.randomBytes(10);
    for (let i = 0; i < 10; i++) s += chars[buf[i] % chars.length];
    return s;
  }

  _hash(password, salt) {
    return crypto.scryptSync(String(password), salt, 32).toString('hex');
  }

  _makeCfg(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    return { algo: 'scrypt', salt, hash: this._hash(password, salt), updatedAt: new Date().toISOString() };
  }

  _writeLocalCfg(cfg) {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.adminFile, JSON.stringify(cfg, null, 1), { encoding: 'utf8', mode: 0o600 });
    } catch (e) { /* 云托管容器本地盘仅作临时备份，失败不影响 */ }
  }

  _checkCfg(cfg, password) {
    if (!cfg || !cfg.salt || !cfg.hash) return false;
    try {
      const got = Buffer.from(this._hash(password, cfg.salt), 'hex');
      const want = Buffer.from(cfg.hash, 'hex');
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    } catch (e) { return false; }
  }

  async setPassword(newPassword) {
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new Error('密码至少需要8位');
    }
    const cfg = this._makeCfg(newPassword);
    if (this.remote) {
      await this.remote.setAdmin(cfg);
      this.remoteAdmin = cfg;
    }
    this._writeLocalCfg(cfg);
    try { fs.unlinkSync(path.join(this.dataDir, 'INITIAL_ADMIN_PASSWORD.txt')); } catch (e) { /* ignore */ }
  }

  async verifyPassword(password) {
    if (typeof password !== 'string' || !password) return false;
    if (this.remote) {
      // 云托管模式：每次登录都读取云端最新密码哈希（保证多实例一致、改密立即生效）
      let cfg = null;
      try { cfg = await this._refresh(); } catch (e) { console.error('[auth] 刷新云端凭据失败:', e.message); }
      if (cfg) return this._checkCfg(cfg, password);
      // 云端尚无记录（首次使用）：允许环境变量 ADMIN_PASSWORD 登录并写入云端，此后以云端记录为准
      const envPw = process.env.ADMIN_PASSWORD;
      if (envPw) {
        const a = crypto.createHash('sha256').update(password).digest();
        const b = crypto.createHash('sha256').update(envPw).digest();
        if (crypto.timingSafeEqual(a, b)) {
          const c = this._makeCfg(envPw);
          try { await this.remote.setAdmin(c); this.remoteAdmin = c; } catch (e) { console.error('[auth] 初始化云端密码失败:', e.message); }
          return true;
        }
      }
      return false;
    }
    const envPw = process.env.ADMIN_PASSWORD;
    if (envPw) {
      const a = crypto.createHash('sha256').update(password).digest();
      const b = crypto.createHash('sha256').update(envPw).digest();
      return crypto.timingSafeEqual(a, b);
    }
    try {
      return this._checkCfg(JSON.parse(fs.readFileSync(this.adminFile, 'utf8')), password);
    } catch (e) { return false; }
  }

  /** 当前部署是否支持“后台改密立即生效并持久化” */
  supportsPasswordChange() {
    return !!this.remote || !process.env.ADMIN_PASSWORD;
  }

  // ---- 登录失败限流 ----
  isLocked(ip) {
    const f = this.fails.get(ip);
    if (!f) return false;
    if (Date.now() - f.first > FAIL_WINDOW) { this.fails.delete(ip); return false; }
    return f.count >= MAX_FAILS;
  }
  recordFail(ip) {
    const f = this.fails.get(ip);
    if (!f || Date.now() - f.first > FAIL_WINDOW) this.fails.set(ip, { count: 1, first: Date.now() });
    else f.count++;
  }
  clearFail(ip) { this.fails.delete(ip); }

  // ---- 会话 token ----
  _sign(payload) {
    return crypto.createHmac('sha256', this._secret).update(payload).digest('hex');
  }
  _epoch() {
    // 密码变更后 updatedAt 变化，旧会话立即失效
    if (this.remote) return this.remoteAdmin ? String(Date.parse(this.remoteAdmin.updatedAt) || 'v1') : 'none';
    try { const c = JSON.parse(fs.readFileSync(this.adminFile, 'utf8')); return String(Date.parse(c.updatedAt) || 'v1'); }
    catch (e) { return process.env.ADMIN_PASSWORD ? 'env' : 'v1'; }
  }
  issueToken() {
    const exp = Date.now() + SESSION_TTL;
    const payload = 'admin.' + exp + '.' + this._epoch();
    return payload + '.' + this._sign(payload);
  }
  verifyToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== 'admin') return false;
    const payload = parts[0] + '.' + parts[1] + '.' + parts[2];
    const want = this._sign(payload);
    const got = parts[3];
    if (got.length !== want.length) return false;
    if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) return false;
    if (parts[2] !== this._epoch()) return false;
    return Number(parts[1]) > Date.now();
  }
  parseCookies(req) {
    const h = req.headers.cookie || '';
    const out = {};
    h.split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    });
    return out;
  }
  isAuthed(req) {
    return this.verifyToken(this.parseCookies(req)[COOKIE_NAME]);
  }
  cookieHeader(req, token, maxAgeSec) {
    const secure = (req.headers['x-forwarded-proto'] || '').includes('https') || req.socket.encrypted;
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` + (secure ? '; Secure' : '');
  }
  loginCookie(req) { return this.cookieHeader(req, this.issueToken(), Math.floor(SESSION_TTL / 1000)); }
  logoutCookie(req) { return this.cookieHeader(req, '', 0); }
}

/* 简单的内存滑动窗口限流（按 IP + 桶名） */
class RateLimiter {
  constructor() { this.map = new Map(); }
  hit(key, limit, windowMs) {
    const now = Date.now();
    let arr = this.map.get(key);
    if (!arr) { arr = []; this.map.set(key, arr); }
    while (arr.length && now - arr[0] > windowMs) arr.shift();
    if (arr.length >= limit) return false;
    arr.push(now);
    if (this.map.size > 5000) { // 防止内存无限增长
      for (const [k, v] of this.map) if (!v.length || now - v[v.length - 1] > windowMs) this.map.delete(k);
    }
    return true;
  }
}

module.exports = { Auth, RateLimiter, COOKIE_NAME };
