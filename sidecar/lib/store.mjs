/**
 * opencode.db 只读数据层。
 *
 * 适配两代表结构：
 *   v2（OpenCode 2.x / OpenChamber 2.x）：session_v2 + session_message.data(JSON)
 *   v1（旧版 OpenCode）：session + message.data(JSON)
 *
 * 只统计 DeepSeek 直连（provider 以 deep 开头）的 assistant 消息：
 * 同族但走免费额度的模型（如 deepseek-v4.1-flash-free@opencode）不计费。
 *
 * 打开策略：优先只读直连；若 SQLite 因为 WAL/-shm 缺失（宿主刚退出、或目录不可写）打不开，
 * 就复制 db(+wal/shm) 到 sidecar 数据目录再读 —— 两种情况下都绝不写 opencode.db。
 */
import { existsSync, statSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { messageCost, beijingDay, hasPriceFor, num } from './pricing.mjs';
import { moneyUnits, unitsToMoney } from './money.mjs';

const DB_CANDIDATES = [
  process.env.OPENCODE_DB,
  join(homedir(), '.local', 'share', 'opencode', 'opencode.db'),
].filter(Boolean);

const CACHE_TTL_MS = 5000;

let conn = null; // { db, path, schema, snapshot, sourceStamp }
let lastOpenError = null;

function fileStamp(p) {
  try {
    const s = statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return '';
  }
}

function openDirect(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  // 只读 + WAL 时，第一次真正读表才可能暴露 CANTOPEN，所以这里立刻探一下。
  db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
  return db;
}

function snapshotDb(sourcePath, dataDir) {
  const dir = join(dataDir, 'db-snapshot');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'opencode.db');
  for (const suffix of ['-wal', '-shm']) {
    const src = sourcePath + suffix;
    if (!existsSync(src)) continue;
    copyFileSync(src, target + suffix);
  }
  copyFileSync(sourcePath, target);
  return target;
}

function detectSchema(db) {
  const has = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_v2','session_message')")
    .all()
    .map((r) => r.name);
  if (has.includes('session_v2') && has.includes('session_message')) return 'v2';
  const old = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session','message')")
    .all()
    .map((r) => r.name);
  if (old.includes('session') && old.includes('message')) return 'v1';
  return 'v2';
}

function connect(dataDir) {
  const path = DB_CANDIDATES.find((p) => existsSync(p));
  if (!path) throw new Error('找不到 opencode.db');
  if (conn && conn.db && conn.sourceStamp === fileStamp(path)) return conn;
  // 快照模式：宿主还在写、但我们只能用快照时，最多每 20 秒重做一次快照
  // （否则每 5 秒复制一次 20-40MB 的 db+wal 会明显占用磁盘）。
  if (conn && conn.db && conn.snapshot && Date.now() - (conn.at || 0) < 20000) return conn;

  if (conn && conn.db) {
    try { conn.db.close(); } catch {}
    conn = null;
  }

  let db = null;
  let usedPath = path;
  let snapshot = false;
  try {
    db = openDirect(path);
  } catch (err) {
    lastOpenError = err;
    try {
      usedPath = snapshotDb(path, dataDir);
      db = openDirect(usedPath);
      snapshot = true;
    } catch (err2) {
      lastOpenError = err2;
      throw err2;
    }
  }

  const schema = detectSchema(db);
  conn = { db, path: usedPath, schema, snapshot, sourceStamp: fileStamp(path), at: Date.now() };
  return conn;
}

export function dbStatus(dataDir) {
  let c = conn;
  if (!c && dataDir) {
    try { c = connect(dataDir); } catch {}
  }
  return {
    path: c ? c.path : DB_CANDIDATES.find((p) => existsSync(p)) || null,
    schema: c ? c.schema : null,
    snapshot: c ? c.snapshot : false,
    openError: lastOpenError ? String(lastOpenError.message || lastOpenError) : null,
  };
}

/** 给其它模块（如余额取凭据）复用同一条只读连接（含快照兜底） */
export function withDb(dataDir, fn) {
  const c = connect(dataDir);
  return fn(c);
}

const FX_USD_CNY = 7.2; // OpenCode 的 cost 字段为 USD，这里按固定汇率折算展示

