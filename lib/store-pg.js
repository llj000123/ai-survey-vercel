/*
 * 数据存储层 - CloudBase PostgreSQL 版本（通过 PostgREST HTTP 接口，零依赖）
 * ------------------------------------------------------------
 * 仅当环境变量 SURVEY_PG_URL 与 SURVEY_PG_KEY 同时设置时启用（部署到腾讯云 CloudBase 时配置）。
 * 未设置时 server.js 使用本地文件存储 lib/store.js（本地开发 / 测试）。
 *
 * 表结构见 docs/schema.postgresql.sql：
 *   survey_responses(id text PK, token text UNIQUE, submitted_at timestamptz, ts bigint,
 *                    valid boolean, test boolean, data jsonb)
 * - 服务启动时把全部答卷载入内存（读多写少，统计/导出直接用内存）
 * - 所有写操作同步落到 PostgreSQL；唯一约束保证多实例下 token 不会重复
 * - 单实例运行（云托管 min=max=1）即可保证内存与数据库一致
 */
'use strict';
const fs = require('fs');
const path = require('path');

const CHUNK = 500;

class PgStore {
  constructor(baseUrl, apiKey, dataDir) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.tableUrl = this.baseUrl + '/survey_responses';
    this.backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.backupDir, { recursive: true });
    this.records = [];
  }

  async _req(method, pathAndQuery, body, extraHeaders) {
    const headers = Object.assign({
      'Authorization': 'Bearer ' + this.apiKey,
      'Accept': 'application/json'
    }, extraHeaders || {});
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const resp = await fetch(this.tableUrl + (pathAndQuery || ''), { method, headers, body: payload });
    const text = await resp.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (!resp.ok) {
      const err = new Error('PostgreSQL 请求失败(' + resp.status + '): ' + (typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data || {}).slice(0, 200)));
      err.status = resp.status;
      err.body = data;
      throw err;
    }
    return { status: resp.status, data };
  }

  // ---- 通用键值设置（survey_settings 表：管理员密码哈希等） ----
  async getSetting(key) {
    const url = this.baseUrl + '/survey_settings?key=eq.' + encodeURIComponent(key) + '&select=value&limit=1';
    const resp = await fetch(url, { headers: { 'Authorization': 'Bearer ' + this.apiKey, 'Accept': 'application/json' } });
    if (!resp.ok) throw new Error('读取云端设置失败(' + resp.status + ')');
    const rows = await resp.json();
    return Array.isArray(rows) && rows[0] ? rows[0].value : null;
  }

  async setSetting(key, value) {
    const resp = await fetch(this.baseUrl + '/survey_settings', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + this.apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ key: key, value: value, updated_at: new Date().toISOString() })
    });
    if (!resp.ok) throw new Error('保存云端设置失败(' + resp.status + ')');
  }

  async init() {
    // 分页拉取全部答卷（PostgREST 单次返回数量可能受限）
    const all = [];
    for (let offset = 0; ; offset += CHUNK) {
      const r = await this._req('GET', `?select=data&order=ts.asc,id.asc&limit=${CHUNK}&offset=${offset}`);
      const rows = Array.isArray(r.data) ? r.data : [];
      rows.forEach(row => { if (row && row.data && row.data.id) all.push(row.data); });
      if (rows.length < CHUNK) break;
    }
    this.records = all;
  }

  all() { return this.records; }

  findById(id) { return this.records.find(r => r.id === id) || null; }

  findByToken(token) {
    if (!token) return null;
    return this.records.find(r => r.token === token) || null;
  }

  _row(record) {
    return {
      id: record.id,
      token: record.token || null,
      submitted_at: record.submittedAt,
      ts: record.ts || Date.parse(record.submittedAt) || Date.now(),
      valid: record.valid !== false,
      test: !!record.test,
      data: record
    };
  }

  async append(record) {
    try {
      await this._req('POST', '', this._row(record), { 'Prefer': 'return=minimal' });
      this.records.push(record);
      return record;
    } catch (e) {
      // 唯一约束冲突（同一 token 并发重复提交）：读回已有记录作为幂等结果
      if (e.status === 409 && record.token) {
        const r = await this._req('GET', `?token=eq.${encodeURIComponent(record.token)}&select=data&limit=1`);
        const row = Array.isArray(r.data) ? r.data[0] : null;
        if (row && row.data) {
          if (!this.findById(row.data.id)) this.records.push(row.data);
          return row.data;
        }
      }
      throw e;
    }
  }

  /** v1.2 人工标记（带留痕）：只改标记字段，不动原始答案与提交时间 */
  async setMark(id, action, note) {
    const rec = this.findById(id);
    if (!rec) return null;
    const now = new Date().toISOString();
    const next = Object.assign({}, rec);
    if (!Array.isArray(next.markHistory)) next.markHistory = [];
    if (action === 'test') {
      next.test = true;
      if (note !== undefined) next.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.testMarkedAt = now;
    } else if (action === 'formal') {
      next.test = false;
      delete next.testNote;
      delete next.testMarkedAt;
    } else if (action === 'review') {
      next.manualReview = true;
      if (note !== undefined) next.manualReviewNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.manualReviewAt = now;
    } else if (action === 'formalFromReview') {
      next.manualReview = false;
      delete next.manualReviewNote;
      delete next.manualReviewAt;
    } else if (action === 'invalid') {
      next._prevValid = next.valid !== false;
      next.valid = false;
      next.invalidReasons = ['管理员手动标记'];
      if (note) next.invalidNote = String(note).trim().slice(0, 200);
    } else if (action === 'restore') {
      if (next._prevValid !== undefined) next.valid = next._prevValid;
      else next.valid = true;
      next.invalidReasons = (next.invalidReasons || []).filter(r => r !== '管理员手动标记');
      delete next.invalidNote;
      delete next._prevValid;
    }
    next.markHistory = next.markHistory.concat([{ at: now, action: action, note: note || null }]);
    await this._req('PATCH', `?id=eq.${encodeURIComponent(id)}`, { test: !!next.test, valid: next.valid !== false, data: next }, { 'Prefer': 'return=minimal' });
    Object.keys(rec).forEach(k => { if (!(k in next)) delete rec[k]; });
    Object.assign(rec, next);
    return rec;
  }

  /** 更新一份答卷的计时评估字段（重算标记使用）；返回更新后的记录或 null */
  /* ---- v1.2：填写会话与意愿登记（存 survey_settings，量小够用） ---- */
  async putSession(sid, data) {
    const cur = (await this.getSetting('sessions')) || {};
    cur[sid] = Object.assign({}, cur[sid] || {}, data, { sid });
    await this.setSetting('sessions', cur);
    return cur[sid];
  }
  async getSession(sid) {
    const cur = (await this.getSetting('sessions')) || {};
    return cur[sid] || null;
  }
  async listSessions() {
    const cur = (await this.getSetting('sessions')) || {};
    return Object.values(cur);
  }
  async appendOptin(rec) {
    const cur = (await this.getSetting('optins')) || [];
    cur.push(rec);
    await this.setSetting('optins', cur.slice(-5000));
    return rec;
  }
  async listOptins(limit) {
    const cur = (await this.getSetting('optins')) || [];
    return cur.slice(-(limit || 200)).reverse();
  }
  async deleteOptin(id) {
    const cur = (await this.getSetting('optins')) || [];
    const next = cur.filter(o => o.id !== id);
    await this.setSetting('optins', next);
    return cur.length - next.length;
  }

  async setTiming(id, ev) {
    const rec = this.findById(id);
    if (!rec) return null;
    const next = Object.assign({}, rec, {
      surveyStartedAt: ev.surveyStartedAt,
      elapsedSeconds: ev.elapsedSeconds,
      activeSeconds: ev.activeSeconds,
      timeQualityFlag: ev.flag,
      timeQualityNote: ev.note,
      timingRaw: ev.raw
    });
    // 计时字段保存在 data JSONB 内，无需修改表结构；可用 data->>'timeQualityFlag' 查询
    await this._req('PATCH', `?id=eq.${encodeURIComponent(id)}`, { data: next }, { 'Prefer': 'return=minimal' });
    Object.keys(rec).forEach(k => { if (!(k in next)) delete rec[k]; });
    Object.assign(rec, next);
    return rec;
  }

  async setTest(id, test, note) {
    const rec = this.findById(id);
    if (!rec) return null;
    const next = Object.assign({}, rec, { test: !!test });
    if (test) {
      if (note !== undefined) next.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.testMarkedAt = new Date().toISOString();
    } else {
      delete next.testNote;
      delete next.testMarkedAt;
    }
    await this._req('PATCH', `?id=eq.${encodeURIComponent(id)}`, { test: !!test, data: next }, { 'Prefer': 'return=minimal' });
    // 同步内存对象，保持字段与云端一致
    Object.keys(rec).forEach(k => { if (!(k in next)) delete rec[k]; });
    Object.assign(rec, next);
    return rec;
  }

  async deleteIds(ids) {
    const set = new Set(ids);
    const existing = this.records.filter(r => set.has(r.id)).map(r => r.id);
    if (!existing.length) return 0;
    // 分批删除，避免 URL 过长
    for (let i = 0; i < existing.length; i += 100) {
      const batch = existing.slice(i, i + 100);
      const filter = `?id=in.(${batch.map(x => '"' + x.replace(/"/g, '') + '"').join(',')})`;
      await this._req('DELETE', filter, undefined, { 'Prefer': 'return=minimal' });
    }
    this.records = this.records.filter(r => !set.has(r.id));
    return existing.length;
  }

  async deleteInvalid() {
    const ids = this.records.filter(r => r.valid !== true || r.test).map(r => r.id);
    return this.deleteIds(ids);
  }

  backup() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `ai-survey-backup-${stamp}.json`;
    const file = path.join(this.backupDir, name);
    fs.writeFileSync(file, JSON.stringify({
      exportedAt: new Date().toISOString(), version: 'v1.0', count: this.records.length, records: this.records
    }, null, 1), 'utf8');
    return { name, file, count: this.records.length };
  }

  async restore(records) {
    if (!Array.isArray(records)) throw new Error('备份格式不正确');
    const have = new Set(this.records.map(r => r.id));
    const fresh = [];
    for (const r of records) {
      if (r && typeof r.id === 'string' && typeof r.submittedAt === 'string' && r.answers && !have.has(r.id)) {
        fresh.push(r); have.add(r.id);
      }
    }
    let added = 0;
    for (let i = 0; i < fresh.length; i += 100) {
      const batch = fresh.slice(i, i + 100);
      await this._req('POST', '', batch.map(r => this._row(r)), { 'Prefer': 'return=minimal,resolution=ignore-duplicates' });
      batch.forEach(r => { if (!this.findById(r.id)) { this.records.push(r); } });
      added += batch.length;
    }
    return added;
  }
}

module.exports = { PgStore };
