import { AppSetting } from '../ops/ops.model';
import { Coupon } from '../catalog/coupon.model';
import { ServiceItem } from '../catalog/service.model';
import { AppError } from '../../utils/apiError';
import { autoDiscountFor } from './order.discounts';
import { User } from '../auth/user.model';
import { travelFeeForAddress } from './order.travel';

/** Business rates. The Rush fee comes from Settings > Invoicing (`invoicing_settings`); the `pricing` app setting only supplies the starting values. */
export type PricingConfig = { rushFee: number; creditCardFeePct: number; taxRatePct: number; rushPolicyNote?: string };
export const DEFAULT_PRICING: PricingConfig = { rushFee: 25, creditCardFeePct: 3, taxRatePct: 8.25 };

export async function getPricingConfig(): Promise<PricingConfig> {
  const [doc, inv]: any[] = await Promise.all([AppSetting.findOne({ key: 'pricing' }).lean(), AppSetting.findOne({ key: 'invoicing_settings' }).lean()]);
  const v = doc?.value || {};
  const r = inv?.value || {};
  const num = (x: unknown, d: number) => (Number.isFinite(Number(x)) && Number(x) >= 0 && String(x ?? '').trim() !== '' ? Number(x) : d);
  // shortcut: only a flat Rush amount is applied; a "percentage" Rush type in the settings is ignored, add it here and in computeTotals if it is needed.
  const rushFee = r.rushFeeCalculationType === 'percentage' ? num(v.rushFee, DEFAULT_PRICING.rushFee) : num(r.defaultRushFeeAmount, num(v.rushFee, DEFAULT_PRICING.rushFee));
  return {
    rushFee,
    creditCardFeePct: num(v.creditCardFeePct, DEFAULT_PRICING.creditCardFeePct),
    taxRatePct: num(v.taxRatePct, DEFAULT_PRICING.taxRatePct),
    rushPolicyNote: String(r.rushPolicyNote || '').trim(),
  };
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
  const creditCardFee = input.creditCard ? money((taxable * cfg.creditCardFeePct) / 100) : 0;
  const taxAmount = money((taxable * cfg.taxRatePct) / 100);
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
  const cfg = await getPricingConfig();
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
