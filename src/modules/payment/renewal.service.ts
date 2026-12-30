import { Order } from '../order/order.model';
import { Inventory } from '../inventory/inventory.model';
import { renewalsForOrder } from '../order/order.renewal';
import { NotificationService } from '../notification/notification.service';
import { assertStripeConfigured, companyStripeAccount, getStripe, isStripeError } from './stripe.client';
import { feeForRenewal } from '../tenant/platformFee';
import { MAX_RENEWAL_ATTEMPTS, renewalAction, renewalIdempotencyKey } from './renewal.rules';
import { brandName } from '../tenant/brand';

/** A run that crashed while holding the order lock is treated as abandoned after this long (same as chargeOrder). */
const LOCK_STALE_MS = 2 * 60 * 1000;
/** shortcut: one run handles this many orders; the rest are picked up by the next daily run. Raise it if the fleet grows. */
const BATCH = 200;

const findEntry = (order: any, postId: string, number: number): any =>
  (order?.renewalCharges || []).find((e: any) => e.postId === postId && e.number === number);

const notifyStaff = (order: any, title: string, message: string) =>
  NotificationService.safeNotify({ recipientRole: 'Sign company', title, message, type: 'order', referenceId: order.orderNumber });
const notifyCustomer = (order: any, title: string, message: string) => {
  const recipientUserId = String(order.payment?.payerId || order.agentId || '');
  return recipientUserId ? NotificationService.safeNotify({ recipientUserId, title, message, type: 'order', referenceId: order.orderNumber }) : undefined;
};

const setEntry = (orderId: any, postId: string, number: number, set: Record<string, any>, requireStatus?: string) =>
  Order.updateOne(
    { _id: orderId, renewalCharges: { $elemMatch: { postId, number, ...(requireStatus ? { status: requireStatus } : {}) } } },
    { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`renewalCharges.$.${k}`, v])) }
  );

/** The card that paid the order: its Stripe customer + payment method, read from the paying PaymentIntent. Null (+ reason) when none. */
async function cardOnFile(order: any): Promise<{ customer: string; paymentMethod: string } | { reason: string }> {
  if (order.paymentMethod !== 'credit_card') return { reason: `The order was paid by ${String(order.paymentMethod || 'another method').replace(/_/g, ' ')}, not a card.` };
  if (order.paymentStatus !== 'Paid') return { reason: `The order is ${order.paymentStatus || 'not paid'}, not paid by card.` };
  const intentId = String(order.payment?.intentId || '');
  if (!intentId) return { reason: 'No card payment is saved on this order.' };
  const pi = await (await getStripe()).paymentIntents.retrieve(intentId);
  const customer = typeof pi.customer === 'string' ? pi.customer : pi.customer?.id || '';
  const paymentMethod = typeof pi.payment_method === 'string' ? pi.payment_method : pi.payment_method?.id || '';
  return customer && paymentMethod ? { customer, paymentMethod } : { reason: 'The card used for this order is no longer saved.' };
}

/** Records and attempts one renewal. Returns false when processing later renewals of this post must stop. */
async function chargeOne(order: any, r: any, number: number, card: Awaited<ReturnType<typeof cardOnFile>>, now: Date): Promise<boolean> {
  const orderId = String(order._id);
  const existing = findEntry(order, r.postId, number);
  const attempts = existing?.attempts || 0;
  const cents = Math.round(r.renewalCharge * 100);
  const label = `renewal ${number} of ${r.postName || 'sign post'}`;
  // Claim the renewal before touching Stripe: only one writer can create the entry, or flip a failed one back to pending.
  const claim = existing
    ? await setEntry(order._id, r.postId, number, { status: 'pending', lastAttemptAt: now }, 'failed')
    : await Order.updateOne(
        { _id: order._id, renewalCharges: { $not: { $elemMatch: { postId: r.postId, number } } } },
        { $push: { renewalCharges: { postId: r.postId, postName: r.postName, number, amount: r.renewalCharge, status: 'pending', attempts: 0, createdAt: now, lastAttemptAt: now } } }
      );
  if (!claim.modifiedCount) return false;

  if ('reason' in card || cents < 50) {
    const reason = 'reason' in card ? card.reason : 'The renewal is under the $0.50 card minimum.';
    await setEntry(order._id, r.postId, number, { status: 'not_charged', note: reason });
    await notifyStaff(order, `Renewal due, not charged (${order.orderNumber})`, `${label} ($${r.renewalCharge.toFixed(2)}) is due. ${reason} Collect it manually.`);
    return true;
  }

  const fail = async (message: string) => {
    const nowFailed = attempts + 1;
    await setEntry(order._id, r.postId, number, { status: 'failed', attempts: nowFailed, note: message, lastAttemptAt: now });
    const last = nowFailed >= MAX_RENEWAL_ATTEMPTS;
    await notifyStaff(order, `Renewal Payment Failed (${order.orderNumber})`, `${label} ($${r.renewalCharge.toFixed(2)}): ${message}${last ? ' Automatic retries have stopped; collect it manually.' : ' Will retry tomorrow.'}`);
    await notifyCustomer(order, `Renewal payment failed (${order.orderNumber})`, `We could not charge your card for the ${label} ($${r.renewalCharge.toFixed(2)}). Please update your card or contact us.`);
    return false;
  };

  const fee = (await companyStripeAccount()) ? feeForRenewal(order, cents) : 0;

  let intent;
  try {
    intent = await (await getStripe()).paymentIntents.create(
      {
        amount: cents,
        currency: 'usd',
        customer: card.customer,
        payment_method: card.paymentMethod,
        off_session: true,
        confirm: true,
        ...(fee ? { application_fee_amount: fee } : {}),
        description: `${await brandName()} order ${order.orderNumber}: ${label}`,
        metadata: { orderId, orderNumber: order.orderNumber, postId: r.postId, renewalNumber: String(number), kind: 'sign_post_renewal' },
      },
      { idempotencyKey: renewalIdempotencyKey(orderId, r.postId, number, attempts) }
    );
  } catch (err: any) {
    if (isStripeError(err) && ['StripeCardError', 'StripeInvalidRequestError'].includes(err.type)) {
      return fail(String(err.message || '').replace(/^\[req_[^\]]*\]\s*/, '') || 'The card was declined.');
    }
    throw err; // unknown outcome: the entry stays "pending" and the next run flags it for staff review instead of charging again
  }
  if (intent.status !== 'succeeded') return fail(`The payment was not completed (${intent.status.replace(/_/g, ' ')}).`);

  await setEntry(order._id, r.postId, number, { status: 'succeeded', attempts: attempts + 1, intentId: intent.id, chargedAt: new Date(), note: '' });
  await notifyStaff(order, `Renewal Charged (${order.orderNumber})`, `${label}: $${r.renewalCharge.toFixed(2)} charged to the card on file.`);
  return true;
}

