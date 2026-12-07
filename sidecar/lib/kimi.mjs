/**
 * Kimi Coding Plan 配额查询（可选能力）。
 *
 * 开放平台（moonshot_ai，按量付费）只有余额接口，没有消耗/配额接口；
 * Kimi Coding Plan（kimi / kimi-for-coding / kimi-code-plan-*）另有：
 *   GET https://api.kimi.com/coding/v1/usages        （国内）
 *   GET https://api.kimi.ai/coding/v1/usages         （国际）
 * 返回 usages / limits 窗口（limit/used/remaining/resetTime）。
 *
 * key 来源（不落盘、不写日志）：
 *   1) 环境变量 KIMI_CODING_KEY
 *   2) opencode.db credential 里的 kimi / kimi-for-coding / kimi-code-plan-cn|global
 */
import { withDb } from './store.mjs';

const ALIASES = ['kimi', 'kimi-for-coding', 'kimi-code-plan-cn', 'kimi-code-plan-global'];
const ENDPOINTS = {
  'kimi-code-plan-global': 'https://api.kimi.ai/coding/v1/usages',
  default: 'https://api.kimi.com/coding/v1/usages',
};

function parseKey(value) {
  try {
    const j = JSON.parse(value);
    for (const cand of [j.key, j.access, j.access_token]) {
      if (typeof cand === 'string' && cand.trim()) return cand.trim();
    }
  } catch {}
  return null;
}

function readKeys(dataDir) {
  const keys = [];
  const env = String(process.env.KIMI_CODING_KEY || '').trim();
  if (env) keys.push({ key: env, endpoint: ENDPOINTS.default, alias: 'env' });
  try {
    withDb(dataDir, (c) => {
      for (const alias of ALIASES) {
        const rows = c.db
          .prepare('SELECT value FROM credential WHERE integration_id = ? AND (active IS NULL OR active = 1) ORDER BY time_updated DESC')
          .all(alias);
        for (const row of rows) {
          const key = parseKey(row.value);
          if (!key) continue;
          if (keys.some((k) => k.key === key)) continue;
          keys.push({ key, endpoint: ENDPOINTS[alias] || ENDPOINTS.default, alias });
        }
      }
    });
  } catch {}
  return keys;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function resetAt(v) {
  const n = num(v);
  if (n == null) return null;
  return n > 1e12 ? n : n > 1e9 ? n * 1000 : null;
}

function windowOf(label, limit, used, remaining, reset) {
  const lim = num(limit);
  const usd = num(used);
  const rem = num(remaining);
  const percent = lim && lim > 0 ? Math.max(0, Math.min(100, ((usd ?? (lim - (rem ?? 0))) / lim) * 100)) : null;
  return {
    label: String(label || 'Kimi Coding'),
    limit: lim,
    used: usd,
    remaining: rem,
    usedPercent: percent,
    resetAt: resetAt(reset),
  };
}

function parsePayload(payload) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const usages = root.usages || (root.data && root.data.usages);
  const windows = [];
  if (usages && typeof usages === 'object') {
    for (const [label, v] of Object.entries(usages)) {
      if (!v || typeof v !== 'object') continue;
      const w = v.window || v;
      windows.push(windowOf(label, v.limit ?? v.total ?? w.limit, v.used ?? w.used, v.remaining ?? w.remaining, v.resetTime ?? v.reset_at ?? w.resetTime));
    }
  }
  if (Array.isArray(root.limits)) {
    for (const item of root.limits) {
      if (!item || typeof item !== 'object') continue;
      const detail = item.detail || item;
      const win = item.window || {};
      const dur = Number(win.duration) || 0;
      const unit = String(win.timeUnit || win.time_unit || '');
      const seconds = unit.toLowerCase().startsWith('hour') ? dur * 3600 : unit.toLowerCase().startsWith('minute') ? dur * 60 : dur;
      const label = seconds ? `${Math.round(seconds / 3600)}h` : 'Kimi Coding';
      windows.push(windowOf(label, detail.limit, detail.used, detail.remaining, detail.resetTime));
    }
  }
  return windows;
}

export async function kimiQuota(dataDir) {
  const keys = readKeys(dataDir);
  if (!keys.length) return { ok: true, configured: false, windows: [] };
  let lastError = null;
  for (const { key, endpoint } of keys) {
    try {
      const res = await fetch(endpoint, {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        lastError = 'HTTP ' + res.status;
        continue;
      }
      const json = await res.json();
      const windows = parsePayload(json);
      return { ok: true, configured: true, windows };
    } catch (err) {
      lastError = String((err && err.message) || err).slice(0, 160);
    }
  }
  return { ok: false, configured: true, error: lastError || 'Request failed', windows: [] };
}
