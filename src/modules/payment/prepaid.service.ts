import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { PrepaidEntry } from './prepaid.model';
import { linkedAgentIds } from '../user/user.links';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const MAX_TOP_UP = 100000;
const dollars = (cents: number) => Number(((Number(cents) || 0) / 100).toFixed(2));
const toCents = (amount: number) => Math.round(amount * 100);

export type BillingOptions = { accountId: string; accountName: string; prepaidEnabled: boolean; prepaidBalance: number; invoiceLater: boolean };

/**
 * Whose prepaid balance / Invoice Later approval an order uses: the customer placing it (an Assistant uses the
 * agent they work for). Staff ordering for someone use that person's account; staff ordering for themselves have none.
 */
export async function billingAccountId(currentUser: any, forUserId?: unknown): Promise<string> {
  const target = isStaff(currentUser) ? String(forUserId || '').trim() : String(currentUser?._id || '');
  if (!OBJECT_ID.test(target)) return '';
  const u: any = await User.findById(target).select('role parentAgentId linkedAgentIds').lean();
  if (!u) return '';
  if (u.role !== 'Assistant') return target;
  // An assistant pays under the agent/office the order is for (one of the accounts they are linked to), else their main one.
  const linked = linkedAgentIds(u);
  const chosen = String(forUserId || '').trim();
  return linked.includes(chosen) ? chosen : linked[0] || target;
}

export async function billingOptions(accountId: string): Promise<BillingOptions> {
  const u: any = OBJECT_ID.test(accountId) ? await User.findById(accountId).select('name prepaidEnabled prepaidBalanceCents paymentMethodPreference').lean() : null;
  return {
    accountId: u ? String(u._id) : '',
    accountName: u?.name || '',
    prepaidEnabled: !!u?.prepaidEnabled,
    prepaidBalance: dollars(u?.prepaidBalanceCents),
    invoiceLater: u?.paymentMethodPreference === 'invoice_later',
  };
}

export const OFFICE_ROLES = ['Team Lead', 'Office Manager'];

/**
 * Who pays an agent's orders: the agent's own `payer` choice, else the office default. When the office pays, it pays only
 * for the order types in the agent's `officeServices` (empty = all); the agent pays any other service themselves.
 */
export const officePaysFor = (agent: any, office: any, orderType?: string) => {
  if ((agent?.payer || (office?.officePays ? 'office' : 'agent')) !== 'office') return false;
  const own: string[] = agent?.officeServices || [];
  const covered = own.length ? own : office?.officeServices || [];
  return !orderType || !covered.length || covered.includes(orderType);
};

/**
 * The agent's active office and whether it pays for `orderType` (see officePaysFor), or null for an independent agent.
 * `notCovered` = the office pays for some services but not this one (the checkout warns the customer).
 */
export async function officeCoverage(accountId: string, orderType?: string) {
  const u: any = OBJECT_ID.test(accountId) ? await User.findById(accountId).select('role officeId payer officeServices').lean() : null;
  if (u?.role !== 'Agent' || !OBJECT_ID.test(String(u.officeId || ''))) return null;
  const office: any = await User.findOne({ _id: u.officeId, role: { $in: OFFICE_ROLES }, status: 'active' }).select('_id name officePays officeServices paymentMethodPreference').lean();
  if (!office) return null;
  const covers = officePaysFor(u, office, orderType);
  return { office, covers, notCovered: !covers && officePaysFor(u, office) };
}

/** The office whose saved card pays a card order: the agent's active office when it covers `orderType`, else null. */
export async function officeCardPayer(accountId: string, orderType?: string): Promise<{ id: string; name: string } | null> {
  const cov = await officeCoverage(accountId, orderType);
  return cov?.covers ? { id: String(cov.office._id), name: String(cov.office.name || '') } : null;
}

/**
 * The balance an order is paid from. An agent moved into an office by staff (`officeId`) draws from the office's
 * balance when the office pays for that agent (see officePaysFor), and then only from it. Otherwise the customer's own
 * balance. `accountId` is the account to deduct from; `viaOffice` tells the checkout it is the office's money.
 */