const ROWS_V2 = `SELECT id,
    session_id AS sid,
    time_created AS ts,
    json_extract(data,'$.model.id') AS model,
    json_extract(data,'$.model.providerID') AS provider,
    json_extract(data,'$.tokens.input') AS input,
    json_extract(data,'$.tokens.output') AS output,
    json_extract(data,'$.tokens.reasoning') AS reasoning,
    json_extract(data,'$.tokens.cache.read') AS cache_read,
    json_extract(data,'$.tokens.cache.write') AS cache_write,
    json_extract(data,'$.cost') AS cost,
    json_extract(data,'$.time.completed') AS completed
  FROM session_message
  WHERE type = 'assistant'
    AND json_extract(data,'$.model.id') LIKE '%deepseek%'
    AND COALESCE(json_extract(data,'$.model.providerID'), 'deepseek') LIKE 'deep%'`;

const ROWS_V1 = `SELECT id,
    session_id AS sid,
    time_created AS ts,
    json_extract(data,'$.modelID') AS model,
    json_extract(data,'$.providerID') AS provider,
    json_extract(data,'$.tokens.input') AS input,
    json_extract(data,'$.tokens.output') AS output,
    json_extract(data,'$.tokens.reasoning') AS reasoning,
    json_extract(data,'$.tokens.cache.read') AS cache_read,
    json_extract(data,'$.tokens.cache.write') AS cache_write,
    json_extract(data,'$.cost') AS cost,
    json_extract(data,'$.time.completed') AS completed
  FROM message
  WHERE json_extract(data,'$.role') = 'assistant'
    AND json_extract(data,'$.modelID') LIKE '%deepseek%'
    AND COALESCE(json_extract(data,'$.providerID'), 'deepseek') LIKE 'deep%'`;

const ROWS_ALL_V2 = `SELECT id,
    session_id AS sid,
    time_created AS ts,
    json_extract(data,'$.model.id') AS model,
    json_extract(data,'$.model.providerID') AS provider,
    json_extract(data,'$.tokens.input') AS input,
    json_extract(data,'$.tokens.output') AS output,
    json_extract(data,'$.tokens.reasoning') AS reasoning,
    json_extract(data,'$.tokens.cache.read') AS cache_read,
    json_extract(data,'$.tokens.cache.write') AS cache_write,
    json_extract(data,'$.cost') AS cost,
    json_extract(data,'$.time.completed') AS completed
  FROM session_message
  WHERE type = 'assistant'`;

const ROWS_ALL_V1 = `SELECT id,
    session_id AS sid,
    time_created AS ts,
    json_extract(data,'$.modelID') AS model,
    json_extract(data,'$.providerID') AS provider,
    json_extract(data,'$.tokens.input') AS input,
    json_extract(data,'$.tokens.output') AS output,
    json_extract(data,'$.tokens.reasoning') AS reasoning,
    json_extract(data,'$.tokens.cache.read') AS cache_read,
    json_extract(data,'$.tokens.cache.write') AS cache_write,
    json_extract(data,'$.cost') AS cost,
    json_extract(data,'$.time.completed') AS completed
  FROM message
  WHERE json_extract(data,'$.role') = 'assistant'`;

function rowsSinceAll(c, sinceMs) {
  const base = c.schema === 'v1' ? ROWS_ALL_V1 : ROWS_ALL_V2;
  return c.db
    .prepare(`${base} AND time_created >= ? ORDER BY time_created ASC`)
    .all(sinceMs)
    .map(toRow)
    .filter((r) => r.id);
}

function toRow(r) {
  const tokens = {
    input: num(r.input),
    output: num(r.output),
    reasoning: num(r.reasoning),
    cacheRead: num(r.cache_read),
    cacheWrite: num(r.cache_write),
  };
  const ts = num(r.ts);
  const model = String(r.model || '');
  const opencodeUsd = num(r.cost);
  const computed = messageCost(tokens, model, ts);
  return {
    id: String(r.id || ''),
    sid: String(r.sid || ''),
    ts,
    model,
    provider: r.provider ? String(r.provider) : null,
    tokens,
    cost: computed,
    costCny: hasPriceFor(model) ? computed : (opencodeUsd || 0) * FX_USD_CNY,
    opencodeCostUsd: opencodeUsd,
    completed: num(r.completed) || null,
  };
}

function rowsSince(c, sinceMs) {
  const base = c.schema === 'v1' ? ROWS_V1 : ROWS_V2;
  const stmt = c.db.prepare(`${base} AND time_created >= ? ORDER BY time_created ASC`);
  return stmt.all(sinceMs).map(toRow).filter((r) => r.id && r.model);
}

const cache = new Map();
function cached(key, ttl, fn) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < ttl) return hit.value;
  const value = fn();
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: now, value });
  return value;
}

export function clearCache() {
  cache.clear();
}

