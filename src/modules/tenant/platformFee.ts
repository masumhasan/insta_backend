/**
 * The platform's fee on a sign company's order. The rule is copied onto the order when it is placed
 * (`platformFeeRule`), so changing a company's fees never changes older orders.
 */
export type FeeRule = { type: 'flat' | 'percent'; value: number };

const num = (v: unknown) => Number(v) || 0;

/** What a percentage applies to: the price before tax and card fee. */
function feeBaseCents(order: any): number {
  const base = num(order.subtotal) + num(order.rushFee) + num(order.travelFee) - num(order.discountAmount);
  return Math.round(Math.max(0, base > 0 ? base : num(order.totalAmount) - num(order.taxAmount)) * 100);
}

const percentOf = (rule: FeeRule, cents: number) => Math.round((cents * rule.value) / 100);

/** The whole fee for an order, in cents. */
export function orderFeeCents(order: any): number {
  const rule: FeeRule | undefined = order.platformFeeRule;
  if (!rule) return 0;
  return rule.type === 'flat' ? Math.round(rule.value * 100) : percentOf(rule, feeBaseCents(order));
}

/** What to take out of a card charge: the order's fee less what earlier charges already paid. */
export const feeForCharge = (order: any, chargeCents: number) => Math.max(0, Math.min(chargeCents, orderFeeCents(order) - num(order.platformFeeCents)));

/** A sign post renewal is a new charge on an old order: a percentage applies to it, a flat per-order fee does not. */
export const feeForRenewal = (order: any, chargeCents: number) => (order.platformFeeRule?.type === 'percent' ? percentOf(order.platformFeeRule, chargeCents) : 0);
