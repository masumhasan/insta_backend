/**
 * Square-foot (variable) pricing of a service. Items & Pricing > Services > Service Pricing "Variable" keeps tiers per
 * size type (`serviceRulesTotal` = Total Size, `serviceRulesAbove` = Above Ground Size); each tier is
 * `{ min, max, price }` as text, where max "Infinity" (or blank) means no upper limit. The "Approx. Sq. Ft" typed on
 * the Media order picks the tier. The same shape is used for the photographer payout (`payRules*`).
 */
export type SqFtTier = { min: number; max: number; price: number };

const num = (v: unknown) => {
  const t = String(v ?? '').replace(/[^0-9.]/g, '');
  return t === '' ? NaN : Number(t);
};

/** Priced tiers of one rule list (rows without a price are ignored). */
export function cleanTiers(rules: unknown): SqFtTier[] {
  if (!Array.isArray(rules)) return [];
  const tiers: SqFtTier[] = [];
  for (const r of rules as any[]) {
    const price = num(r?.price !== undefined && r?.price !== '' ? r.price : r?.individualPrice);
    if (!Number.isFinite(price)) continue;
    const min = num(r?.min);
    const max = /inf/i.test(String(r?.max ?? '')) || String(r?.max ?? '').trim() === '' ? Infinity : num(r?.max);
    tiers.push({ min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : Infinity, price });
  }
  return tiers;
}

/** Tiers from the Total Size rules, else the Above Ground Size rules. */
export function sqFtTiers(options: any, prefix: 'serviceRules' | 'payRules'): SqFtTier[] {
  const total = cleanTiers(options?.[`${prefix}Total`]);
  return total.length ? total : cleanTiers(options?.[`${prefix}Above`]);
}

/** The tier price for this size, else `fallback`. */
export function priceForSqFt(tiers: SqFtTier[], sqFt: number, fallback: number): number {
  if (!(sqFt > 0)) return fallback;
  return tiers.find((t) => sqFt >= t.min && sqFt <= t.max)?.price ?? fallback;
}

/** "1,860" -> 1860 (0 when blank or not a number). */
export const parseSqFt = (raw: unknown): number => {
  const n = num(raw);
  return Number.isFinite(n) ? n : 0;
};

/** JSON-safe copy of the tiers (Infinity becomes null = no upper limit). */
export const tiersForClient = (tiers: SqFtTier[]) => tiers.map((t) => ({ min: t.min, max: Number.isFinite(t.max) ? t.max : null, price: t.price }));
