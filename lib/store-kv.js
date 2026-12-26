/*
 * 数据存储层 - EdgeOne Makers KV 版本（v1.2）
 * ------------------------------------------------------------
 * - 通过 EdgeOne Pages/Makers 的 KV 绑定（env.SURVEY_KV）持久化，容器本地仅作内存缓存
 * - KV key 仅允许字母/数字/下划线；id 中的连字符转换为下划线存储
 * - KV 无 list 接口 → 维护 resp_index（答卷编号数组）与 token_map（token → id）索引
 * - 单实例运行（min=max=1），内存缓存与 KV 最终一致；进程重启时从 KV 全量加载
 * - 接口与 lib/store.js 完全一致，server.js 通过 setStore 注入
 */
'use strict';

function kvId(id) { return String(id).replace(/-/g, '_'); }

class KvStore {
  constructor(kv, dataDir) {
    this.kv = kv;               // EdgeOne KV 绑定对象：get/put/delete
    this.dataDir = dataDir;     // 容器临时目录（仅缓存，非权威数据）
    this.records = [];
    this.byId = new Map();
    this.byToken = new Map();
    this.sessions = {};
    this.optins = [];
    this._loaded = false;
  }

  async init() {
    if (this._loaded) return;
    // 索引：答卷编号数组
    const idxRaw = await this.kv.get('resp_index');
    const ids = idxRaw ? JSON.parse(idxRaw) : [];
    const chunks = [];
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      const vals = await Promise.all(batch.map(id => this.kv.get('resp_' + kvId(id))));
      vals.forEach((v, j) => { if (v) { try { chunks.push(JSON.parse(v)); } catch (e) { /* 跳过损坏记录 */ } } });
    }
    this.records = chunks;
    this.records.forEach(r => {
      this.byId.set(r.id, r);
      if (r.token) this.byToken.set(r.token, r);
    });
    // 会话
    const sess = await this.kv.get('sessions');
    this.sessions = sess ? JSON.parse(sess) : {};
    // 意愿登记
    const optRaw = await this.kv.get('optins');
    this.optins = optRaw ? JSON.parse(optRaw) : [];
    this._loaded = true;
    console.log('[store-kv] 已加载答卷:', this.records.length);
  }

  async _saveIndex(excludeIds) {
    // 合并远端索引：Netlify Functions 多实例/外部导入时，避免用本实例内存里的旧索引覆盖新记录
    const ids = this.records.map(r => r.id);
    const seen = new Set(ids);
    try {
      const raw = await this.kv.get('resp_index');
      const remote = raw ? JSON.parse(raw) : [];
      if (Array.isArray(remote)) {
        for (const id of remote) {
          if (!seen.has(id) && !(excludeIds && excludeIds.has(id))) { ids.push(id); seen.add(id); }
        }
      }
    } catch (e) { /* 首次或索引损坏时以内存索引为准 */ }
    await this.kv.put('resp_index', JSON.stringify(ids));
  }

  all() { return this.records; }
  findById(id) { return this.byId.get(id) || null; }
  findByToken(token) { return (token && this.byToken.get(token)) || null; }

  async append(record) {
    const exist = record.token ? this.byToken.get(record.token) : null;
    if (exist) return exist; // 唯一约束：同 token 幂等
    this.records.push(record);
    this.byId.set(record.id, record);
    if (record.token) this.byToken.set(record.token, record);
    await this.kv.put('resp_' + kvId(record.id), JSON.stringify(record));
    await this._saveIndex();
    return record;
  }

  async _update(rec) {
    await this.kv.put('resp_' + kvId(rec.id), JSON.stringify(rec));
    return rec;
  }

  setTest(id, test, note) {
    const rec = this.findById(id);
    if (!rec) return Promise.resolve(null);
    rec.test = !!test;
    if (test) {
      if (note !== undefined) rec.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      rec.testMarkedAt = new Date().toISOString();
    } else {
      delete rec.testNote;
      delete rec.testMarkedAt;
    }
    return this._update(rec);
  }

  setMark(id, action, note) {
    const rec = this.findById(id);
    if (!rec) return Promise.resolve(null);
    const now = new Date().toISOString();
    if (!Array.isArray(rec.markHistory)) rec.markHistory = [];
    if (action === 'test') {
      rec.test = true;
      if (note !== undefined) rec.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      rec.testMarkedAt = now;
    } else if (action === 'formal') {
      rec.test = false;
      delete rec.testNote;
      delete rec.testMarkedAt;
    } else if (action === 'review') {
      rec.manualReview = true;
      if (note !== undefined) rec.manualReviewNote = String(note == null ? '' : note).trim().slice(0, 200);
      rec.manualReviewAt = now;
    } else if (action === 'formalFromReview') {
      rec.manualReview = false;
      delete rec.manualReviewNote;
      delete rec.manualReviewAt;
    } else if (action === 'invalid') {
      rec._prevValid = rec.valid !== false;
      rec.valid = false;
      rec.invalidReasons = ['管理员手动标记'];
      if (note) rec.invalidNote = String(note).trim().slice(0, 200);
    } else if (action === 'restore') {
      if (rec._prevValid !== undefined) rec.valid = rec._prevValid;
      else rec.valid = true;
      rec.invalidReasons = (rec.invalidReasons || []).filter(r => r !== '管理员手动标记');
      delete rec.invalidNote;
      delete rec._prevValid;
    }
    rec.markHistory.push({ at: now, action, note: note || null });
    return this._update(rec);
  }

  setTiming(id, ev) {
    const rec = this.findById(id);
    if (!rec) return Promise.resolve(null);
    Object.assign(rec, {
      surveyStartedAt: ev.surveyStartedAt,
      elapsedSeconds: ev.elapsedSeconds,
      activeSeconds: ev.activeSeconds,
      timeQualityFlag: ev.flag,
      timeQualityNote: ev.note,
      timingRaw: ev.raw
    });
    if (ev.answeredCount !== undefined) {
      rec.answeredCount = ev.answeredCount;
      rec.applicableCount = ev.applicableCount;
      rec.completeness = ev.completeness;
      rec.qualityFlag = ev.qualityFlag;
      rec.qualitySignals = ev.qualitySignals;
    }
    return this._update(rec);
  }

  deleteIds(ids) {
    const set = new Set(ids);
    let removed = 0;
    ids.forEach(id => {
      const rec = this.byId.get(id);
      if (!rec) return;
      this.records = this.records.filter(r => r.id !== id);
      this.byId.delete(id);
      if (rec.token) this.byToken.delete(rec.token);
      removed++;
    });
    return this._saveIndex(set).then(() => removed);
  }

  deleteInvalid() {
    const kept = this.records.filter(r => r.valid === true && !r.test);
    const removed = this.records.length - kept.length;
    const removedIds = new Set(this.records.filter(r => !kept.includes(r)).map(r => r.id));
    this.records = kept;
    this.byId.clear();
    this.byToken.clear();
    this.records.forEach(r => { this.byId.set(r.id, r); if (r.token) this.byToken.set(r.token, r); });
    return this._saveIndex(removedIds).then(() => removed);
  }

  restore(records) {
    let added = 0;
    (Array.isArray(records) ? records : []).forEach(r => {
      if (!r || !r.id || !r.answers) return;
      if (this.byId.has(r.id)) return; // 按编号去重合并
      this.records.push(r);
      this.byId.set(r.id, r);
      if (r.token) this.byToken.set(r.token, r);
      added++;
    });
    if (!added) return Promise.resolve(0);
    return Promise.all(this.records.map(r => this.kv.put('resp_' + kvId(r.id), JSON.stringify(r))))
      .then(() => this._saveIndex())
      .then(() => added);
  }

  /* ---- 通用键值设置（管理员哈希 / 计时配置） ---- */
  async getSetting(key) {
    const v = await this.kv.get('setting_' + kvId(key));
    return v ? JSON.parse(v) : null;
  }
  async setSetting(key, value) {
    await this.kv.put('setting_' + kvId(key), JSON.stringify(value));
    return value;
  }

  /* ---- 会话与意愿登记 ---- */
  async putSession(sid, data) {
    this.sessions[sid] = Object.assign({}, this.sessions[sid] || {}, data, { sid });
    await this.kv.put('sessions', JSON.stringify(this.sessions));
    return this.sessions[sid];
  }
  async getSession(sid) { return this.sessions[sid] || null; }
  listSessions() { return Object.values(this.sessions); }
  async appendOptin(rec) {
    this.optins.push(rec);
    await this.kv.put('optins', JSON.stringify(this.optins.slice(-5000)));
    return rec;
  }
  async listOptins(limit) { return this.optins.slice(-(limit || 200)).reverse(); }
  async deleteOptin(id) {
    const before = this.optins.length;
    this.optins = this.optins.filter(o => o.id !== id);
    await this.kv.put('optins', JSON.stringify(this.optins));
    return before - this.optins.length;
  }

  /* ---- 备份（管理员下载） ---- */
  backup() {
    return {
      exportedAt: new Date().toISOString(),
      count: this.records.length,
      records: this.records.slice(),
      optins: this.optins.slice(),
      store: 'edgeone-kv'
    };
  }

  /** 服务器端快照（KV 模式下即全量 JSON，与备份一致） */
  snapshotFile() { return null; }
}

module.exports = { KvStore };