export async function prepaidSource(accountId: string, orderType?: string): Promise<BillingOptions & { viaOffice: boolean }> {
  const own = await billingOptions(accountId);
  if (!own.accountId) return { ...own, viaOffice: false };
  const cov = await officeCoverage(own.accountId, orderType);
  return cov?.covers ? { ...(await billingOptions(String(cov.office._id))), viaOffice: true } : { ...own, viaOffice: false };
}

/** Invoice Later follows the office: an agent whose office pays for this service may use the office's Invoice Later approval. */
export async function invoiceLaterAllowed(accountId: string, orderType?: string): Promise<boolean> {
  if ((await billingOptions(accountId)).invoiceLater) return true;
  const cov = await officeCoverage(accountId, orderType);
  return !!cov?.covers && cov.office.paymentMethodPreference === 'invoice_later';
}

const record = (userId: string, type: string, amountCents: number, balanceAfterCents: number, extra: { orderNumber?: string; note?: string; by?: string } = {}) =>
  PrepaidEntry.create({ userId, type, amountCents, balanceAfterCents, ...extra });

/**
 * Takes `amount` dollars from the balance in one atomic update (only when prepaid is on and the balance covers it),
 * so two orders at once can never spend the same money. Returns the new balance in cents.
 */
export async function deductPrepaid(accountId: string, amount: number): Promise<number> {
  const cents = toCents(amount);
  const updated: any = await User.findOneAndUpdate(
    { _id: accountId, prepaidEnabled: true, prepaidBalanceCents: { $gte: cents } },
    { $inc: { prepaidBalanceCents: -cents } },
    { new: true }
  )
    .select('prepaidBalanceCents')
    .lean();
  if (!updated) throw new AppError('The prepaid balance is not enough for this order, or prepaid is not active. Choose another payment method.', 402);
  return updated.prepaidBalanceCents;
}

/** Puts a deduction back (the order could not be created). */
export async function returnPrepaid(accountId: string, amount: number) {
  const cents = toCents(amount);
  if (cents > 0) await User.updateOne({ _id: accountId }, { $inc: { prepaidBalanceCents: cents } });
}

export const recordOrderDeduction = (accountId: string, amount: number, balanceAfterCents: number, orderNumber: string, by: string) =>
  record(accountId, 'order', -toCents(amount), balanceAfterCents, { orderNumber, by, note: 'Order paid from prepaid balance' });

/** Staff only: turn prepaid on/off and/or approve Invoice Later. */
export async function updateBillingAccount(userId: string, body: { prepaidEnabled?: unknown; invoiceLater?: unknown }) {
  if (!OBJECT_ID.test(userId)) throw new AppError('Invalid user id.', 400);
  const set: Record<string, unknown> = {};
  if (body.prepaidEnabled !== undefined) set.prepaidEnabled = body.prepaidEnabled === true || body.prepaidEnabled === 'true';
  if (body.invoiceLater !== undefined) set.paymentMethodPreference = body.invoiceLater === true || body.invoiceLater === 'true' ? 'invoice_later' : 'credit_card';
  const updated = await User.findByIdAndUpdate(userId, { $set: set }, { new: true }).select('_id');
  if (!updated) throw new AppError('User not found.', 404);
  return billingOptions(userId);
}

/** Staff only: adds money to an activated prepaid account. */
export async function topUpPrepaid(userId: string, amount: unknown, note: unknown, staff: any) {
  if (!OBJECT_ID.test(userId)) throw new AppError('Invalid user id.', 400);
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TOP_UP) throw new AppError(`Enter an amount between $0.01 and $${MAX_TOP_UP}.`, 400);
  const cents = toCents(value);
  const updated: any = await User.findOneAndUpdate({ _id: userId, prepaidEnabled: true }, { $inc: { prepaidBalanceCents: cents } }, { new: true })
    .select('prepaidBalanceCents')
    .lean();
  if (!updated) throw new AppError('Activate prepaid for this customer before adding money.', 400);
  await record(userId, 'top_up', cents, updated.prepaidBalanceCents, { note: String(note || '').trim().slice(0, 200), by: staff?.name || 'Staff' });
  return billingOptions(userId);
}

/**
 * Staff only: takes money off the balance when the customer is refunded outside an order (e.g. they cancel services).
 * One atomic update that only succeeds while the balance covers it, so it can never go below zero. Recorded as a
 * "Refund" line with the reason. `amount` defaults to the whole balance. The refund itself is paid back by hand.
 */
