'use strict';

/*
 * Netlify Functions v2 entry.
 * Reuses server.js handleRequest() through a minimal Node req/res shim so all
 * existing routes (API, admin HTML, schema/logic JS) run unchanged.
 */
const { Readable, Writable } = require('node:stream');
const { initApp, handleRequest } = require('../../server.js');

let ready = null;

function makeResponse() {
  const headerMap = new Map();
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, callback) {
      res.headersSent = true;
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding || 'utf8'));
      }
      callback();
    }
  });
  res.statusCode = 200;
  res.headersSent = false;
  res.setHeader = function setHeader(key, value) {
    headerMap.set(String(key).toLowerCase(), value);
  };
  res.getHeader = function getHeader(key) {
    return headerMap.get(String(key).toLowerCase());
  };
  res.removeHeader = function removeHeader(key) {
    headerMap.delete(String(key).toLowerCase());
  };
  res.writeHead = function writeHead(status, reasonOrHeaders, maybeHeaders) {
    this.statusCode = status;
    this.headersSent = true;
    const hdrs = (reasonOrHeaders && typeof reasonOrHeaders === 'object') ? reasonOrHeaders : maybeHeaders;
    if (hdrs) {
      for (const key of Object.keys(hdrs)) this.setHeader(key, hdrs[key]);
    }
    return this;
  };

  return {
    res,
    toResponse() {
      const headers = new Headers();
      for (const [key, value] of headerMap.entries()) {
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, String(v));
        } else if (value !== undefined) {
          headers.set(key, String(value));
        }
      }
      const body = Buffer.concat(chunks);
      const status = res.statusCode;
      const empty = status === 204 || status === 304 || body.length === 0;
      return new Response(empty ? null : body, { status, headers });
    }
  };
}

exports.default = async (request) => {
  ready = ready || initApp();
  await ready;

  const url = new URL(request.url);
  let bodyBuffer = Buffer.alloc(0);
  if (request.body) {
    const arrayBuffer = await request.arrayBuffer();
    bodyBuffer = Buffer.from(arrayBuffer);
  }

  const nodeReq = Readable.from(bodyBuffer.length ? [bodyBuffer] : []);
  nodeReq.method = request.method;
  nodeReq.url = url.pathname + url.search;
  nodeReq.headers = {};
  for (const [key, value] of request.headers.entries()) nodeReq.headers[key.toLowerCase()] = value;
  nodeReq.socket = { remoteAddress: (nodeReq.headers['x-forwarded-for'] || '127.0.0.1').split(',')[0].trim() };

  const shim = makeResponse();
  try {
    await handleRequest(nodeReq, shim.res);
  } catch (e) {
    console.error('[netlify] unhandled error:', e);
    if (!shim.res.headersSent) {
      shim.res.statusCode = 500;
      shim.res.setHeader('Content-Type', 'application/json; charset=utf-8');
      shim.res.end(JSON.stringify({ ok: false, error: '服务器内部错误，请稍后重试' }));
    }
  }
  return shim.toResponse();
};

// Routes handled by this function; static pages in public/ are served by Netlify.
exports.config = {
  path: [
    '/api/*',
    '/manage-9qk4x2m7',
    '/manage-9qk4x2m7/*'
  ]
};