function dayStartMs(day) {
  return Date.parse(day + 'T00:00:00+08:00');
}

function round8(n) {
  return unitsToMoney(moneyUnits(n));
}

/** 今日 / 近 N 天汇总（北京时间自然日） */
export function usageSummary(dataDir, days = 7, now = Date.now()) {
  return cached(`usage:${days}:${Math.floor(now / 15000)}`, CACHE_TTL_MS, () => {
    const c = connect(dataDir);
    const today = beijingDay(now);
    const firstDay = beijingDay(dayStartMs(today) - (days - 1) * 86400000);
    const rows = rowsSince(c, dayStartMs(firstDay));

    const allRows = rowsSinceAll(c, dayStartMs(firstDay));
    const allByDay = new Map();
    let allTodayTokens = 0;
    let allTodayRequests = 0;
    const byModelAll = new Map();
    const byModelAllDay = new Map();
    for (const row of allRows) {
      const day = beijingDay(row.ts);
      const tokens = row.tokens.input + row.tokens.cacheRead + row.tokens.output + row.tokens.reasoning;
      const unitsAll = moneyUnits(row.costCny);
      let ad = allByDay.get(day);
      if (!ad) { ad = { tokens: 0, requests: 0 }; allByDay.set(day, ad); }
      ad.tokens += tokens;
      ad.requests += 1;
      let am = byModelAll.get(row.model);
      if (!am) { am = { model: row.model, units: 0, requests: 0, tokens: 0 }; byModelAll.set(row.model, am); }
      am.units += unitsAll;
      am.requests += 1;
      am.tokens += tokens;
      let amd = byModelAllDay.get(row.model);
      if (!amd) { amd = new Map(); byModelAllDay.set(row.model, amd); }
      let ade = amd.get(day);
      if (!ade) { ade = { units: 0, requests: 0, tokens: 0 }; amd.set(day, ade); }
      ade.units += unitsAll;
      ade.requests += 1;
      ade.tokens += tokens;
      if (day === today) { allTodayTokens += tokens; allTodayRequests += 1; }
    }

    const byDay = new Map();
    const byModel = new Map();
    const byModelDay = new Map();
    let todayUnits = 0;
    let todayRequests = 0;
    let todayTokens = 0;

    for (const row of rows) {
      const day = beijingDay(row.ts);
      let d = byDay.get(day);
      if (!d) {
        d = { date: day, units: 0, requests: 0, tokens: 0, models: {} };
        byDay.set(day, d);
      }
      const tokens = row.tokens.input + row.tokens.cacheRead + row.tokens.output + row.tokens.reasoning;
      const units = moneyUnits(row.cost);
      d.units += units;
      d.requests += 1;
      d.tokens += tokens;
      d.models[row.model] = (d.models[row.model] || 0) + units;
      const m = byModel.get(row.model) || { model: row.model, units: 0, requests: 0, tokens: 0 };
      m.units += units;
      m.requests += 1;
      m.tokens += tokens;
      byModel.set(row.model, m);
      let md = byModelDay.get(row.model);
      if (!md) { md = new Map(); byModelDay.set(row.model, md); }
      let de = md.get(day);
      if (!de) { de = { units: 0, requests: 0, tokens: 0 }; md.set(day, de); }
      de.units += units;
      de.requests += 1;
      de.tokens += tokens;
      if (day === today) {
        todayUnits += units;
        todayRequests += 1;
        todayTokens += tokens;
      }
    }

    const series = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const date = beijingDay(dayStartMs(today) - i * 86400000);
      const d = byDay.get(date);
      const ad = allByDay.get(date);
      series.push({
        date,
        cost: unitsToMoney(d ? d.units : 0),
        requests: d ? d.requests : 0,
        tokens: ad ? ad.tokens : 0,
        allRequests: ad ? ad.requests : 0,
      });
    }

    return {
      ok: true,
      today: {
        date: today,
        cost: unitsToMoney(todayUnits),
        requests: todayRequests,
        tokens: allTodayTokens,
        allRequests: allTodayRequests,
      },
      days: series,
      week: {
        cost: unitsToMoney(series.reduce((s, d) => s + moneyUnits(d.cost), 0)),
        requests: series.reduce((s, d) => s + d.requests, 0),
      },
      models: Array.from(byModel.values())
        .map((m) => ({ model: m.model, cost: unitsToMoney(m.units), requests: m.requests, tokens: m.tokens }))
        .sort((a, b) => b.cost - a.cost),
      modelDetail: Array.from(byModelAll.values())
        .sort((a, b) => b.units - a.units)
        .map((m) => {
          const md = byModelAllDay.get(m.model) || new Map();
          const outDays = [];
          let weekUnits = 0;
          for (let i = days - 1; i >= 0; i -= 1) {
            const date = beijingDay(dayStartMs(today) - i * 86400000);
            const de = md.get(date) || { units: 0, requests: 0, tokens: 0 };
            weekUnits += de.units;
            outDays.push({ date, cost: unitsToMoney(de.units), requests: de.requests, tokens: de.tokens });
          }
          const t = md.get(today) || { units: 0, requests: 0, tokens: 0 };
          return {
            model: m.model,
            cost: unitsToMoney(m.units),
            requests: m.requests,
            tokens: m.tokens,
            days: outDays,
            today: { date: today, cost: unitsToMoney(t.units), requests: t.requests, tokens: t.tokens },
            week: {
              cost: unitsToMoney(weekUnits),
              requests: outDays.reduce((s, d) => s + d.requests, 0),
              tokens: outDays.reduce((s, d) => s + d.tokens, 0),
            },
          };
        }),
      db: dbStatus(),
    };
  });
}

