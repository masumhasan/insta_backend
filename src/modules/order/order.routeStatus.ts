import type { Request, Response } from 'express';
import { Order } from './order.model';
import { STAFF_ROLES } from '../../middlewares/roleGuard.middleware';
import { NotificationService } from '../notification/notification.service';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { ROUTE_STATUSES, FIELD_ROUTE_STATUSES, CALLED_OFF, routeStatusOf, stopStamp } from './route.status';

/** PATCH /orders/:id/route-status { status, note }. The technician moves their stop along; staff can also reschedule or cancel it. */
export async function changeRouteStatus(id: string, body: { status?: unknown; note?: unknown }, user: any) {
  const staff = (STAFF_ROLES as readonly string[]).includes(user?.role);
  const status = String(body?.status || '');
  const allowed: readonly string[] = staff ? ROUTE_STATUSES.filter((s) => s !== 'Completed') : FIELD_ROUTE_STATUSES;
  if (!allowed.includes(status)) throw new AppError(`Route status must be one of: ${allowed.join(', ')}.`, 400);

  const order: any = await Order.findOne(/^[0-9a-fA-F]{24}$/.test(id) ? { _id: id } : { orderNumber: id });
  const own = order && (order.installerEmail === String(user?.email || '').toLowerCase() || order.installerId === String(user?._id || ''));
  if (!order || (!staff && !own)) throw new AppError('Order not found.', 404);

  const from = routeStatusOf(order);
  if (from === 'Completed' || order.status === 'Cancelled') throw new AppError(`This stop is already ${from.toLowerCase()}.`, 409);
  if (!staff && (from === 'Rescheduled' || from === 'Canceled')) throw new AppError(`The Sign Company marked this stop ${from}. Move on to the next one.`, 409);
  const note = String(body?.note || '').trim().slice(0, 500);
  if (status === 'Unable to Complete Service' && !note) throw new AppError('Say why the service could not be completed.', 400);

  await Order.updateOne(
    { _id: order._id },
    { $set: { routeStop: stopStamp(order, status) }, $push: { routeActivity: { $each: [{ at: new Date(), by: user?.name || '', from, to: status, note }], $slice: -100 } } }
  );

  const where = `${order.type} at ${order.address}`;
  if (!staff && status === 'Unable to Complete Service') {
    await NotificationService.safeNotify({ recipientRole: 'Sign company', title: `Unable to Complete Service (${order.orderNumber})`, message: `${user?.name || 'The technician'} could not complete ${where}: ${note}`, type: 'order', referenceId: order.orderNumber });
  }
  if (staff && CALLED_OFF.includes(status) && order.installerEmail) {
    await NotificationService.safeNotify({ recipientUserId: order.installerId || '', recipientEmail: order.installerEmail, recipientRole: 'Installer', title: `Stop ${status} (${order.orderNumber})`, message: `${where}: no service needed, go to your next stop.${note ? ` ${note}` : ''}`, type: 'order', referenceId: order.orderNumber });
  }
  return { id: order.orderNumber, routeStatus: status };
}

export const setRouteStatus = asyncHandler(async (req: Request, res: Response) =>
  ApiResponse.success(res, 200, 'Route status updated', await changeRouteStatus(String(req.params.id), req.body || {}, (req as any).user))
);
