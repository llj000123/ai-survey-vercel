'use strict';
/*
 * Vercel Node.js Function 入口：复用 server.js 的 handleRequest（与本地同一逻辑路径）。
 * 数据存储走 WorkBuddy Cloud（env: SURVEY_WB_ENDPOINT / SURVEY_WB_KEY），
 * 函数文件系统只写 DATA_DIR=/tmp/ai-survey-data。
 */
const { initApp, handleRequest } = require('../server.js');

let ready = null;

module.exports = async (req, res) => {
  try {
    ready = ready || initApp();
    await ready;
    await handleRequest(req, res);
  } catch (e) {
    console.error('[vercel] 未处理错误:', e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: '服务器内部错误，请稍后重试' }));
    } else {
      try { res.end(); } catch (_) { /* ignore */ }
    }
  }
};
