/**
 * DeepSeek 余额。
 *
 * 取数顺序（与任务书一致）：
 *   1) 环境变量 DEEPSEEK_API_KEY
 *   2) OpenCode 凭据：opencode.db 的 credential 表（OpenCode 2.x 起凭据从 auth.json 迁到这里）
 *   3) ~/.local/share/opencode/auth.json
 *   4) ~/.config/opencode/secrets/deepseek-api-key
 *
 * 只把 key 放在请求头里；任何返回值/日志都不含 key。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { withDb } from './store.mjs';

const BALANCE_URL = 'https://api.deepseek.com/user/balance';
const TTL_MS = 30_000;
const TIMEOUT_MS = 7000;

let cache = null; // { data, at }
let lastGood = null;
let keyCache = null; // { key, source, at }
let lastError = null;

export function redact(text) {
  return String(text == null ? '' : text)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1***')
    .replace(/("(?:key|access|access_token|refresh)"\s*:\s*")[^"]+(")/gi, '$1***$2');
}

function credentialKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    for (const candidate of [parsed.key, parsed.access, parsed.access_token]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
  } catch {
    if (/^[A-Za-z0-9._-]{20,}$/.test(raw.trim())) return raw.trim();
  }
  return null;
}

function keyFromDb(dataDir) {
  if (!dataDir) return null;
  try {
    return withDb(dataDir, (c) => {
      const has = c.db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='credential'")
        .get();
      if (!has) return null;
      const rows = c.db
        .prepare(
          `SELECT value FROM credential
            WHERE (integration_id LIKE 'deepseek%' OR lower(label) LIKE '%deepseek%')
              AND (active IS NULL OR active = 1)
            ORDER BY time_updated DESC`,
        )
        .all();
      for (const row of rows) {
        const key = credentialKey(row.value);
        if (key) return key;
      }
      return null;
    });
  } catch {
    // 只读被占用 / WAL 缺失时静默跳过，不让余额接口失败
    return null;
  }
}

export function resolveApiKey(dataDir) {
  if (keyCache && Date.now() - keyCache.at < 60_000) return keyCache;
  let key = (process.env.DEEPSEEK_API_KEY || '').trim();
  let source = key ? 'env' : null;

  if (!key) {
    const fromDb = keyFromDb(dataDir);
    if (fromDb) { key = fromDb; source = 'opencode.db'; }
  }
  if (!key) {
    try {
      const authPath = join(homedir(), '.local', 'share', 'opencode', 'auth.json');
      const auth = JSON.parse(readFileSync(authPath, 'utf8'));
      const entry = auth.deepseek || auth.DeepSeek || {};
      if (typeof entry.key === 'string' && entry.key.trim()) {
        key = entry.key.trim();
        source = 'auth.json';
      }
    } catch {}
  }
  if (!key) {
    try {
      const secret = join(homedir(), '.config', 'opencode', 'secrets', 'deepseek-api-key');
      const v = readFileSync(secret, 'utf8').trim();
      if (v) { key = v; source = 'secrets/deepseek-api-key'; }
    } catch {}
  }

  keyCache = { key: key || null, source, at: Date.now() };
  return keyCache;
}

function parseInfo(json) {
  const infos = Array.isArray(json && json.balance_infos) ? json.balance_infos : [];
  if (!infos.length) return null;
  const pick =
    infos.find((i) => String(i.currency || '').toUpperCase() === 'CNY') || infos[0];
  const total = Number(pick.total_balance);
  const granted = Number(pick.granted_balance);
  const toppedUp = Number(pick.topped_up_balance);
  return {
    currency: String(pick.currency || 'CNY').toUpperCase(),
    total: Number.isFinite(total) ? total : null,
    granted: Number.isFinite(granted) ? granted : null,
    toppedUp: Number.isFinite(toppedUp) ? toppedUp : null,
    available: json.is_available !== false,
  };
}

function cacheFile(dataDir) {
  return join(dataDir, 'balance-cache.json');
}

export function loadPersisted(dataDir) {
  try {
    const v = JSON.parse(readFileSync(cacheFile(dataDir), 'utf8'));
    if (v && typeof v.at === 'number' && v.data) lastGood = v;
  } catch {}
}

function persist(dataDir, data) {
  try {
    mkdirSync(dataDir, { recursive: true });
    const tmp = cacheFile(dataDir) + '.tmp';
    writeFileSync(tmp, JSON.stringify({ at: Date.now(), data }), 'utf8');
    renameSync(tmp, cacheFile(dataDir));
  } catch {}
}

export function keyStatus(dataDir) {
  const k = resolveApiKey(dataDir);
  return { hasKey: !!k.key, source: k.source };
}

export async function getBalance(dataDir, { force = false } = {}) {
  const now = Date.now();
  if (!force && cache && now - cache.at < TTL_MS) return cache.data;

  const k = resolveApiKey(dataDir);
  if (!k.key) {
    lastError = 'no-key';
    const stale = lastGood && lastGood.data;
    cache = { at: now, data: { ...(stale || {}), ok: false, stale: true, error: 'no-key', source: k.source, at: now } };
    return cache.data;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(BALANCE_URL, {
      headers: {
        Authorization: `Bearer ${k.key}`,
        Accept: 'application/json',
        'User-Agent': 'oc-whale/1.0',
      },
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok || !json) throw new Error(`HTTP ${res.status}`);
    const info = parseInfo(json);
    if (!info) throw new Error('余额响应缺少 balance_infos');
    const data = {
      ok: true,
      stale: false,
      ...info,
      source: k.source,
      at: now,
      error: null,
    };
    cache = { at: now, data };
    lastGood = { at: now, data };
    persist(dataDir, data);
    lastError = null;
    return data;
  } catch (err) {
    lastError = redact(err && err.message ? err.message : String(err));
    const stale = lastGood && lastGood.data;
    const data = {
      ok: false,
      stale: true,
      error: lastError,
      ...(stale
        ? { currency: stale.currency, total: stale.total, granted: stale.granted, toppedUp: stale.toppedUp, at: stale.at }
        : { currency: 'CNY', total: null, granted: null, toppedUp: null, at: null }),
      source: k.source,
      checkedAt: now,
    };
    cache = { at: now, data };
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function balanceStatus() {
  return { lastError, hasPersisted: !!lastGood };
}
