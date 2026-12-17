/*
 * 数据存储层 - WorkBuddy Cloud Service（PostgreSQL / PostgREST）
 * ------------------------------------------------------------
 * 通过 @tencent-ai/workbuddy-cloud-sdk 使用当前应用的云数据库。
 * 接口与 lib/store.js / lib/store-pg.js 完全一致，server.js 通过 setStore 或直接选择。
 *
 * 表结构：
 *   survey_responses(id text PK, token text UNIQUE, submitted_at timestamptz,
 *                    ts bigint, valid bool, test bool, data jsonb)
 *   survey_settings(key text PK, value jsonb, updated_at timestamptz)
 *
 * 安全：endpoint / publishableKey 只放在服务端环境变量中，不下发到浏览器。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const CHUNK = 500;

function unwrap(res, action) {
  if (!res) throw new Error(action + '：无响应');
  if (res.error) {
    const e = new Error(res.error.message || action + '失败');
    e.code = res.error.code || res.error.status;
    e.status = res.status;
    throw e;
  }
  if (res.success === false) throw new Error(action + '失败（HTTP ' + res.status + '）');
  return res.data;
}

class WorkbuddyCloudStore {
  constructor(endpoint, publishableKey, dataDir) {
    if (!endpoint || !publishableKey) throw new Error('缺少 WorkBuddy Cloud 配置');
    const { createWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk');
    this.cloud = createWorkBuddyCloud({ endpoint, publishableKey });
    this.records = [];
    this.backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.backupDir, { recursive: true });
  }

  async init() {
    const all = [];
    for (let from = 0; ; from += CHUNK) {
      const res = await this.cloud.database
        .from('survey_responses')
        .select('data')
        .order('ts', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + CHUNK - 1);
      const rows = unwrap(res, '读取答卷') || [];
      rows.forEach(row => { if (row && row.data && row.data.id) all.push(row.data); });
      if (rows.length < CHUNK) break;
    }
    this.records = all;
    return this;
  }

  all() { return this.records; }
  findById(id) { return this.records.find(r => r.id === id) || null; }
  findByToken(token) { return (token && this.records.find(r => r.token === token)) || null; }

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

  async _writeRecord(rec) {
    const row = this._row(rec);
    unwrap(await this.cloud.database.from('survey_responses').update({
      token: row.token, submitted_at: row.submitted_at, ts: row.ts,
      valid: row.valid, test: row.test, data: row.data
    }).eq('id', rec.id), '更新答卷');
    return rec;
  }

  _syncLocal(rec, next) {
    Object.keys(rec).forEach(k => { if (!(k in next)) delete rec[k]; });
    Object.assign(rec, next);
  }

  async append(record) {
    try {
      unwrap(await this.cloud.database.from('survey_responses').insert(this._row(record)), '写入答卷');
      this.records.push(record);
      return record;
    } catch (e) {
      if ((e.code === '23505' || String(e.message || '').includes('duplicate key')) && record.token) {
        const existing = await this.findByTokenRemote(record.token);
        if (existing) {
          if (!this.findById(existing.id)) this.records.push(existing);
          return existing;
        }
      }
      throw e;
    }
  }

  async findByTokenRemote(token) {
    if (!token) return null;
    const rows = unwrap(await this.cloud.database.from('survey_responses').select('data').eq('token', token).limit(1), '查询答卷') || [];
    return rows[0] && rows[0].data ? rows[0].data : null;
  }

  async setMark(id, action, note) {
    const rec = this.findById(id);
    if (!rec) return null;
    const next = Object.assign({}, rec);
    const now = new Date().toISOString();
    if (!Array.isArray(next.markHistory)) next.markHistory = [];
    if (action === 'test') {
      next.test = true;
      if (note !== undefined) next.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.testMarkedAt = now;
    } else if (action === 'formal') {
      next.test = false;
      delete next.testNote; delete next.testMarkedAt;
    } else if (action === 'review') {
      next.manualReview = true;
      if (note !== undefined) next.manualReviewNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.manualReviewAt = now;
    } else if (action === 'formalFromReview') {
      next.manualReview = false;
      delete next.manualReviewNote; delete next.manualReviewAt;
    } else if (action === 'invalid') {
      next._prevValid = next.valid !== false;
      next.valid = false;
      next.invalidReasons = ['管理员手动标记'];
      if (note) next.invalidNote = String(note).trim().slice(0, 200);
    } else if (action === 'restore') {
      next.valid = next._prevValid !== undefined ? next._prevValid : true;
      next.invalidReasons = (next.invalidReasons || []).filter(r => r !== '管理员手动标记');
      delete next.invalidNote; delete next._prevValid;
    }
    next.markHistory = next.markHistory.concat([{ at: now, action, note: note || null }]);
    await this._writeRecord(next);
    this._syncLocal(rec, next);
    return rec;
  }

  async setTest(id, test, note) {
    const rec = this.findById(id);
    if (!rec) return null;
    const next = Object.assign({}, rec, { test: !!test });
    if (test) {
      if (note !== undefined) next.testNote = String(note == null ? '' : note).trim().slice(0, 200);
      next.testMarkedAt = new Date().toISOString();
    } else { delete next.testNote; delete next.testMarkedAt; }
    await this._writeRecord(next);
    this._syncLocal(rec, next);
    return rec;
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
    if (ev.answeredCount !== undefined) {
      next.answeredCount = ev.answeredCount;
      next.applicableCount = ev.applicableCount;
      next.completeness = ev.completeness;
      next.qualityFlag = ev.qualityFlag;
      next.qualitySignals = ev.qualitySignals;
    }
    await this._writeRecord(next);
    this._syncLocal(rec, next);
    return rec;
  }

  async deleteIds(ids) {
    const set = new Set(ids);
    const existing = this.records.filter(r => set.has(r.id)).map(r => r.id);
    if (!existing.length) return 0;
    for (let i = 0; i < existing.length; i += 100) {
      const batch = existing.slice(i, i + 100);
      unwrap(await this.cloud.database.from('survey_responses').delete().in('id', batch), '删除答卷');
    }
    this.records = this.records.filter(r => !set.has(r.id));
    return existing.length;
  }

  async deleteInvalid() {
    return this.deleteIds(this.records.filter(r => r.valid !== true || r.test).map(r => r.id));
  }

  async restore(records) {
    if (!Array.isArray(records)) throw new Error('备份格式不正确');
    const have = new Set(this.records.map(r => r.id));
    let added = 0;
    for (const r of records) {
      if (!r || typeof r.id !== 'string' || typeof r.submittedAt !== 'string' || !r.answers || have.has(r.id)) continue;
      try {
        unwrap(await this.cloud.database.from('survey_responses').insert(this._row(r)), '导入答卷');
        this.records.push(r); have.add(r.id); added++;
      } catch (e) {
        if (e.code !== '23505' && !String(e.message || '').includes('duplicate key')) throw e;
      }
    }
    return added;
  }

  /* ---- settings：管理员哈希、计时配置、会话、意愿登记 ---- */
  async getSetting(key) {
    const rows = unwrap(await this.cloud.database.from('survey_settings').select('value').eq('key', key).limit(1), '读取设置') || [];
    return rows[0] && Object.prototype.hasOwnProperty.call(rows[0], 'value') ? rows[0].value : null;
  }

  async setSetting(key, value) {
    unwrap(await this.cloud.database.from('survey_settings').upsert({
      key, value, updated_at: new Date().toISOString()
    }), '保存设置');
    return value;
  }

  async putSession(sid, data) {
    const cur = (await this.getSetting('sessions')) || {};
    cur[sid] = Object.assign({}, cur[sid] || {}, data, { sid });
    await this.setSetting('sessions', cur);
    return cur[sid];
  }
  async getSession(sid) { const cur = (await this.getSetting('sessions')) || {}; return cur[sid] || null; }
  async listSessions() { const cur = (await this.getSetting('sessions')) || {}; return Object.values(cur); }

  async appendOptin(rec) {
    const cur = (await this.getSetting('optins')) || [];
    cur.push(rec);
    await this.setSetting('optins', cur.slice(-5000));
    return rec;
  }
  async listOptins(limit) { const cur = (await this.getSetting('optins')) || []; return cur.slice(-(limit || 200)).reverse(); }
  async deleteOptin(id) {
    const cur = (await this.getSetting('optins')) || [];
    const next = cur.filter(o => o.id !== id);
    await this.setSetting('optins', next);
    return cur.length - next.length;
  }

  backup() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `ai-survey-backup-${stamp}.json`;
    const file = path.join(this.backupDir, name);
    fs.writeFileSync(file, JSON.stringify({
      exportedAt: new Date().toISOString(), version: 'v1.2', count: this.records.length,
      records: this.records, optins: (this.optinsCache || []).slice(), store: 'workbuddy-cloud'
    }, null, 1), 'utf8');
    return { name, file, count: this.records.length };
  }

  snapshotFile() { return null; }
}

module.exports = { WorkbuddyCloudStore };