function sessionTree(c, id, depth = 0, seen = new Set()) {
  if (!id || depth > 3 || seen.has(id)) return [];
  seen.add(id);
  const out = [id];
  const table = c.schema === 'v1' ? 'session' : 'session_v2';
  try {
    const kids = c.db.prepare(`SELECT id FROM ${table} WHERE parent_id = ?`).all(id);
    for (const k of kids) out.push(...sessionTree(c, String(k.id), depth + 1, seen));
  } catch {}
  return out;
}

export function sessionInfo(dataDir, sessionId, now = Date.now()) {
  return cached(`session:${sessionId}:${Math.floor(now / 3000)}`, 2000, () => {
    const c = connect(dataDir);
    const ids = sessionTree(c, sessionId);
    const placeholders = ids.map(() => '?').join(',');
    const table = c.schema === 'v1' ? 'session' : 'session_v2';
    const meta = c.db
      .prepare(`SELECT id, title, parent_id AS parentId, time_created AS created FROM ${table} WHERE id = ?`)
      .get(sessionId);
    const rows = c.db
      .prepare(
        `${c.schema === 'v1' ? ROWS_V1 : ROWS_V2} AND session_id IN (${placeholders}) ORDER BY time_created ASC`,
      )
      .all(...ids)
      .map(toRow);

    const cost = unitsToMoney(rows.reduce((s, r) => s + moneyUnits(r.cost), 0));
    const tokens = rows.reduce(
      (s, r) => s + r.tokens.input + r.tokens.cacheRead + r.tokens.output + r.tokens.reasoning,
      0,
    );
    return {
      ok: true,
      session: {
        id: sessionId,
        title: meta && meta.title ? String(meta.title) : '',
        created: meta ? num(meta.created) : null,
        parentId: meta && meta.parentId ? String(meta.parentId) : null,
        subagents: Math.max(0, ids.length - 1),
        cost,
        requests: rows.length,
        tokens,
        lastAt: rows.length ? rows[rows.length - 1].ts : null,
        firstAt: rows.length ? rows[0].ts : null,
      },
    };
  });
}

/**
 * 当前会话最新一轮。
 * 一轮 = 「最后一条 user 消息之后的所有 assistant 消息」——OpenCode 的一轮里可能有多次
 * 工具调用/多条 assistant 消息，上游小鲸鱼按 turn 聚合，这里用同样的口径重算。
 */
function tokensOf(row) {
  const t = row.tokens;
  return (t.input || 0) + (t.cacheRead || 0) + (t.output || 0) + (t.reasoning || 0);
}

function modelPattern(label) {
  const l = String(label || '').toLowerCase();
  if (l.includes('qwen') || l.includes('tongyi')) return '%qwen%';
  if (l.includes('kimi') || l.includes('moonshot')) return '%kimi%';
  if (l.includes('deepseek')) return '%deepseek%';
  if (l.includes('claude')) return '%claude%';
  if (l.includes('gemini')) return '%gemini%';
  if (l.includes('gpt') || l.includes('openai')) return '%gpt%';
  if (l.includes('grok')) return '%grok%';
  if (l.includes('glm') || l.includes('zhipu')) return '%glm%';
  if (l.includes('pickle')) return '%pickle%';
  return null;
}

