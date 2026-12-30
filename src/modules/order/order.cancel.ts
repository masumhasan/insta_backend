import { Order } from './order.model';
import { ClientInvoice } from '../invoice/invoice.model';
import { AppError } from '../../utils/apiError';
import { getStripe, isStripeError } from '../payment/stripe.client';
import { refundPrepaid } from '../payment/prepaid.service';

export type FeeType = 'none' | 'fixed' | 'percent';
export type CancelRefund = { refunded: number; fee: number; via: 'none' | 'card' | 'prepaid' | 'manual'; feeType?: FeeType; feeValue?: number };
export type FeeInput = number | string | null | undefined | { type?: unknown; value?: unknown };

const cents = (n: number) => Math.round(n * 100);

/** Pure maths (tested offline): what goes back to the customer is what they paid minus the cancellation fee. Never below zero. */
export function cancelRefundCents(paidCents: number, feeDollars: unknown): { refundCents: number; feeCents: number } {
  const fee = feeDollars === undefined || feeDollars === null || feeDollars === '' ? 0 : Number(feeDollars);
  if (!Number.isFinite(fee) || fee < 0) throw new AppError('The cancellation fee must be zero or more.', 400);
  const feeCents = cents(fee);
  if (feeCents > paidCents) throw new AppError('The cancellation fee cannot be more than the amount paid.', 400);
  return { refundCents: paidCents - feeCents, feeCents };
}

/**
 * Staff choose how the cancellation fee is charged: waived (none), a fixed amount in dollars, or a percentage of the order total.
 * Pure maths (tested offline). A bare number or string is read as a fixed amount, which keeps older callers working.
 */
export function resolveCancelFee(input: FeeInput, totalCents: number): { type: FeeType; value: number; feeDollars: number } {
  const obj = input !== null && typeof input === 'object' ? input : { type: undefined, value: input };
  const blank = obj.value === undefined || obj.value === null || obj.value === '';
  const type = String(obj.type || '').toLowerCase();
  if (type === 'none' || (blank && !type)) return { type: 'none', value: 0, feeDollars: 0 };
  if (type && type !== 'fixed' && type !== 'percent') throw new AppError('The cancellation fee type must be none, fixed or percent.', 400);
  const value = blank ? NaN : Number(obj.value);
  if (!Number.isFinite(value) || value < 0) throw new AppError('The cancellation fee must be zero or more.', 400);
  if (type === 'percent') {
    if (value > 100) throw new AppError('The cancellation fee percentage must be between 0 and 100.', 400);
    return { type: 'percent', value, feeDollars: Math.round((totalCents * value) / 100) / 100 };
  }
  return { type: 'fixed', value, feeDollars: value };
}

/** The money step: refund on the original card (Stripe, idempotent), put it back on the prepaid balance, or leave it for a manual refund. */
async function moveMoney(order: any, refundCents: number, feeCents: number, by: string): Promise<CancelRefund> {
  const pay = order.payment || {};
  const base = { fee: feeCents / 100 };
  if (pay.intentId) {
    const stripe = await getStripe();
    const intent: any = await stripe.paymentIntents.retrieve(String(pay.intentId), { expand: ['latest_charge'] });
    const left = Math.max(0, (Number(intent.amount_received) || 0) - (Number(intent.latest_charge?.amount_refunded) || 0));
    const amount = Math.min(left, refundCents);
    if (amount > 0) {
      await stripe.refunds.create(
        { payment_intent: String(pay.intentId), amount, metadata: { orderNumber: String(order.orderNumber), cancelledBy: by }, ...(order.platformFeeCents ? { refund_application_fee: true } : {}) },
        { idempotencyKey: `order-${order._id}-cancel-refund-${feeCents}` }
      );
    }
    return { ...base, refunded: amount / 100, via: 'card' };
  }
  if (pay.prepaid?.accountId) {
    if (refundCents > 0) await refundPrepaid(String(pay.prepaid.accountId), refundCents / 100, String(order.orderNumber), by);
    return { ...base, refunded: refundCents / 100, via: 'prepaid' };
  }
  return { ...base, refunded: 0, via: 'manual' };
}

