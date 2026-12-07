/**
 * 等待用户处理的阻塞请求（授权 / 提问）。
 *
 * 数据来源：OpenChamber 本地服务 `GET /api/sessions/status` 的 `pending` 字段。
 * 该接口由 OpenChamber 的 session-runtime 维护，把 OpenCode 的
 * `permission.asked` / `form.created` 事件按 session 聚合成「还没人回答」的清单：
 *
 *   pending = {
 *     [sessionId]: {
 *       permissions: [{ id, sessionID, action, resources: [...], message? }],
 *       forms:       [{ id, sessionID, title?, questions? }],
 *       pages:       [{ id, title }]          // 浏览器面板在等用户，不在这里提醒
 *     }
 *   }
 *
 * 鉴权：本地服务要求 Bearer token。桌面端把它写在
 * `~/.config/openchamber/settings.json` 的 `desktopLocalClientToken`（端口同文件的
 * `desktopLocalPort`）。sidecar 只读这两个字段，不写回、不外传。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const TTL_MS = 2000;
const TIMEOUT_MS = 3000;
const CFG_TTL_MS = 15000;

const SETTINGS_CANDIDATES = [
  process.env.OPENCHAMBER_SETTINGS,
  join(homedir(), '.config', 'openchamber', 'settings.json'),
].filter(Boolean);

let cfgCache = null;
let cache = null;
let lastError = null;

function readConfig() {
  const now = Date.now();
  if (cfgCache && now - cfgCache.at < CFG_TTL_MS) return cfgCache;
  const envPort = Number(process.env.OPENCHAMBER_API_PORT || 0);
  const envToken = String(process.env.OPENCHAMBER_CLIENT_TOKEN || '').trim();
  for (const p of SETTINGS_CANDIDATES) {
    if (!existsSync(p)) continue;
    try {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      cfgCache = {
        at: now,
        port: envPort || Number(j.desktopLocalPort) || 57123,
        token: envToken || String(j.desktopLocalClientToken || '').trim(),
        path: p,
      };
      return cfgCache;
    } catch {}
  }
  cfgCache = { at: now, port: envPort || 57123, token: envToken, path: null };
  return cfgCache;
}

function firstString(list) {
  if (!Array.isArray(list)) return '';
  for (const v of list) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function normalize(json) {
  const sessions = {};
  const pending = json && typeof json.pending === 'object' && json.pending ? json.pending : {};
  for (const [sid, entry] of Object.entries(pending)) {
    if (!entry || typeof entry !== 'object') continue;
    const permissions = (Array.isArray(entry.permissions) ? entry.permissions : [])
      .map((p) => ({
        id: String(p.id || p.requestID || ''),
        action: String(p.action || '').trim(),
        resource: firstString(p.resources),
        message: String(p.message || '').trim(),
      }))
      .filter((p) => p.id);
    const forms = (Array.isArray(entry.forms) ? entry.forms : [])
      .map((f) => ({
        id: String(f.id || ''),
        title: String(f.title || f.header || '').trim(),
        questions: Array.isArray(f.questions) ? f.questions.length : 0,
      }))
      .filter((f) => f.id);
    if (permissions.length || forms.length) sessions[sid] = { permissions, forms };
  }
  return sessions;
}

export async function getPending(now = Date.now()) {
  if (cache && now - cache.at < TTL_MS) return cache.data;
  const cfg = readConfig();
  if (!cfg.token) {
    const data = { ok: false, error: 'no-token', at: now, sessions: {}, port: cfg.port };
    cache = { at: now, data };
    return data;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${cfg.port}/api/sessions/status`, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const data = { ok: true, error: null, at: now, port: cfg.port, sessions: normalize(json) };
    cache = { at: now, data };
    lastError = null;
    return data;
  } catch (err) {
    lastError = String((err && err.message) || err).slice(0, 120);
    // 失败时保留上一次成功快照 30 秒，避免 OpenChamber 忙时闪断把提醒吞掉
    const stale = cache && now - cache.at < 30000 ? cache.data : null;
    const data = {
      ok: false,
      error: lastError,
      at: now,
      port: cfg.port,
      sessions: stale ? stale.sessions : {},
    };
    cache = { at: now, data };
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function pendingStatus() {
  const cfg = readConfig();
  return { port: cfg.port, configured: !!cfg.path, hasToken: !!cfg.token, lastError };
}
