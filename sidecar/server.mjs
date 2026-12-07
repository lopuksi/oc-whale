#!/usr/bin/env node
/**
 * OpenChamber 小鲸鱼 sidecar。
 *
 * 只监听 127.0.0.1，只读 opencode.db；提供余额 / 今日与近 7 天 / 峰谷 / 当前会话 / 每轮消耗。
 * 写接口（PUT /config）需要 X-Whale-Token，并且只接受本机来源（宿主页面 / localhost）。
 *
 * 启动：node sidecar/server.mjs
 * 环境变量：OC_WHALE_PORT（默认 47831）、OC_WHALE_DATA（默认 ../data）、OC_WHALE_LOG=quiet
 */
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { peakState, beijingDay, fmtCny, HOLIDAY_VALLEY } from './lib/pricing.mjs';
import { usageSummary, sessionInfo, latestTurn, activeSession, dbStatus, resetConnection } from './lib/store.mjs';
import { kimiQuota } from './lib/kimi.mjs';
import { getBalance, keyStatus, loadPersisted, balanceStatus, redact } from './lib/balance.mjs';
import { getPending, pendingStatus } from './lib/pending.mjs';
import { getVendors, readVendors, writeVendors, vendorsStatus, VENDOR_TEMPLATES } from './lib/vendors.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';
const HOST = '127.0.0.1';
const PORT = Number(process.env.OC_WHALE_PORT || 47831);
const DATA_DIR = resolve(process.env.OC_WHALE_DATA || join(HERE, '..', 'data'));
const QUIET = process.env.OC_WHALE_LOG === 'quiet';
const STARTED_AT = Date.now();

mkdirSync(DATA_DIR, { recursive: true });
loadPersisted(DATA_DIR);

// ---- 写接口令牌：随机生成、持久化到 data/write-token.txt，仅本机可读 ----
function writeToken() {
  const p = join(DATA_DIR, 'write-token.txt');
  try {
    const v = readFileSync(p, 'utf8').trim();
    if (v.length >= 32) return v;
  } catch {}
  const v = randomBytes(24).toString('hex');
  try { writeFileSync(p, v + '\n', { mode: 0o600 }); } catch {}
  return v;
}
const TOKEN = writeToken();
const TOKEN_HASH = createHash('sha256').update(TOKEN).digest('hex');

