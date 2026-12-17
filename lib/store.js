/*
 * 数据存储层（零依赖、文件型）
 * ------------------------------------------------------------
 * - 正式答卷：dataDir/responses.jsonl，每行一条 JSON，追加写入
 * - 启动时整体加载到内存，读多写少场景足够（数千~数万份答卷无压力）
 * - 所有写操作先写临时文件再原子 rename，避免进程中断产生半截文件
 * - 部署到 WorkBuddy 托管时 dataDir 取环境变量 DATA_DIR，未设置则为项目下 ./data
 */
'use strict';
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'responses.jsonl');
    this.backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.backupDir, { recursive: true });
    this.records = [];
    this.sessionsFile = path.join(dataDir, 'sessions.json');
    this.optinsFile = path.join(dataDir, 'optins.jsonl');
    this._load();
    this._loadAux();
  }

  /* ---- v1.2：填写会话（服务端生成开始时间）与后续参与意愿登记 ---- */
  _loadAux() {
    this.sessions = {};
    try { this.sessions = JSON.parse(fs.readFileSync(this.sessionsFile, 'utf8')) || {}; } catch (e) { /* 首次不存在 */ }
    this.optins = [];
    try {
      this.optins = fs.readFileSync(this.optinsFile, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
    } catch (e) { /* 首次不存在 */ }
  }
  putSession(sid, data) {
    this.sessions[sid] = Object.assign({}, this.sessions[sid] || {}, data, { sid });
    try { fs.writeFileSync(this.sessionsFile, JSON.stringify(this.sessions), 'utf8'); } catch (e) { /* 内存兜底 */ }
    return this.sessions[sid];
  }
  getSession(sid) { return this.sessions[sid] || null; }
  listSessions() { return Object.values(this.sessions); }
  appendOptin(rec) {
    this.optins.push(rec);
    try { fs.appendFileSync(this.optinsFile, JSON.stringify(rec) + '\n', 'utf8'); } catch (e) { /* 内存兜底 */ }
    return rec;
  }
  listOptins(limit) {
    const out = this.optins.slice(-(limit || 200)).reverse();
    return out;
  }
  deleteOptin(id) {
    const before = this.optins.length;
    this.optins = this.optins.filter(o => o.id !== id);
    if (this.optins.length !== before) {
      try {
        const tmp = this.optinsFile + '.tmp';
        fs.writeFileSync(tmp, this.optins.map(o => JSON.stringify(o)).join('\n') + (this.optins.length ? '\n' : ''), 'utf8');
        fs.renameSync(tmp, this.optinsFile);
      } catch (e) { /* ignore */ }
    }
    return before - this.optins.length;
  }

  _load() {
    if (!fs.existsSync(this.file)) { this.records = []; return; }
    const lines = fs.readFileSync(this.file, 'utf8').split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r && r.id) out.push(r);
      } catch (e) {
        // 跳过损坏行（保留原文件，不做破坏性修改）
        console.error('[store] 跳过损坏记录行:', e.message);
      }
    }
    this.records = out;
  }

  _rewrite(records) {
    const tmp = this.file + '.tmp';
    const body = records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, this.file);
    this.records = records;
  }

  all() { return this.records; }

  findById(id) { return this.records.find(r => r.id === id) || null; }

  findByToken(token) {
    if (!token) return null;
    return this.records.find(r => r.token === token) || null;
  }

  append(record) {
    fs.appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8');
    this.records.push(record);
    return record;
  }

  /** 标记/恢复测试数据（写入 test 布尔、备注 testNote、标记时间 testMarkedAt；恢复正式时清理备注字段） */
  setTest(id, test, note) {
    const rec = this.findById(id);
    if (!rec) return null;
    if (test) {
      rec.test = true;
      if (note !== undefined) rec.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      rec.testMarkedAt = new Date().toISOString();
    } else {
      rec.test = false;
      delete rec.testNote;
      delete rec.testMarkedAt;
    }
    this._rewrite(this.records.slice());
    return rec;
  }

  /**
   * v1.2 人工标记（带留痕）：action = test | formal | review | formalFromReview | invalid | restore
   * 只改标记字段，不动原始答案与提交时间；每次操作追加 markHistory
   */
  setMark(id, action, note) {
    const rec = this.findById(id);
    if (!rec) return null;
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
    rec.markHistory.push({ at: now, action: action, note: note || null });
    this._rewrite(this.records.slice());
    return rec;
  }

  /** 更新一份答卷的计时评估字段（重算标记使用）；返回更新后的记录或 null */
  setTiming(id, ev) {
    const rec = this.findById(id);
    if (!rec) return null;
    rec.surveyStartedAt = ev.surveyStartedAt;
    rec.elapsedSeconds = ev.elapsedSeconds;
    rec.activeSeconds = ev.activeSeconds;
    rec.timeQualityFlag = ev.flag;
    rec.timeQualityNote = ev.note;
    rec.timingRaw = ev.raw;
    this._rewrite(this.records.slice());
    return rec;
  }

  /** 删除指定答卷，返回删除条数 */
  deleteIds(ids) {
    const set = new Set(ids);
    const kept = this.records.filter(r => !set.has(r.id));
    const removed = this.records.length - kept.length;
    if (removed > 0) this._rewrite(kept);
    return removed;
  }

  /** 删除无效/测试答卷（有效且未标记测试的保留） */
  deleteInvalid() {
    const kept = this.records.filter(r => r.valid === true && !r.test);
    const removed = this.records.length - kept.length;
    if (removed > 0) this._rewrite(kept);
    return removed;
  }

  /** 备份：写出完整 JSON 文件（答卷 + 元信息），返回文件名 */
  backup() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `ai-survey-backup-${stamp}.json`;
    const file = path.join(this.backupDir, name);
    fs.writeFileSync(file, JSON.stringify({
      exportedAt: new Date().toISOString(),
      version: 'v1.0',
      count: this.records.length,
      records: this.records
    }, null, 1), 'utf8');
    return { name, file, count: this.records.length };
  }

  /** 从备份恢复：按 id 去重合并（已有 id 不覆盖），返回新增数量 */
  restore(records) {
    if (!Array.isArray(records)) throw new Error('备份格式不正确');
    const have = new Set(this.records.map(r => r.id));
    const merged = this.records.slice();
    let added = 0;
    for (const r of records) {
      if (r && typeof r.id === 'string' && typeof r.submittedAt === 'string' && r.answers && !have.has(r.id)) {
        merged.push(r); have.add(r.id); added++;
      }
    }
    if (added > 0) this._rewrite(merged);
    return added;
  }
}

module.exports = { Store };
