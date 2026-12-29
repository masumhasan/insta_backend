import { AppSetting } from '../ops/ops.model';
import { Coupon } from '../catalog/coupon.model';
import { ServiceItem } from '../catalog/service.model';
import { AppError } from '../../utils/apiError';
import { autoDiscountFor } from './order.discounts';
import { User } from '../auth/user.model';
import { travelFeeForAddress } from './order.travel';
import { taxForAddress, usesTaxRegions } from './order.tax';

/**
 * Business rates. Rush, card fee and sales tax come from Settings > Invoicing (`invoicing_settings`); the older flat `pricing`
 * setting only supplies the starting values (used until the Sign Company saves those sections).
 * Fee responsibility is folded in: "absorb" or a disabled fee gives 0, "split" halves the percentage and the fixed amount.
 * Tax is address based once tax regions are configured, so the rates depend on the property address.
 */
export type PricingConfig = {
  rushFee: number;
  creditCardFeePct: number;
  taxRatePct: number;
  rushPolicyNote?: string;
  /** Fixed card surcharge in dollars (type "flat" or "combined"). */
  creditCardFeeFixed?: number;
  /** "after_tax": the card fee is charged on subtotal + tax. */
  ccBasis?: 'before_tax' | 'after_tax';
  /** The card fee is dropped when the order (before the fee) is above this amount. 0 = never. */
  ccWaiveAbove?: number;
  /** Flat-dollar tax regions added on top of the percentage. */
  taxFlat?: number;
  taxLabel?: string;
  ccLabel?: string;
};
export const DEFAULT_PRICING: PricingConfig = { rushFee: 25, creditCardFeePct: 3, taxRatePct: 8.25 };

const nonNeg = (x: unknown, d: number) => (Number.isFinite(Number(x)) && Number(x) >= 0 && String(x ?? '').trim() !== '' ? Number(x) : d);

export async function getPricingConfig(address?: unknown): Promise<PricingConfig> {
  const [doc, inv]: any[] = await Promise.all([AppSetting.findOne({ key: 'pricing' }).lean(), AppSetting.findOne({ key: 'invoicing_settings' }).lean()]);
  const v = doc?.value || {};
  const r = inv?.value || {};
  const num = nonNeg;
  // shortcut: only a flat Rush amount is applied; a "percentage" Rush type in the settings is ignored, add it here and in computeTotals if it is needed.
  const rushFee = r.rushFeeCalculationType === 'percentage' ? num(v.rushFee, DEFAULT_PRICING.rushFee) : num(r.defaultRushFeeAmount, num(v.rushFee, DEFAULT_PRICING.rushFee));
  const cfg: PricingConfig = {
    rushFee,
    creditCardFeePct: num(v.creditCardFeePct, DEFAULT_PRICING.creditCardFeePct),
    taxRatePct: num(v.taxRatePct, DEFAULT_PRICING.taxRatePct),
    rushPolicyNote: String(r.rushPolicyNote || '').trim(),
    taxLabel: String(r.taxLabelPreference || '').trim() || 'Tax',
  };
  if (r.enableCcFee !== undefined) {
    const share = r.ccFeePassThrough === 'absorb_fee' ? 0 : r.ccFeePassThrough === 'split_fee' ? 0.5 : 1;
    const on = Boolean(r.enableCcFee) ? share : 0;
    const type = r.ccFeeType;
    cfg.creditCardFeePct = type === 'flat' ? 0 : Number((num(r.ccFeePercentage, 0) * on).toFixed(4));
    cfg.creditCardFeeFixed = type === 'percentage' ? 0 : Number((num(r.ccFeeFixed, 0) * on).toFixed(2));
    cfg.ccBasis = r.ccFeeCalculationBasis === 'after_tax' ? 'after_tax' : 'before_tax';
    cfg.ccWaiveAbove = num(r.waiveCcFeeAbove, 0);
    // A label that quotes a rate "(3%)" always shows the rate actually charged.
    const label = r.showCcFeeLineItem === false ? '' : String(r.ccFeeLabel || '').trim();
    const rate = [cfg.creditCardFeePct ? `${cfg.creditCardFeePct}%` : '', cfg.creditCardFeeFixed ? `$${cfg.creditCardFeeFixed.toFixed(2)}` : ''].filter(Boolean).join(' + ');
    cfg.ccLabel = /\([^)]*%[^)]*\)\s*$/.test(label) ? label.replace(/\s*\([^)]*%[^)]*\)\s*$/, '') + (rate ? ` (${rate})` : '') : label;
  }
  if (usesTaxRegions(r.taxRegions)) {
    const t = await taxForAddress(r.taxRegions, address);
    cfg.taxRatePct = t.pct;
    cfg.taxFlat = t.flat;
  }
  return cfg;
}

const money = (n: number) => Number(n.toFixed(2));

export type OrderTotals = {
  subtotal: number;
  discountAmount: number;
  rushFee: number;
  /** Distance charge from the Service Area the property falls in. A line of its own, taxed like the rush fee. */
  travelFee: number;
  creditCardFee: number;
  taxAmount: number;
  totalAmount: number;
};

