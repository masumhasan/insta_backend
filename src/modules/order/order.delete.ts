import { Request, Response } from 'express';
import type { AuthRequest } from '../../middlewares/auth.middleware';
import { Order } from './order.model';
import { syncInstallFromRemoval } from './order.service';
import { ClientInvoice, TechnicianInvoice } from '../invoice/invoice.model';
import { recalculateTechTotals } from '../invoice/technicianInvoice.service';
import { MediaDelivery, MediaTask } from '../ops/ops.model';
import { logOrderMove } from '../inventory/inventory.reserve';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

/**
 * Admin / Sign company permanently remove an order and what hangs off it: its client invoice, its line on a pending
 * technician invoice, its media task/delivery and its Cloudinary photos. Refused while real money (a card charge or a
 * prepaid deduction) is still on it, or when it sits on a paid technician invoice: refund / cancel those instead.
 */
export const deleteOrder = asyncHandler(async (req: Request, res: Response) => {
  // A Sign company cannot delete orders in its own portal; only an Admin, including an Admin acting as that Sign company.
  const { user, impersonatedBy } = req as AuthRequest;
  if (user?.role === 'Sign company' && !impersonatedBy) throw new AppError('Orders can only be deleted by an Admin.', 403);
  const id = String(req.params.id);
  const order: any = await Order.findOne({ $or: [{ _id: /^[0-9a-fA-F]{24}$/.test(id) ? id : null }, { orderNumber: id }] });
  if (!order) throw new AppError('Order not found.', 404);
  const no = String(order.orderNumber || '');

  const p = order.payment || {};
  if (order.paymentStatus === 'Paid' && (p.intentId || p.prepaid)) {
    throw new AppError('This order has a payment on it. Refund it first, then delete the order.', 409);
  }
  const techInvoices: any[] = no ? await TechnicianInvoice.find({ 'appointmentList.orderId': no }) : [];
  if (techInvoices.some((t) => t.status === 'paid')) {
    throw new AppError('This order is on a technician invoice that is already paid, so it cannot be deleted.', 409);
  }

  await Order.deleteOne({ _id: order._id });
  await syncInstallFromRemoval(order, true);
  if (!/^(installed|removed|completed|cancell?ed)$/i.test(String(order.status))) await logOrderMove(order, 'Released', 'order deleted, back in available stock');

  for (const t of techInvoices) {
    t.appointmentList = t.appointmentList.filter((a: any) => a.orderId !== no);
    recalculateTechTotals(t);
    await t.save();
  }
  if (no) {
    await Promise.all([ClientInvoice.deleteMany({ orderId: no }), MediaTask.deleteMany({ orderNumber: no }), MediaDelivery.deleteMany({ orderNumber: no })]);
  }
  // Photos last and never blocking: the order is already gone, a failed Cloudinary call only leaves an orphan file.
  const ids = [...(order.photos || []), ...(order.pullList || [])].map((x: any) => x?.publicId).filter(Boolean);
  await Promise.allSettled(ids.map((pid: string) => CloudinaryService.deleteAsset(pid)));

  return ApiResponse.success(res, 200, `Order ${no} deleted`, { id: String(order._id), orderNumber: no });
});
