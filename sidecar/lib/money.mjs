/**
 * 定点金额运算 —— 移植自上游小鲸鱼 lib/accounting.mjs（MIT, MeteorNOX/DeepSeek-Balance-Whale-Widget）。
 *
 * 上游用这套 1e8 定点数做「余额观测账本」，避免逐笔浮点累加漂移。
 * 本移植版不维护账本（余额直接取官方接口、用量直接读 opencode.db 重算），
 * 但「按日/按会话累加金额」仍然是长链路累加，继续沿用同一套定点口径。
 */
export const ACCOUNTING_VERSION = 1;
const SCALE = 100000000;

export function moneyUnits(value) {
  const n = Number(value);
  const units = Math.round(n * SCALE);
  if (!Number.isFinite(n) || !Number.isSafeInteger(units)) throw new Error('金额无效或超出可记账范围');
  return units;
}

export function preciseMoney(value) {
  return moneyUnits(value) / SCALE;
}

export function sumMoney(values) {
  let units = 0;
  for (const value of values) units += moneyUnits(value);
  if (!Number.isSafeInteger(units)) throw new Error('金额合计超出可记账范围');
  return units / SCALE;
}

/** 累加器：先收 units，最后一次性还原，避免每一步都做除以 1e8 的舍入 */
export function unitsToMoney(units) {
  return Math.round(units) / SCALE;
}