/** Pure maths so it can be tested without a database. Mirrors the checkout page: fees and tax apply to (subtotal + rush - discount). */
export function computeTotals(
  input: { subtotal: number; rush: boolean; creditCard: boolean; discountAmount: number; travelFee?: number },
  cfg: PricingConfig
): OrderTotals {
  const subtotal = money(Math.max(0, input.subtotal));
  const rushFee = input.rush ? cfg.rushFee : 0;
  const discountAmount = money(Math.min(Math.max(0, input.discountAmount), subtotal + rushFee));
  const travelFee = money(Math.max(0, Number(input.travelFee) || 0));
  const taxable = Math.max(0, subtotal + rushFee + travelFee - discountAmount);
  const taxAmount = money((taxable * cfg.taxRatePct) / 100 + (taxable > 0 ? cfg.taxFlat || 0 : 0));
  const beforeFee = taxable + taxAmount;
  const feeBase = cfg.ccBasis === 'after_tax' ? beforeFee : taxable;
  const waived = (cfg.ccWaiveAbove || 0) > 0 && beforeFee > (cfg.ccWaiveAbove || 0);
  const creditCardFee = input.creditCard && !waived && taxable > 0 ? money((feeBase * cfg.creditCardFeePct) / 100 + (cfg.creditCardFeeFixed || 0)) : 0;
  return { subtotal, discountAmount, rushFee, travelFee, creditCardFee, taxAmount, totalAmount: money(taxable + creditCardFee + taxAmount) };
}

/** Looks the coupon up on the server. An unknown or expired code is an error, never a silent discount. */
export async function couponDiscount(code: unknown, subtotal: number): Promise<number> {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return 0;
  const coupon = await Coupon.findOne({ code: clean }).lean();
  if (!coupon || coupon.status !== 'active') throw new AppError('This coupon code is not valid.', 400);
  if (coupon.validUntil && new Date(coupon.validUntil).getTime() < Date.now()) throw new AppError('This coupon has expired.', 400);
  if ((coupon.usageLimit ?? 0) > 0 && (coupon.usageCount ?? 0) >= (coupon.usageLimit ?? 0)) throw new AppError('This coupon has been fully used.', 400);
  if (coupon.minOrderAmount && subtotal < coupon.minOrderAmount) throw new AppError(`This coupon needs an order of at least $${coupon.minOrderAmount}.`, 400);
  const value = Number(coupon.discountValue) || 0;
  return coupon.discountType === 'percentage' ? money((subtotal * value) / 100) : value;
}

/** Catalog service categories that set the cheapest allowed base price for each order type. */
// No Removal floor: removals are billed per item or as a flat fee set by the Sign Company, and $0.00 is allowed.
const FLOOR_CATEGORIES: Record<string, string[]> = {
  Installation: ['Installation'],
  'For Sale Directionals': ['Directionals'],
  'Open House Services': ['Directionals'],
  'Sign Change': ['For Sale Signs', 'Service'],
};

/** A customer cannot send a subtotal below the cheapest catalog service for that order type (the catalog is the price list). */
async function assertAboveCatalogFloor(orderType: string, subtotal: number) {
  if (orderType === 'Sign Change') {
    // The sign company's own Change Request fee (Settings > Invoicing, setting `change_request_price`) wins over the catalog.
    const doc: any = await AppSetting.findOne({ key: 'change_request_price' }).lean();
    const base = Number(doc?.value?.price);
    if (base > 0) {
      if (subtotal + 0.005 < base) throw new AppError(`The subtotal is below the Change Request base price ($${base}).`, 400);
      return;
    }
  }
  const categories = FLOOR_CATEGORIES[orderType];
  if (!categories) return;
  const [cheapest] = await ServiceItem.find({ type: 'service', category: { $in: categories }, price: { $gt: 0 } }).sort({ price: 1 }).limit(1).lean();
  if (cheapest && subtotal + 0.005 < Number(cheapest.price)) {
    throw new AppError(`The subtotal is below the catalog price for this service ($${cheapest.price}).`, 400);
  }
}

/** Totals for a customer order (agent, assistant, team lead, warehouse). Staff may still enter custom totals. */
export async function priceCustomerOrder(
  payload: any,
  paymentMethod: string,
  orderType = '',
  who?: { user?: any; specs?: any }
): Promise<OrderTotals & { autoDiscount?: { ruleId: string; name: string; amount: number } }> {
  const subtotal = Number(payload.subtotal);
  if (!Number.isFinite(subtotal) || subtotal < 0) throw new AppError('Order subtotal is required.', 400);
  await assertAboveCatalogFloor(orderType, subtotal);
  const cfg = await getPricingConfig(payload.address);
  const couponAmount = await couponDiscount(payload.couponCode, subtotal);
  // A standing agent / office discount (Items & Pricing > Discounts) is added to the coupon (computeTotals caps the total discount).
  // The customer is the agent the order is for (a Team Lead can order for an agent); otherwise whoever is placing it.
  const forAgent = who?.user && /^[0-9a-fA-F]{24}$/.test(String(payload.agentId || '')) && String(payload.agentId) !== String(who.user._id);
  const customer = forAgent ? await User.findById(payload.agentId).select('office parentAgentId').lean() : who?.user;
  const auto = customer ? await autoDiscountFor(customer, orderType, subtotal, who?.specs) : null;
  const discountAmount = couponAmount + (auto?.amount || 0);
  const totals = computeTotals(
    {
      subtotal,
      rush: String(payload.dueDate || '').toLowerCase() === 'rush' || Number(payload.rushFee) > 0,
      creditCard: paymentMethod === 'credit_card',
      discountAmount,
      travelFee: (await travelFeeForAddress(payload.address)).fee,
    },
    cfg
  );
  return auto ? { ...totals, autoDiscount: auto } : totals;
}

/**
 * A staff-added extra charge is flat (no card fee or tax added on top). On a paid order the money already collected is
 * remembered in `amountSettled` and the order goes back to Unpaid, so only the extra can be charged or recorded.
 */
export function withExtraCharge(o: { totalAmount: number; paymentStatus?: string; amountSettled?: number }, amount: number) {
  const paid = o.paymentStatus === 'Paid';
  return {
    totalAmount: money(o.totalAmount + amount),
    amountSettled: paid ? money(o.totalAmount) : Number(o.amountSettled) || 0,
    paymentStatus: paid ? 'Unpaid' : o.paymentStatus,
  };
}
