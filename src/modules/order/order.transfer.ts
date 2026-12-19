import { Request, Response } from 'express';
import { Order } from './order.model';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

/**
 * Staff move currently installed properties from one account to another (Office -> Office, Office -> Agent, Agent -> Office...),
 * e.g. when an agent changes office and the signs stay with them. Only orders that are "Installed" move; the order keeps its
 * number, photos, pull list, money and invoice, and only its owner changes. The move is written to the order's internal
 * notes (who, from, to, why) so it can be audited.
 */
const OWNER_ROLES = ['Agent', 'Team Lead', 'Office Manager'];
const INACTIVE = ['blocked', 'rejected', 'pending_approval', 'pending'];
const isId = (v: unknown) => /^[0-9a-fA-F]{24}$/.test(String(v));

export const transferInstalledOrders = asyncHandler(async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const { fromId, toId } = req.body || {};
  const note = String(req.body?.note ?? '').trim().slice(0, 500);
  if (!isId(fromId) || !isId(toId)) throw new AppError('Choose the account the properties move from and the account they move to.', 400);
  if (String(fromId) === String(toId)) throw new AppError('Choose a different account to move the properties to.', 400);
  const picked: string[] | null = req.body?.orderIds === undefined ? null : Array.isArray(req.body.orderIds) ? req.body.orderIds.map(String) : [];
  if (picked && (!picked.length || picked.length > 500 || !picked.every(isId))) throw new AppError('Choose between 1 and 500 properties to move.', 400);
  const orderIds = picked;

  const [from, to]: any[] = await Promise.all([User.findById(fromId).select('name role').lean(), User.findById(toId).select('name role status parentAgentId').lean()]);
  if (!from) throw new AppError('The account the properties move from was not found.', 404);
  if (!to || INACTIVE.includes(to.status) || !OWNER_ROLES.includes(to.role)) throw new AppError('Properties can only move to an active agent or office.', 400);

  // Orders carry the owner's id, and older ones only the name, the same two keys the portals use to show them.
  const filter: any = { $or: [{ agentId: String(fromId) }, { agent: from.name }], status: /^installed$/i, ...(orderIds ? { _id: { $in: orderIds } } : {}) };
  const orders: any[] = await Order.find(filter).select('_id orderNumber').lean();
  if (orderIds && orders.length !== orderIds.length) throw new AppError('Some of the chosen properties are not installed orders of the account they move from.', 400);
  if (!orders.length) throw new AppError(`${from.name} has no installed properties to move.`, 404);

  const text = `Property moved from ${from.name} to ${to.name}${note ? `: ${note}` : ''}. Its invoice stays with ${from.name}, who paid it.`;
  const entry = { id: `transfer-${Date.now()}`, text, status: 'Ownership transfer', mentions: [], author: actor?.name || 'Staff', authorId: String(actor?._id || ''), createdAt: new Date() };
  // The status guard keeps an order that changed in the meantime (e.g. just removed) from being moved.
  const done = await Order.updateMany(
    { _id: { $in: orders.map((o) => o._id) }, status: /^installed$/i },
    { $set: { agentId: String(to._id), agent: to.name, parentAgentId: to.parentAgentId || '' }, $push: { noteLog: entry } }
  );
  return ApiResponse.success(res, 200, `${done.modifiedCount} installed ${done.modifiedCount === 1 ? 'property' : 'properties'} moved to ${to.name}`, {
    moved: done.modifiedCount,
    orderNumbers: orders.map((o) => o.orderNumber),
    from: { id: String(from._id), name: from.name },
    to: { id: String(to._id), name: to.name },
  });
});
