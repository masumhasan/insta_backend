import { Request, Response } from 'express';
import { Order } from './order.model';
import { postExtraCharge } from './order.extraCharge';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { pageParams, slicePage } from '../../utils/paginate';

const money = (n: number) => Number(n.toFixed(2));
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);

/** What a removal's checklist marks missing (whole units and post hardware parts) with the replacement cost of each. Same sums as the portals' removal summary. */
export function missingLines(pullList: any[] | undefined): { label: string; fee: number }[] {
  return (pullList || []).flatMap((r: any) => [
    ...(r.condition === 'missing' ? [{ label: String(r.product || 'Item'), fee: num(r.cost) }] : []),
    ...(Array.isArray(r.hardware) ? r.hardware.filter((h: any) => h?.missing).map((h: any) => ({ label: `${r.product} · (${h.qty || 1}) ${h.name}`, fee: num(h.cost) })) : []),
  ]);
}

/** The queue: removal orders with something marked missing, newest first. `decision` is set once the Sign Company charged or waived the fee. */
export const listReplacementFees = asyncHandler(async (req: Request, res: Response) => {
  const paging = pageParams(req.query);
  const orders: any[] = await Order.find({ type: 'Removal', pullList: { $elemMatch: { $or: [{ condition: 'missing' }, { 'hardware.missing': true }] } } })
    .select('orderNumber address agent status paymentStatus pullList replacementFee updatedAt')
    .sort({ updatedAt: -1 })
    .limit(paging ? 0 : 300) // paged: the Pending / Decided counts cover every removal
    .lean();
  const rows = orders.map((o) => {
    const items = missingLines(o.pullList);
    return { id: String(o._id), orderNumber: o.orderNumber, address: o.address, agent: o.agent, status: o.status, paymentStatus: o.paymentStatus, items, fee: money(items.reduce((s, i) => s + i.fee, 0)), decision: o.replacementFee || null };
  });
  const queue = rows.filter((r) => r.items.length);
  if (!paging) return ApiResponse.success(res, 200, 'Replacement fees retrieved', queue);
  const decided = req.query.tab === 'decided';
  const { rows: data, meta } = slicePage(queue.filter((r) => !!r.decision === decided), paging);
  const decidedCount = queue.filter((r) => r.decision).length;
  return ApiResponse.success(res, 200, 'Replacement fees retrieved', data, { ...meta, pending: queue.length - decidedCount, decided: decidedCount });
});

/**
 * The Sign Company decides a missing-items replacement fee: charge it (it goes onto the customer's invoice as an extra charge) or waive it.
 * The amount is worked out on the server; a charge may be lowered, never raised. The decision is claimed atomically, so it is made once.
 */
export const decideReplacementFee = asyncHandler(async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const decision = String(req.body?.decision || '');
  const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
  if (decision !== 'charge' && decision !== 'waive') throw new AppError('Choose to charge or waive the fee.', 400);
  if (decision === 'waive' && !reason) throw new AppError('Give a short reason for waiving the fee.', 400);

  const id = String(req.params.id);
  const order: any = await Order.findOne({ $or: [{ _id: /^[0-9a-fA-F]{24}$/.test(id) ? id : null }, { orderNumber: id }] });
  if (!order || order.type !== 'Removal') throw new AppError('Removal order not found.', 404);
  const items = missingLines(order.pullList);
  if (!items.length) throw new AppError('Nothing is marked missing on this order.', 400);
  const owed = money(items.reduce((s, i) => s + i.fee, 0));

  let amount = 0;
  if (decision === 'charge') {
    amount = req.body?.amount === undefined || req.body?.amount === '' ? owed : money(Number(req.body.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw new AppError(owed > 0 ? 'Enter an amount greater than zero.' : 'These items have no replacement cost. Set their costs in Inventory, or waive the fee.', 400);
    if (amount > owed + 0.005) throw new AppError(`The fee cannot be more than the replacement cost ($${owed.toFixed(2)}).`, 400);
  }

  const record = { status: decision === 'charge' ? 'Charged' : 'Waived', amount, owed, reason, by: actor?.name || 'Staff', byId: String(actor?._id || ''), at: new Date() };
  const claim = await Order.updateOne({ _id: order._id, replacementFee: { $exists: false } }, { $set: { replacementFee: record } });
  if (!claim.modifiedCount) throw new AppError('This replacement fee was already decided.', 409);
  if (decision === 'charge') {
    try {
      await postExtraCharge(order, `Replacement fee — missing items (${items.map((i) => i.label).join(', ')})`.slice(0, 120), amount, actor);
    } catch (err) {
      await Order.updateOne({ _id: order._id }, { $unset: { replacementFee: '' } }).catch(() => undefined);
      throw err;
    }
  }
  return ApiResponse.success(res, 200, decision === 'charge' ? 'Replacement fee added to the customer invoice' : 'Replacement fee waived', record);
});
