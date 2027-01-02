import type { Request, Response } from 'express';
import { Order } from './order.model';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { printItemsOf } from './order.printJob';

/** PATCH /orders/:id/print-progress { key, printed?, checked? } (staff). */
export async function savePrintProgress(id: string, body: { key?: unknown; printed?: unknown; checked?: unknown }) {
  const order: any = await Order.findOne(/^[0-9a-fA-F]{24}$/.test(id) ? { _id: id } : { orderNumber: id }).lean();
  if (!order) throw new AppError('Order not found.', 404);
  if (/^(cancell?ed|completed)$/i.test(String(order.status))) throw new AppError(`This order is ${order.status}.`, 409);
  const da = order.designApproval;
  if (da?.required && da.status !== 'approved') throw new AppError('The customer has not approved the design yet, so nothing can be printed.', 409);

  const item = printItemsOf(order).find((i) => i.key === body?.key);
  if (!item) throw new AppError('That print item is not on this order.', 404);
  const printed = body.printed === undefined ? item.printed : Number(body.printed);
  if (!Number.isInteger(printed) || printed < 0 || printed > item.quantity) throw new AppError(`Printed quantity must be between 0 and ${item.quantity}.`, 400);
  const checked = body.checked === undefined ? item.checked : body.checked === true;
  if (checked && printed < item.quantity) throw new AppError(`Print all ${item.quantity} before ticking it as inspected.`, 400);

  await Order.updateOne({ _id: order._id }, { $set: { [`printProgress.${item.key}`]: { printed, checked } } });
  return { key: item.key, printed, checked };
}

export const setPrintProgress = asyncHandler(async (req: Request, res: Response) =>
  ApiResponse.success(res, 200, 'Print progress saved', await savePrintProgress(String(req.params.id), req.body || {}))
);
