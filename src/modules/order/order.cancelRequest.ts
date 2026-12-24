import { Request, Response } from 'express';
import type { AuthRequest } from '../../middlewares/auth.middleware';
import { Order } from './order.model';
import { isOrderVisibleToUser } from './order.service';
import { NotificationService } from '../notification/notification.service';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { formatUsDate } from '../../utils/formatUsDate';
import { getCancellationBufferHours } from '../ops/ops.fieldSettings';
import { appointmentStart, hoursUntil } from './order.appointment';

const CLOSED = /^(cancell?ed|completed)$/i;

const findOrder = async (id: string) => {
  const order: any = await Order.findOne({ $or: [{ _id: /^[0-9a-fA-F]{24}$/.test(id) ? id : null }, { orderNumber: id }] });
  if (!order) throw new AppError('Order not found.', 404);
  return order;
};

const line = (order: any, text: string) => {
  order.notes = [order.notes, `[${formatUsDate(new Date())}] ${text}`].filter(Boolean).join('\n');
};

/**
 * Agents, Assistants and Team Leads cannot cancel an order themselves. They ask, with a reason, and the sign company
 * decides (and whether to charge a cancellation fee). One open request per order; staff are notified.
 */
export const requestCancellation = asyncHandler(async (req: Request, res: Response) => {
  const user = (req as AuthRequest).user as any;
  const order = await findOrder(String(req.params.id));
  if (!(await isOrderVisibleToUser(order, user))) throw new AppError('Access forbidden for this order.', 403);
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!reason) throw new AppError('Please tell us why you want to cancel this order.', 400);
  if (CLOSED.test(String(order.status || ''))) throw new AppError('This order is already cancelled or completed.', 409);
  if (order.cancelRequest?.status === 'requested') throw new AppError('A cancellation has already been requested for this order.', 409);

  // Settings > Schedules > Cancellation Buffer Time: inside it the request is flagged so staff know a fee may apply.
  const buffer = await getCancellationBufferHours();
  const start = buffer ? await appointmentStart(order) : null;
  const insideBuffer = !!start && hoursUntil(start) < buffer;
  const flag = insideBuffer ? ` (inside the ${buffer}-hour cancellation window)` : '';
  order.cancelRequest = { status: 'requested', reason, requestedBy: user.name || 'Customer', requestedById: String(user._id), requestedAt: new Date(), insideBuffer };
  line(order, `Cancellation requested by ${user.name || 'customer'}${flag}: ${reason}`);
  await order.save();
  await NotificationService.safeNotify({
    recipientRole: 'Sign company',
    title: `Cancellation Requested (${order.orderNumber})`,
    message: `${user.name || 'A customer'} asked to cancel ${order.type} at ${order.address}${flag}. Reason: ${reason}`,
    type: 'order',
    referenceId: order.orderNumber,
    createdBy: user.name || 'Customer',
  });
  return ApiResponse.success(res, 200, 'Cancellation requested', { id: order.orderNumber, cancelRequest: order.cancelRequest });
});

/** Staff turn a request down: the order carries on, the request is cleared and the requester is told. */
export const declineCancellation = asyncHandler(async (req: Request, res: Response) => {
  const user = (req as AuthRequest).user as any;
  const order = await findOrder(String(req.params.id));
  const request = order.cancelRequest;
  if (request?.status !== 'requested') throw new AppError('There is no cancellation request on this order.', 404);
  const note = String(req.body?.note || '').trim().slice(0, 500);
  order.set('cancelRequest', undefined);
  line(order, `Cancellation request declined by ${user.name || 'staff'}${note ? `: ${note}` : '.'}`);
  await order.save();
  if (request.requestedById) {
    await NotificationService.safeNotify({
      recipientUserId: String(request.requestedById),
      title: `Cancellation Declined (${order.orderNumber})`,
      message: `Your request to cancel ${order.type} at ${order.address} was declined and the order stays active.${note ? ` ${note}` : ''}`,
      type: 'order',
      referenceId: order.orderNumber,
      createdBy: user.name || 'Staff',
    });
  }
  return ApiResponse.success(res, 200, 'Cancellation request declined', { id: order.orderNumber });
});
