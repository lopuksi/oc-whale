/**
 * 价目与峰谷时段 —— 口径完全沿用上游小鲸鱼（MIT, MeteorNOX/DeepSeek-Balance-Whale-Widget）
 * 以及 OpenChamber 社区实现 shusongLu/openchamber-deepseek-usage 的核对结果。
 *
 * 峰时（北京时间）：周一至周五（不含法定节假日）9:00–12:00、14:00–18:00。
 * 其余时段（含周末、调休上班的周末、法定节假日全天）按谷价。
 * 价格单位：元 / 百万 token；峰时 = 谷时 × 2。
 */

export const PEAK_HOURS = [
  [9, 12],
  [14, 18],
];

const FLASH = { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] };
const PRO = { hit: [0.15, 0.3], miss: [4.5, 9.0], out: [13.5, 27.0] };

// Kimi（Moonshot 国内开放平台）按固定价，无峰谷：元 / 百万 token。
// 来源：Kimi K3.1 Pro 官方定价，缓存命中 1.3、未命中 13、输出 68。
const KIMI_K3 = { hit: [1.3, 1.3], miss: [13, 13], out: [68, 68] };
const KIMI_K3_HS = { hit: [1.3, 1.3], miss: [26, 26], out: [136, 136] };

const PRICING = {
  'deepseek-flash': FLASH,
  'deepseek-v4-flash': FLASH,
  'deepseek-v4-flash-vision-exp': FLASH,
  'deepseek-v4-pro': PRO,
  'deepseek-pro': PRO,
  'kimi-k3.1-pro-highspeed': KIMI_K3_HS,
  'kimi-k3.1-pro': KIMI_K3,
  _default: FLASH,
};

const WEEKEND_VALLEY_FROM_MS = Date.UTC(2026, 7, 22, 16, 0, 0); // 北京时间 2026-08-23 00:00

// 2026 年法定节假日（国务院办公厅 2026 年部分节假日安排）。每年 11 月需补下一年。
// 只列「放假」日期：调休上班日都落在周末，本来就走谷价。
export const HOLIDAY_VALLEY = {
  '2026-01-01': 1, '2026-01-02': 1, '2026-01-03': 1,
  '2026-02-15': 1, '2026-02-16': 1, '2026-02-17': 1, '2026-02-18': 1, '2026-02-19': 1,
  '2026-02-20': 1, '2026-02-21': 1, '2026-02-22': 1, '2026-02-23': 1,
  '2026-04-04': 1, '2026-04-05': 1, '2026-04-06': 1,
  '2026-05-01': 1, '2026-05-02': 1, '2026-05-03': 1, '2026-05-04': 1, '2026-05-05': 1,
  '2026-06-19': 1, '2026-06-20': 1, '2026-06-21': 1,
  '2026-09-25': 1, '2026-09-26': 1, '2026-09-27': 1,
  '2026-10-01': 1, '2026-10-02': 1, '2026-10-03': 1, '2026-10-04': 1,
  '2026-10-05': 1, '2026-10-06': 1, '2026-10-07': 1,
};
const HOLIDAY_VALLEY_FROM_MS = Date.UTC(2026, 8, 18, 16, 0, 0); // 北京时间 2026-09-19 00:00

export function hasPriceFor(model) {
  const m = String(model || '').toLowerCase();
  return Object.keys(PRICING).some((key) => key !== '_default' && m.includes(key));
}

export function priceFor(model) {
  const m = String(model || '').toLowerCase();
  for (const key of Object.keys(PRICING)) {
    if (key === '_default') continue;
    if (m.includes(key)) return PRICING[key];
  }
  return PRICING._default;
}

/** 北京时间日历日（YYYY-MM-DD） */
export function beijingDay(ms = Date.now()) {
  return new Date(Number(ms) + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function isPeakTime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return false;
  const bj = new Date(n + 8 * 3600 * 1000);
  if (n >= WEEKEND_VALLEY_FROM_MS) {
    const dow = bj.getUTCDay();
    if (dow === 0 || dow === 6) return false;
  }
  if (n >= HOLIDAY_VALLEY_FROM_MS && HOLIDAY_VALLEY[bj.toISOString().slice(0, 10)]) return false;
  const hour = bj.getUTCHours();
  return PEAK_HOURS.some(([s, e]) => hour >= s && hour < e);
}

/** 下一个峰谷切换时刻（epoch ms）；12 天内没有切换点返回 null */
export function nextPeakChangeAt(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return null;
  const cur = isPeakTime(n);
  const day0 = Math.floor((n + 8 * 3600 * 1000) / 86400000) * 86400000;
  for (let d = 0; d <= 12; d += 1) {
    for (const edge of [0, 9, 12, 14, 18]) {
      const cand = day0 + d * 86400000 + edge * 3600 * 1000 - 8 * 3600 * 1000;
      if (cand <= n + 1) continue;
      if (isPeakTime(cand) !== cur) return cand;
    }
  }
  return null;
}

/**
 * 单条消息的官方价（元）。
 * 口径：缓存命中按输入价、未命中输入按输入价、输出按输出价；
 * reasoning 与 output 相加计价（OpenCode 的 tokens.output 不含 reasoning）。
 */
export function messageCost(tokens, model, atMs) {
  const p = priceFor(model);
  const peak = isPeakTime(atMs) ? 1 : 0;
  const input = num(tokens && tokens.input);
  const cache = num(tokens && tokens.cacheRead);
  const output = num(tokens && tokens.output) + num(tokens && tokens.reasoning);
  return (cache / 1e6) * p.hit[peak] + (input / 1e6) * p.miss[peak] + (output / 1e6) * p.out[peak];
}

export function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 峰谷状态快照（给前端做倒计时，前端不自己算节假日） */
export function peakState(now = Date.now()) {
  const peak = isPeakTime(now);
  const at = nextPeakChangeAt(now);
  return {
    isPeak: peak,
    phase: peak ? 'peak' : 'offpeak',
    at,
    inMs: at ? Math.max(0, at - now) : null,
    nextPhase: peak ? 'offpeak' : 'peak',
    now,
  };
}

export function fmtCny(n) {
  const v = num(n);
  if (v >= 100) return '¥' + v.toFixed(2);
  if (v >= 1) return '¥' + v.toFixed(2);
  return '¥' + v.toFixed(3);
}