/**
 * Staff cancel an order that was paid: the customer gets back what they paid minus the cancellation fee the staff member
 * entered (default 0). The money step is claimed atomically and its result stored on the order, so a double click or a retry
 * after a failed save never refunds twice. Called before the order is saved as Cancelled: if it throws, nothing was cancelled
 * and the cancel can be tried again. Mutates `order.refunds` / `paymentStatus`; the caller saves, then calls `syncCancelInvoice`.
 */
export async function refundOnCancel(order: any, feeInput: FeeInput, by: string): Promise<CancelRefund> {
  const total = Number(order.totalAmount) || Number(String(order.price || '').replace(/[^0-9.-]/g, '')) || 0;
  const chosen = resolveCancelFee(feeInput, cents(total));
  if (order.paymentStatus !== 'Paid') {
    if (cancelRefundCents(0, chosen.feeDollars).feeCents > 0) throw new AppError('Nothing has been paid on this order, so there is no cancellation fee to keep from a refund.', 400);
    return { refunded: 0, fee: 0, via: 'none', feeType: chosen.type, feeValue: chosen.value };
  }
  const paidCents = order.payment?.prepaid ? cents(Number(order.payment.prepaid.amount) || 0) : cents(total);
  const { refundCents, feeCents } = cancelRefundCents(paidCents, chosen.feeDollars);

  let result: CancelRefund;
  const claim = await Order.updateOne({ _id: order._id, 'payment.cancelRefund': { $exists: false } }, { $set: { 'payment.cancelRefund': { at: new Date(), feeCents } } });
  if (claim.modifiedCount) {
    try {
      result = await moveMoney(order, refundCents, feeCents, by);
    } catch (err: any) {
      await Order.updateOne({ _id: order._id }, { $unset: { 'payment.cancelRefund': '' } }).catch(() => undefined);
      if (err instanceof AppError) throw err;
      throw new AppError(isStripeError(err) ? `The refund could not be made: ${err.message}` : 'The payment provider could not be reached. Nothing was cancelled; try again.', 502);
    }
    await Order.updateOne({ _id: order._id }, { $set: { 'payment.cancelRefund': { at: new Date(), feeCents, result } } });
  } else {
    // An earlier attempt moved the money but the order was not saved as Cancelled: reuse its result.
    const prev: any = (await Order.findById(order._id).select('payment.cancelRefund').lean<any>())?.payment?.cancelRefund;
    if (!prev?.result) throw new AppError('A cancellation refund is already in progress for this order.', 409);
    result = prev.result;
  }
  result = { ...result, feeType: chosen.type, feeValue: chosen.value };

  if (result.via !== 'manual' && result.refunded > 0) {
    order.refunds = [
      ...(order.refunds || []),
      { id: `ref-${Date.now()}`, type: feeCents > 0 ? 'partial' : 'full', amount: result.refunded, reason: `Order cancelled${feeCents > 0 ? ` (cancellation fee $${(feeCents / 100).toFixed(2)})` : ''}`, createdAt: new Date().toISOString() },
    ];
    order.paymentStatus = feeCents > 0 ? 'Partially Refunded' : 'Refunded';
  }
  return result;
}

/** History for a staff cancel: records whether the fee was waived or charged (and how), and clears any customer request. Caller saves. */
export function recordCancel(order: any, c: CancelRefund, by: string, stamp: string): void {
  const type = c.feeType || 'none';
  order.cancelFee = { type, value: c.feeValue || 0, amount: c.fee, by, at: new Date() };
  order.set('cancelRequest', undefined);
  const how = type === 'percent' ? `${c.feeValue}% of the order total` : 'fixed amount';
  const fee = c.fee > 0 ? `Cancellation fee $${c.fee.toFixed(2)} charged (${how}).` : 'Cancellation fee waived.';
  const refund = c.refunded > 0 ? ` Refunded $${c.refunded.toFixed(2)}.` : '';
  order.notes = [order.notes, `[${stamp}] Cancelled by ${by}. ${fee}${refund}`].filter(Boolean).join('\n');
}

/** Shows the refund on the client invoice (after the order is saved). */
export const syncCancelInvoice = (order: any) =>
  ClientInvoice.updateOne({ orderId: order.orderNumber }, { $set: { payment: order.paymentStatus, refunds: order.refunds || [] } }).catch(() => undefined);