export async function withdrawPrepaid(userId: string, amount: unknown, reason: unknown, staff: any) {
  if (!OBJECT_ID.test(userId)) throw new AppError('Invalid user id.', 400);
  const why = String(reason || '').trim().slice(0, 200);
  if (!why) throw new AppError('Give a reason for removing the balance.', 400);
  const current: any = await User.findById(userId).select('prepaidBalanceCents').lean();
  if (!current) throw new AppError('User not found.', 404);
  const cents = amount === undefined || amount === null || amount === '' ? Number(current.prepaidBalanceCents) || 0 : toCents(Number(amount));
  if (!Number.isFinite(cents) || cents <= 0) throw new AppError('There is no balance to remove, or the amount is not valid.', 400);
  const updated: any = await User.findOneAndUpdate({ _id: userId, prepaidBalanceCents: { $gte: cents } }, { $inc: { prepaidBalanceCents: -cents } }, { new: true })
    .select('prepaidBalanceCents')
    .lean();
  if (!updated) throw new AppError('The amount is more than the current balance.', 409);
  await record(userId, 'refund', -cents, updated.prepaidBalanceCents, { note: `Balance refunded: ${why}`, by: staff?.name || 'Staff' });
  return { ...(await billingOptions(userId)), history: await prepaidHistory(userId) };
}

export async function prepaidHistory(userId: string) {
  if (!OBJECT_ID.test(userId)) throw new AppError('Invalid user id.', 400);
  const rows: any[] = await PrepaidEntry.find({ userId }).sort({ createdAt: -1 }).limit(50).lean();
  return rows.map((r) => ({
    id: String(r._id),
    type: r.type,
    amount: dollars(r.amountCents),
    balanceAfter: dollars(r.balanceAfterCents),
    orderNumber: r.orderNumber || '',
    note: r.note || '',
    by: r.by || '',
    date: r.createdAt,
  }));
}

/**
 * Admin only: removes a balance line that was entered by mistake and takes its effect back out of the balance (and out of
 * the running balance shown on the later lines). Only "Funds added" / adjustment lines can go: order and refund lines belong
 * to an order. A top-up that has already been spent cannot be removed (409), so the balance never goes below zero.
 */
export async function removePrepaidEntry(userId: string, entryId: string) {
  if (!OBJECT_ID.test(userId) || !OBJECT_ID.test(entryId)) throw new AppError('Invalid id.', 400);
  const entry: any = await PrepaidEntry.findOne({ _id: entryId, userId }).lean();
  if (!entry) throw new AppError('Balance record not found.', 404);
  if (!['top_up', 'adjustment'].includes(entry.type)) {
    throw new AppError('Order and refund lines cannot be removed here. Cancel or refund the order instead.', 409);
  }
  const cents = Number(entry.amountCents) || 0;
  const updated = await User.findOneAndUpdate({ _id: userId, prepaidBalanceCents: { $gte: cents } }, { $inc: { prepaidBalanceCents: -cents } });
  if (!updated) throw new AppError('Part of this amount has already been spent on orders, so the record cannot be removed.', 409);
  const removed = await PrepaidEntry.deleteOne({ _id: entryId });
  if (!removed.deletedCount) {
    // Someone else removed it at the same moment: put our change back.
    await User.updateOne({ _id: userId }, { $inc: { prepaidBalanceCents: cents } });
    throw new AppError('Balance record not found.', 404);
  }
  await PrepaidEntry.updateMany({ userId, createdAt: { $gt: entry.createdAt } }, { $inc: { balanceAfterCents: -cents } });
  return { ...(await billingOptions(userId)), history: await prepaidHistory(userId) };
}

/** Puts money back on a customer's balance (a cancelled order that was paid from it) and records the line. Returns the new balance in dollars. */
export async function refundPrepaid(accountId: string, amount: number, orderNumber: string, by: string): Promise<number> {
  const cents = toCents(amount);
  const updated: any = await User.findOneAndUpdate({ _id: accountId }, { $inc: { prepaidBalanceCents: cents } }, { new: true }).select('prepaidBalanceCents').lean();
  if (!updated) throw new AppError('The prepaid account for this order no longer exists.', 409);
  await record(accountId, 'refund', cents, updated.prepaidBalanceCents, { orderNumber, by, note: 'Order cancelled' });
  return dollars(updated.prepaidBalanceCents);
}
