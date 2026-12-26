/*
 * 数据存储层 - Netlify Blobs 版本
 * ------------------------------------------------------------
 * 复用 KvStore 的键值索引实现（答卷逐条保存、设置、会话、意愿登记）。
 * 在 Netlify Functions 运行时中自动读取站点凭据；无需额外配置店 ID/Token。
 * 可通过 SURVEY_BLOBS_NAME 修改 store 名称，默认 ai-survey。
 */
'use strict';
const { getStore } = require('@netlify/blobs');
const { KvStore } = require('./store-kv.js');

class NetlifyBlobsStore extends KvStore {
  constructor(dataDir) {
    const blobs = getStore({
      name: process.env.SURVEY_BLOBS_NAME || 'ai-survey',
      consistency: 'strong'
    });
    const kv = {
      get(key) {
        return blobs.get(key, { type: 'text' });
      },
      put(key, value) {
        return blobs.set(key, value);
      },
      delete(key) {
        return blobs.delete(key);
      }
    };
    super(kv, dataDir);
    this.storeName = 'netlify-blobs';
  }

  backup() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `ai-survey-backup-${stamp}.json`;
    return {
      name,
      exportedAt: new Date().toISOString(),
      count: this.records.length,
      records: this.records.slice(),
      optins: this.optins.slice(),
      store: 'netlify-blobs'
    };
  }

  snapshotFile() { return null; }
}

module.exports = { NetlifyBlobsStore };