/** A sign still in the field: installed, not removed, not cancelled. */
const inField = (o: any) => !!o && !!o.installedAt && !o.removedAt && !/cancel|^removed$|^completed$/i.test(String(o.status || ''));

async function processOrder(id: string, now: Date, sum: Record<string, number>) {
  const order: any = await Order.findById(id).lean();
  if (!inField(order)) return;
  const due = (await renewalsForOrder(order)).filter((r) => r.status === 'renewing');
  const nums = (r: any) => Array.from({ length: r.renewalsDue }, (_, i) => i + 1);
  if (!due.some((r) => nums(r).some((n) => renewalAction(findEntry(order, r.postId, n), now) !== 'done'))) return;

  const locked: any = await Order.findOneAndUpdate(
    { _id: id, $or: [{ 'payment.lockedAt': null }, { 'payment.lockedAt': { $exists: false } }, { 'payment.lockedAt': { $lt: new Date(now.getTime() - LOCK_STALE_MS) } }] },
    { $set: { 'payment.lockedAt': now } },
    { new: true }
  ).lean();
  if (!locked) return;
  try {
    if (!inField(locked)) return;
    sum.checked++;
    let card: Awaited<ReturnType<typeof cardOnFile>> | undefined;
    for (const r of due) {
      for (const n of nums(r)) {
        const entry = findEntry(locked, r.postId, n);
        const act = renewalAction(entry, now);
        if (act === 'done') continue;
        if (act === 'wait') break;
        if (act === 'review') {
          await setEntry(id, r.postId, n, { status: 'review', note: 'A charge started but its result was not recorded. Check Stripe before collecting.' }, 'pending');
          await notifyStaff(locked, `Renewal needs review (${locked.orderNumber})`, `Renewal ${n} of ${r.postName || 'sign post'}: a charge was started but its result is unknown. Check Stripe; it was not charged again.`);
          sum.review++;
          break;
        }
        card ||= await cardOnFile(locked);
        const ok = await chargeOne(locked, r, n, card, now);
        const after: any = await Order.findById(id).select('renewalCharges').lean();
        const status = findEntry(after, r.postId, n)?.status;
        if (status === 'succeeded') sum.charged++;
        else if (status === 'not_charged') sum.notCharged++;
        else if (status === 'failed') sum.failed++;
        locked.renewalCharges = after.renewalCharges;
        if (!ok) break;
      }
    }
  } finally {
    await Order.updateOne({ _id: id }, { $set: { 'payment.lockedAt': null } });
  }
}

/** Daily job: charges every renewal that has come due and was not charged yet. Safe to run more than once a day. */
export async function runRenewals(now = new Date()) {
  assertStripeConfigured();
  const sum = { checked: 0, charged: 0, failed: 0, notCharged: 0, review: 0, errors: 0 };
  const postIds = (await Inventory.find({ renewalCharge: { $gt: 0 } }).select('_id').lean()).map((p: any) => String(p._id));
  if (!postIds.length) return sum;
  const orders = await Order.find({
    installedAt: { $ne: null },
    removedAt: null,
    status: { $nin: ['Removed', 'Completed'], $not: /cancel/i },
    $or: [{ 'specifications.postId': { $in: postIds } }, { 'specifications.postSetups.postId': { $in: postIds } }],
  })
    .select('_id')
    .limit(BATCH)
    .lean();
  for (const { _id } of orders) {
    try {
      await processOrder(String(_id), now, sum);
    } catch (err) {
      sum.errors++;
      console.error('[renewals] order', String(_id), (err as any)?.message);
    }
  }
  return sum;
}