function log(...args) {
  if (QUIET) return;
  const line = args.map((a) => redact(typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  process.stdout.write(`[${new Date().toISOString()}] ${line}\n`);
}

function allowOrigin(origin) {
  if (!origin) return null;
  if (origin === 'openchamber-ui://app') return origin;
  try {
    const u = new URL(origin);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return origin;
  } catch {}
  return null;
}

function corsHeaders(origin) {
  // 桌面 openchamber-ui://app 或本机 http://127.0.0.1:PORT；其他站点一律不给 CORS 头
  const allow = allowOrigin(origin);
  const headers = {
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Whale-Token',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
    'Cache-Control': 'no-store',
  };
  if (allow) headers['Access-Control-Allow-Origin'] = allow;
  return headers;
}

function isLoopbackOrigin(origin) {
  if (!origin) return false;
  if (origin === 'openchamber-ui://app') return true;
  if (origin === 'null') return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

function send(res, status, body, origin, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...corsHeaders(origin),
    ...extraHeaders,
  });
  res.end(payload);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readConfig() {
  try {
    return JSON.parse(readFileSync(join(DATA_DIR, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const path = url.pathname;

  // DNS rebinding / 跨站探测防护：只接受本机 Host
  const hostHeader = String(req.headers.host || '');
  const hostOk = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHeader) || hostHeader === '';
  if (!hostOk) return send(res, 403, { ok: false, error: 'bad-host' }, origin);

  if (req.method === 'OPTIONS') {
    if (!isLoopbackOrigin(origin)) {
      return send(res, 403, { ok: false, error: 'origin-not-allowed' }, origin);
    }
    return send(res, 204, {}, origin);
  }

  try {
    if (req.method === 'GET') {
      if (path === '/health') {
        const db = dbStatus(DATA_DIR);
        const key = keyStatus(DATA_DIR);
        return send(res, 200, {
          ok: true,
          name: 'oc-whale-sidecar',
          version: VERSION,
          pid: process.pid,
          uptimeMs: Date.now() - STARTED_AT,
          port: PORT,
          db,
          key: { hasKey: key.hasKey, source: key.source },
          balance: balanceStatus(),
          pending: pendingStatus(),
          vendors: vendorsStatus(DATA_DIR),
          holidays: Object.keys(HOLIDAY_VALLEY).length,
        }, origin);
      }

      if (path === '/balance') {
        const force = url.searchParams.get('refresh') === '1';
        const data = await getBalance(DATA_DIR, { force });
        return send(res, 200, data, origin);
      }

      if (path === '/pending') {
        const sid = url.searchParams.get('sessionId');
        const data = await getPending();
        if (data.ok && sid) {
          return send(res, 200, { ...data, sessionId: sid, sessions: { [sid]: data.sessions[sid] || { permissions: [], forms: [] } } }, origin);
        }
        return send(res, 200, sid ? { ...data, sessionId: sid } : data, origin);
      }

      if (path === '/vendors') {
        const force = url.searchParams.get('refresh') === '1';
        const data = await getVendors(DATA_DIR, { force });
        return send(res, 200, { ...data, status: vendorsStatus(DATA_DIR) }, origin);
      }

      if (path === '/vendors/config') {
        return send(res, 200, { ok: true, ...readVendors(DATA_DIR) }, origin);
      }

      if (path === '/vendors/templates') {
        return send(res, 200, { ok: true, templates: VENDOR_TEMPLATES }, origin);
      }

      if (path === '/usage') {
        const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days') || 7)));
        return send(res, 200, usageSummary(DATA_DIR, days), origin);
      }

      if (path === '/peak') {
        const now = Date.now();
        const state = peakState(now);
        return send(res, 200, {
          ok: true,
          ...state,
          day: beijingDay(now),
          todayCostLabel: fmtCny(0),
        }, origin);
      }

      if (path === '/session/active') {
        return send(res, 200, activeSession(DATA_DIR), origin);
      }

      if (path === '/session') {
        const id = url.searchParams.get('id');
        if (!id) return send(res, 400, { ok: false, error: 'missing-id' }, origin);
        return send(res, 200, sessionInfo(DATA_DIR, id), origin);
      }

      if (path === '/turn') {
        const id = url.searchParams.get('id');
        const model = url.searchParams.get('model') || '';
        return send(res, 200, latestTurn(DATA_DIR, id, model), origin);
      }

      if (path === '/kimi/quota') {
        return kimiQuota(DATA_DIR).then((r) => send(res, 200, r, origin)).catch((err) => send(res, 500, { ok: false, error: String(err && err.message) }, origin));
      }

      if (path === '/config') {
        return send(res, 200, { ok: true, config: readConfig() }, origin);
      }

      if (path === '/snapshot') {
        const id = url.searchParams.get('sessionId');
        const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') || 7)));
        const [balance, usage, turn] = await Promise.all([
          getBalance(DATA_DIR),
          Promise.resolve(usageSummary(DATA_DIR, days)),
          Promise.resolve(latestTurn(DATA_DIR, id, url.searchParams.get('model') || '')),
        ]);
        return send(res, 200, {
          ok: true,
          now: Date.now(),
          balance,
          usage,
          peak: peakState(),
          session: id ? sessionInfo(DATA_DIR, id).session : null,
          turn: turn.turn,
          db: dbStatus(DATA_DIR),
        }, origin);
      }

      return send(res, 404, { ok: false, error: 'not-found', path }, origin);
    }

    if (req.method === 'PUT' && path === '/vendors') {
      if (!isLoopbackOrigin(origin)) return send(res, 403, { ok: false, error: 'origin-not-allowed' }, origin);
      const presented = String(req.headers['x-whale-token'] || '');
      if (presented && createHash('sha256').update(presented).digest('hex') !== TOKEN_HASH) {
        return send(res, 403, { ok: false, error: 'bad-token' }, origin);
      }
      const raw = await readBody(req, 256 * 1024);
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, { ok: false, error: 'bad-json' }, origin); }
      try {
        const saved = writeVendors(DATA_DIR, body && body.vendors);
        return send(res, 200, { ok: true, ...readVendors(DATA_DIR), saved: saved.vendors.length }, origin);
      } catch (err) {
        return send(res, 400, { ok: false, error: redact(err && err.message) }, origin);
      }
    }

    if (req.method === 'PUT' && path === '/config') {
      // 只允许本机宿主页面写入（sidecar 本身只监听 127.0.0.1；跨站页面过不了 CORS 预检）。
      if (!isLoopbackOrigin(origin)) return send(res, 403, { ok: false, error: 'origin-not-allowed' }, origin);
      const presented = String(req.headers['x-whale-token'] || '');
      if (presented && createHash('sha256').update(presented).digest('hex') !== TOKEN_HASH) {
        return send(res, 403, { ok: false, error: 'bad-token' }, origin);
      }
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, { ok: false, error: 'bad-json' }, origin); }
      const merged = { ...readConfig(), ...(body && typeof body === 'object' ? body : {}) };
      writeFileSync(join(DATA_DIR, 'config.json'), JSON.stringify(merged, null, 2), 'utf8');
      return send(res, 200, { ok: true, config: merged }, origin);
    }

    if (path.startsWith('/images/') && req.method === 'PUT') {
      if (!isLoopbackOrigin(origin)) return send(res, 403, { ok: false, error: 'origin-not-allowed' }, origin);
      const key = path.slice('/images/'.length).replace(/\.[a-z0-9]+$/i, '');
      if (!/^[a-z0-9_-]{1,24}$/i.test(key)) return send(res, 400, { ok: false, error: 'bad-key' }, origin);
      const raw = await readBody(req, 3 * 1024 * 1024);
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, { ok: false, error: 'bad-json' }, origin); }
      const dataUrl = String((body && body.dataUrl) || '');
      const m = /^data:image\/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
      if (!m) return send(res, 400, { ok: false, error: 'bad-image' }, origin);
      const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase() === 'svg+xml' ? 'svg' : m[1].toLowerCase();
      const dir = join(DATA_DIR, 'images');
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir)) {
        if (f.startsWith(key + '.')) { try { unlinkSync(join(dir, f)); } catch {} }
      }
      writeFileSync(join(dir, key + '.' + ext), Buffer.from(m[2], 'base64'));
      return send(res, 200, { ok: true, url: '/images/' + key + '.' + ext + '?v=' + Date.now() }, origin);
    }

    if (path.startsWith('/images/') && req.method === 'GET') {
      const name = path.slice('/images/'.length);
      if (!/^[a-z0-9_-]{1,24}\.(png|jpg|jpeg|webp|svg)$/i.test(name)) return send(res, 400, { ok: false, error: 'bad-name' }, origin);
      const file = join(DATA_DIR, 'images', name);
      if (!existsSync(file)) return send(res, 404, { ok: false, error: 'not-found' }, origin);
      const ext = name.split('.').pop().toLowerCase();
      const type = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      const buf = readFileSync(file);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
      res.end(buf);
      return;
    }

    if (path.startsWith('/images/') && req.method === 'DELETE') {
      if (!isLoopbackOrigin(origin)) return send(res, 403, { ok: false, error: 'origin-not-allowed' }, origin);
      const key = path.slice('/images/'.length).replace(/\.[a-z0-9]+$/i, '');
      if (!/^[a-z0-9_-]{1,24}$/i.test(key)) return send(res, 400, { ok: false, error: 'bad-key' }, origin);
      const dir = join(DATA_DIR, 'images');
      if (existsSync(dir)) {
        for (const f of readdirSync(dir)) {
          if (f.startsWith(key + '.')) { try { unlinkSync(join(dir, f)); } catch {} }
        }
      }
      return send(res, 200, { ok: true }, origin);
    }

    if (req.method === 'POST' && path === '/reload') {
      resetConnection();
      return send(res, 200, { ok: true }, origin);
    }

    return send(res, 405, { ok: false, error: 'method-not-allowed' }, origin);
  } catch (err) {
    log('handler error', err && err.message);
    return send(res, 500, { ok: false, error: redact(err && err.message) }, origin);
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    log(`port ${PORT} already in use — another sidecar is running`);
    process.exit(0);
  }
  log('server error', err && err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`oc-whale sidecar v${VERSION} listening on http://${HOST}:${PORT} data=${DATA_DIR}`);
  const key = keyStatus(DATA_DIR);
  log(`credential source: ${key.source || 'none'} (hasKey=${key.hasKey})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log('shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
