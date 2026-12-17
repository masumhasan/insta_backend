import { Request, Response } from 'express';
import { Order } from './order.model';
import { asyncHandler } from '../../utils/asyncHandler';
import { ApiResponse } from '../../utils/apiResponse';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `GET /orders/address-check?address=` (staff): the live installs already placed at an address, so the New Sign Install
 * form can say "this address already has a sign" before the order is placed. Only a notice, ordering is still allowed.
 */
export const checkAddress = asyncHandler(async (req: Request, res: Response) => {
  const address = String(req.query.address || '').trim();
  if (address.length < 5) return ApiResponse.success(res, 200, 'Address checked', { matches: [] });
  const rows: any[] = await Order.find({
    type: 'Installation',
    address: { $regex: `^\\s*${escapeRegex(address)}\\s*$`, $options: 'i' },
    status: { $not: /^(cancell?ed|removed|completed)$/i },
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .select('orderNumber status agent createdAt specifications.unitAptNumber')
    .lean();
  const matches = rows.map((r) => ({
    orderNumber: r.orderNumber,
    status: r.status,
    agent: r.agent || '',
    unit: String(r.specifications?.unitAptNumber || ''),
    createdAt: r.createdAt,
  }));
  return ApiResponse.success(res, 200, 'Address checked', { matches });
});
