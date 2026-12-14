import { Request, Response } from 'express';
import { Order } from './order.model';
import { ClientInvoice } from '../invoice/invoice.model';
import { ClientInvoiceService } from '../invoice/clientInvoice.service';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { withExtraCharge } from './order.pricing';

/** Statuses where the job is out in the field or finished, so the price is closed. */
const CLOSED = /^(installed|removed|completed|cancel|delayed by weather)/i;
const PAYMENT_OK = ['Paid', 'Unpaid', 'Failed', 'Pending'];
const money = (n: number) => Number(n.toFixed(2));

/**
 * Adds a flat charge to an order's total and its client invoice. A paid invoice keeps what was collected as a payment, so the
 * balance shows only the extra. Only applies if the order has not changed since it was read (stops a double click charging twice).
 */
export async function postExtraCharge(order: any, label: string, amount: number, actor: any) {
  if (!PAYMENT_OK.includes(String(order.paymentStatus || 'Paid'))) throw new AppError('This order has a refund on it, so an extra charge cannot be added.', 400);
  const total = Number(order.totalAmount) || Number(String(order.price || '').replace(/[^0-9.-]/g, '')) || 0;
  const next = withExtraCharge({ totalAmount: total, paymentStatus: order.paymentStatus || 'Paid', amountSettled: order.amountSettled }, amount);
  const entry = { id: `extra-${Date.now()}`, label, amount, addedBy: actor?.name || 'Staff', addedById: String(actor?._id || ''), addedAt: new Date() };
  const done = await Order.updateOne(
    { _id: order._id, totalAmount: order.totalAmount, paymentStatus: order.paymentStatus, status: order.status },
    { $set: { ...next, price: `$${next.totalAmount.toFixed(2)}` }, $push: { extraCharges: entry } }
  );
  if (!done.matchedCount) throw new AppError('This order was just updated. Reload it and try again.', 409);

  const inv = await ClientInvoice.findOne({ orderId: order.orderNumber });
  if (!inv) {
    await ClientInvoiceService.syncFromOrder(await Order.findById(order._id).lean());
  } else {
    const wasPaid = inv.payment === 'Paid';
    const settled = wasPaid && !inv.payments?.length && inv.price > 0;
    await ClientInvoice.updateOne(
      { _id: inv._id },
      {
        $set: { price: money(Number(inv.price) + amount), subtotal: money((Number(inv.subtotal) || Number(inv.price)) + amount), payment: wasPaid ? 'Unpaid' : inv.payment },
        $push: {
          lineItems: { label: `Additional charge — ${label}`, quantity: 1, unitPrice: amount, total: amount },
          ...(settled ? { payments: { id: `pay-${Date.now()}`, amount: inv.price, method: inv.paymentMethod || order.paymentMethod || '', reference: inv.paymentReference || '', date: inv.paymentDate || '', recordedBy: 'System', recordedAt: new Date().toISOString() } } : {}),
        },
      }
    );
  }
  return { entry, totalAmount: next.totalAmount, paymentStatus: next.paymentStatus };
}

/** Staff add a flat extra charge to an order that is not in the field yet. It goes into the order total and the client invoice. */
export const addExtraCharge = asyncHandler(async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const label = String(req.body?.label ?? '').trim().slice(0, 120);
  const amount = money(Number(req.body?.amount));
  if (!label) throw new AppError('Enter what the extra charge is for.', 400);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new AppError('Enter an amount greater than zero.', 400);

  const id = String(req.params.id);
  const order: any = await Order.findOne({ $or: [{ _id: /^[0-9a-fA-F]{24}$/.test(id) ? id : null }, { orderNumber: id }] });
  if (!order) throw new AppError('Order not found.', 404);
  if (CLOSED.test(String(order.status))) throw new AppError('An extra charge can only be added before the order goes into the field or is completed.', 400);

  const { entry, totalAmount, paymentStatus } = await postExtraCharge(order, label, amount, actor);
  return ApiResponse.success(res, 201, 'Extra charge added', { ...entry, totalAmount, paymentStatus });
});