export function latestTurn(dataDir, sessionId, modelLabel = '', now = Date.now()) {
  return cached(`turn:${sessionId}:${modelLabel}:${Math.floor(now / 2000)}`, 1500, () => {
    const c = connect(dataDir);
    const base = c.schema === 'v1' ? ROWS_ALL_V1 : ROWS_ALL_V2;
    const ids = sessionId ? sessionTree(c, sessionId) : [];
    let rowsAll = [];
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      rowsAll = c.db
        .prepare(`${base} AND session_id IN (${ph}) ORDER BY time_created ASC`)
        .all(...ids)
        .map(toRow);
    }
    let matching = rowsAll.filter((r) => modelMatches(r.model, modelLabel));
    const usable = matching.filter((r) => tokensOf(r) > 0);
    let lastRow = usable.length ? usable[usable.length - 1] : matching.length ? matching[matching.length - 1] : null;
    let since = 0;
    if (!lastRow) {
      const pattern = modelPattern(modelLabel);
      const glob = pattern
        ? c.db.prepare(`${base} AND lower(json_extract(data,'$.model.id')) LIKE ? ORDER BY time_created DESC`).all(pattern)
        : c.db.prepare(`${base} ORDER BY time_created DESC LIMIT 100`).all();
      const g = glob.map(toRow).find((r) => tokensOf(r) > 0 && modelMatches(r.model, modelLabel));
      if (!g) return { ok: true, turn: null };
      lastRow = g;
      matching = [g];
    }
    if (ids.length && ids.includes(lastRow.sid)) {
      const ph = ids.map(() => '?').join(',');
      try {
        const userSql = c.schema === 'v1'
          ? `SELECT max(time_created) AS t FROM message WHERE session_id IN (${ph}) AND json_extract(data,'$.role') = 'user'`
          : `SELECT max(time_created) AS t FROM session_message WHERE session_id IN (${ph}) AND type = 'user'`;
        const u = c.db.prepare(userSql).get(...ids);
        since = num(u && u.t);
      } catch {}
    }
    let rows = matching.filter((r) => r.ts > since && r.ts <= lastRow.ts);
    if (!rows.length) rows = [lastRow];

    let units = 0;
    const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
    for (const r of rows) {
      units += moneyUnits(r.costCny);
      for (const k of Object.keys(tokens)) tokens[k] += r.tokens[k];
    }
    return {
      ok: true,
      turn: {
        id: lastRow.id,
        sessionId: lastRow.sid,
        model: lastRow.model,
        cost: unitsToMoney(units),
        tokens,
        messages: rows.length,
        at: lastRow.ts,
        completed: lastRow.completed,
      },
    };
  });
}

function modelMatches(model, label) {
  const m = String(model || '').toLowerCase();
  if (!label) return true;
  const l = String(label).toLowerCase();
  if (l.includes('qwen') || l.includes('tongyi')) return m.includes('qwen');
  if (l.includes('kimi') || l.includes('moonshot')) return m.includes('kimi') || m.includes('moonshot');
  if (l.includes('deepseek')) return m.includes('deepseek');
  if (l.includes('claude')) return m.includes('claude');
  if (l.includes('gemini')) return m.includes('gemini');
  if (l.includes('gpt') || l.includes('openai')) return m.includes('gpt') || m.includes('openai');
  if (l.includes('grok')) return m.includes('grok');
  if (l.includes('glm') || l.includes('zhipu')) return m.includes('glm');
  if (l.includes('pickle') || l.includes('opencode')) return m.includes('pickle') || m.includes('opencode');
  const head = l.split(/[^a-z0-9]+/).filter(Boolean)[0] || '';
  return head ? m.includes(head) : true;
}

export function activeSession(dataDir, now = Date.now()) {
  return cached(`active:${Math.floor(now / 5000)}`, 4000, () => {
    const c = connect(dataDir);
    const table = c.schema === 'v1' ? 'session' : 'session_v2';
    const row = c.db
      .prepare(
        `SELECT s.id AS id, s.title AS title, MAX(m.time_created) AS lastAt
           FROM ${table} s JOIN ${c.schema === 'v1' ? 'message' : 'session_message'} m ON m.session_id = s.id
          GROUP BY s.id ORDER BY lastAt DESC LIMIT 1`,
      )
      .get();
    if (!row) return { ok: true, session: null };
    return {
      ok: true,
      session: {
        id: String(row.id),
        title: row.title ? String(row.title) : '',
        lastAt: num(row.lastAt),
      },
    };
  });
}

export function resetConnection() {
  if (conn && conn.db) {
    try { conn.db.close(); } catch {}
  }
  conn = null;
  clearCache();
}
