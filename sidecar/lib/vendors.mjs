/**
 * 自定义 API（多厂商余额 / 额度）。
 *
 * 配置放在 sidecar 的 data/vendors.json（**不含密钥**）。密钥来源优先级：
 *   1) 环境变量 keyEnv
 *   2) OpenCode 凭据 credential（opencode.db 的 credential 表，integration_id 匹配）
 *
 * 单条厂商配置：
 * {
 *   "id": "openrouter",
 *   "name": "OpenRouter",
 *   "currency": "USD",
 *   "keyEnv": "OPENROUTER_API_KEY",     // 可选：环境变量名
 *   "credential": "moonshot_ai",        // 可选：opencode.db 凭据 integration_id
 *   "url": "https://openrouter.ai/api/v1/credits",
 *   "auth": "Bearer {key}",
 *   "headers": { "X-Title": "oc-whale" },
 *   "balance": { "total": "data.total_credits", "used": "data.total_usage", "scale": 1 },
 *   "probe": true,                      // 没有余额接口时只验证 key（如 Qwen）
 *   "quota": { "used": "data.used", "total": "data.total", "reset": "data.reset_at", "label": "5h" }
 * }
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { withDb } from './store.mjs';

const TTL_MS = 60_000;
const TIMEOUT_MS = 6000;
const MAX_VENDORS = 24;

let cache = new Map();
let lastGood = new Map();

export const VENDOR_TEMPLATES = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    currency: 'USD',
    keyEnv: 'OPENROUTER_API_KEY',
    url: 'https://openrouter.ai/api/v1/credits',
    balance: { total: 'data.total_credits', used: 'data.total_usage' },
  },
  {
    id: 'moonshot',
    name: 'Kimi / Moonshot（CN）',
    currency: 'CNY',
    keyEnv: 'MOONSHOT_API_KEY',
    credential: 'moonshot_ai',
    url: 'https://api.moonshot.cn/v1/users/me/balance',
    balance: { remaining: 'data.available_balance' },
  },
  {
    id: 'moonshot_intl',
    name: 'Kimi / Moonshot（国际）',
    currency: 'USD',
    keyEnv: 'MOONSHOT_API_KEY',
    credential: 'moonshot_ai',
    url: 'https://api.moonshot.ai/v1/users/me/balance',
    balance: { remaining: 'data.available_balance' },
  },
  {
    id: 'novita',
    name: 'Novita AI',
    currency: 'USD',
    keyEnv: 'NOVITA_API_KEY',
    url: 'https://api.novita.ai/v3/user/balance',
    balance: { remaining: 'availableBalance', scale: 0.0001 },
  },
  {
    id: 'qwen',
    name: 'Qwen（阿里云百炼）',
    currency: 'CNY',
    keyEnv: 'DASHSCOPE_API_KEY',
    credential: 'ali_api',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
    probe: true,
  },
];

function filePath(dataDir) {
  return join(dataDir, 'vendors.json');
}

export function readVendors(dataDir) {
  const p = filePath(dataDir);
  if (!existsSync(p)) return { vendors: [] };
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    if (!j || !Array.isArray(j.vendors)) return { vendors: [] };
    return { vendors: j.vendors.slice(0, MAX_VENDORS) };
  } catch {
    return { vendors: [] };
  }
}

export function writeVendors(dataDir, vendors) {
  if (!Array.isArray(vendors)) throw new Error('vendors 必须是数组');
  if (vendors.length > MAX_VENDORS) throw new Error('最多 ' + MAX_VENDORS + ' 个厂商');
  const seen = new Set();
  const cleaned = vendors.map((v, i) => {
    if (!v || typeof v !== 'object') throw new Error('第 ' + (i + 1) + ' 项不是对象');
    const id = String(v.id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error('第 ' + (i + 1) + ' 项 id 无效');
    if (seen.has(id)) throw new Error('id 重复：' + id);
    seen.add(id);
    const name = String(v.name || id).trim().slice(0, 40);
    const keyEnv = String(v.keyEnv || '').trim();
    if (keyEnv && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(keyEnv)) throw new Error(id + '：keyEnv 需为环境变量名');
    const credential = String(v.credential || '').trim();
    if (credential && !/^[A-Za-z0-9_.-]{1,64}$/.test(credential)) throw new Error(id + '：credential 无效');
    if (!keyEnv && !credential) throw new Error(id + '：keyEnv 与 credential 至少填一个');
    const url = String(v.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error(id + '：url 需以 http(s):// 开头');
    const b = v.balance || {};
    const cleanPath = (x) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 120) : '');
    const balance = {
      remaining: cleanPath(b.remaining),
      total: cleanPath(b.total),
      used: cleanPath(b.used),
      scale: Number.isFinite(Number(b.scale)) && Number(b.scale) > 0 ? Number(b.scale) : 1,
    };
    const hasBalance = !!(balance.remaining || balance.total);
    if (!hasBalance && v.probe !== true) throw new Error(id + '：没有 balance 时需显式 probe: true');
    const q = v.quota && typeof v.quota === 'object' ? v.quota : null;
    const quota = q && (cleanPath(q.used) || cleanPath(q.total))
      ? {
          used: cleanPath(q.used),
          total: cleanPath(q.total),
          reset: cleanPath(q.reset),
          label: String(q.label || '额度').slice(0, 12),
        }
      : null;
    const headers = {};
    if (v.headers && typeof v.headers === 'object') {
      for (const [k, val] of Object.entries(v.headers).slice(0, 12)) {
        if (typeof val === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(k)) headers[k] = val.slice(0, 300);
      }
    }
    return {
      id,
      name,
      currency: String(v.currency || 'CNY').toUpperCase().slice(0, 8),
      keyEnv,
      credential,
      url,
      probe: !hasBalance,
      auth: String(v.auth || 'Bearer {key}').slice(0, 200),
      headers,
      balance,
      quota,
    };
  });
  mkdirSync(dataDir, { recursive: true });
  const tmp = filePath(dataDir) + '.tmp';
  writeFileSync(tmp, JSON.stringify({ vendors: cleaned }, null, 2), 'utf8');
  renameSync(tmp, filePath(dataDir));
  cache = new Map();
  return { vendors: cleaned };
}

function getPath(obj, path) {
  if (!path) return undefined;
  let cur = obj;
  for (const seg of String(path).split('.')) {
    if (cur == null) return undefined;
    const m = /^([^\[]+)(?:\[(\d+)\])?$/.exec(seg);
    if (!m) return undefined;
    cur = cur[m[1]];
    if (m[2] != null) cur = Array.isArray(cur) ? cur[Number(m[2])] : undefined;
  }
  return cur;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function keyFromCredential(dataDir, integrationId) {
  if (!dataDir || !integrationId) return null;
  try {
    return withDb(dataDir, (c) => {
      const rows = c.db
        .prepare('SELECT value FROM credential WHERE integration_id = ? AND (active IS NULL OR active = 1) ORDER BY time_updated DESC')
        .all(integrationId);
      for (const row of rows) {
        try {
          const j = JSON.parse(row.value);
          for (const cand of [j.key, j.access, j.access_token]) {
            if (typeof cand === 'string' && cand.trim()) return cand.trim();
          }
        } catch {}
      }
      return null;
    });
  } catch {
    return null;
  }
}

function resolveKey(dataDir, vendor) {
  const env = String(process.env[vendor.keyEnv] || '').trim();
  if (env) return { key: env, source: 'env' };
  const dbKey = keyFromCredential(dataDir, vendor.credential);
  if (dbKey) return { key: dbKey, source: 'opencode.db' };
  return { key: null, source: null };
}

function resetAt(v) {
  if (v == null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v > 1e12 ? v : v > 1e9 ? v * 1000 : null;
  }
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

async function fetchVendor(dataDir, vendor) {
  const resolved = resolveKey(dataDir, vendor);
  const key = resolved.key;
  if (!key) {
    return {
      id: vendor.id,
      name: vendor.name,
      currency: vendor.currency,
      ok: false,
      error: 'no-key',
      keyEnv: vendor.keyEnv,
      credential: vendor.credential,
    };
  }
  const headers = { Accept: 'application/json' };
  for (const [k, v] of Object.entries(vendor.headers || {})) headers[k] = v;
  const auth = String(vendor.auth || 'Bearer {key}').replace(/\{key\}/g, key);
  if (auth) headers.Authorization = auth;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(vendor.url, { headers, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error('HTTP ' + res.status);
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!json) throw new Error('响应不是 JSON');

    const b = vendor.balance || {};
    if (vendor.probe || (!b.remaining && !b.total)) {
      return {
        id: vendor.id,
        name: vendor.name,
        currency: vendor.currency,
        ok: true,
        balance: null,
        mode: 'probe',
        note: '无余额接口',
        quota: null,
        at: Date.now(),
        source: resolved.source,
      };
    }

    let value = null;
    if (b.remaining) value = num(getPath(json, b.remaining));
    else if (b.total) {
      const total = num(getPath(json, b.total));
      const used = b.used ? num(getPath(json, b.used)) : null;
      value = total != null ? total - (used != null ? used : 0) : null;
    }
    if (value == null) throw new Error('余额字段未命中');
    value = value * (b.scale || 1);

    let quota = null;
    if (vendor.quota) {
      const used = vendor.quota.used ? num(getPath(json, vendor.quota.used)) : null;
      const total = vendor.quota.total ? num(getPath(json, vendor.quota.total)) : null;
      if (used != null && total != null && total > 0) {
        quota = {
          used,
          total,
          pct: Math.max(0, Math.min(100, Math.round((used / total) * 100))),
          resetAt: resetAt(vendor.quota.reset ? getPath(json, vendor.quota.reset) : null),
          label: vendor.quota.label,
        };
      }
    }

    return {
      id: vendor.id,
      name: vendor.name,
      currency: vendor.currency,
      ok: true,
      balance: Math.round(value * 1e8) / 1e8,
      quota,
      at: Date.now(),
      source: resolved.source,
    };
  } catch (err) {
    return {
      id: vendor.id,
      name: vendor.name,
      currency: vendor.currency,
      ok: false,
      error: String((err && err.message) || err).slice(0, 120),
      keyEnv: vendor.keyEnv,
      credential: vendor.credential,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getVendors(dataDir, { force = false } = {}) {
  const { vendors } = readVendors(dataDir);
  const now = Date.now();
  const out = [];
  for (const v of vendors) {
    const hit = cache.get(v.id);
    if (!force && hit && now - hit.at < TTL_MS) {
      out.push(hit.data);
      continue;
    }
    const data = await fetchVendor(dataDir, v);
    if (data.ok && data.balance != null) {
      lastGood.set(v.id, { at: now, data });
    } else if (!data.ok) {
      const good = lastGood.get(v.id);
      if (good && now - good.at < 10 * 60 * 1000) data.stale = good.data;
    }
    cache.set(v.id, { at: now, data });
    out.push(data);
  }
  return { ok: true, at: now, count: out.length, vendors: out };
}

export function vendorsStatus(dataDir) {
  const { vendors } = readVendors(dataDir);
  return {
    configured: vendors.length,
    withKey: vendors.filter((v) => resolveKey(dataDir, v).key).length,
  };
}
