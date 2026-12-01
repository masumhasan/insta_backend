import { Request, Response } from 'express';
import { ServiceItem } from './service.model';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Procurement expenses (catalog items of type `variant`, amount = price) between two dates, with a subtotal per category.
 * An expense is dated by its Purchase Date, or by the day it was entered when none was given.
 * Defaults: 1 January of this year up to today.
 */
export async function procurementSummary(rawFrom: unknown, rawTo: unknown) {
  const today = new Date().toISOString().slice(0, 10);
  const from = typeof rawFrom === 'string' && rawFrom ? rawFrom : `${today.slice(0, 4)}-01-01`;
  const to = typeof rawTo === 'string' && rawTo ? rawTo : today;
  if (!DAY.test(from) || !DAY.test(to)) throw new AppError('Dates must look like YYYY-MM-DD.', 400);
  if (from > to) throw new AppError('The From date must not be after the To date.', 400);

  const rows = await ServiceItem.aggregate([
    { $match: { type: 'variant' } },
    {
      $addFields: {
        day: {
          $cond: [
            { $regexMatch: { input: { $ifNull: ['$options.purchaseDate', ''] }, regex: DAY } },
            '$options.purchaseDate',
            { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          ],
        },
      },
    },
    { $match: { day: { $gte: from, $lte: to } } },
    {
      $group: {
        _id: { $cond: [{ $gt: [{ $strLenCP: { $trim: { input: { $ifNull: ['$category', ''] } } } }, 0] }, '$category', 'Uncategorized'] },
        total: { $sum: { $ifNull: ['$price', 0] } },
        count: { $sum: 1 },
      },
    },
    { $sort: { total: -1, _id: 1 } },
  ]);

  const categories = rows.map((r: any) => ({ category: String(r._id), total: money(r.total), count: r.count as number }));
  return {
    from,
    to,
    total: money(categories.reduce((s, c) => s + c.total, 0)),
    count: categories.reduce((s, c) => s + c.count, 0),
    categories,
  };
}

export const getProcurementSummary = asyncHandler(async (req: Request, res: Response) => {
  const data = await procurementSummary(req.query.from, req.query.to);
  return ApiResponse.success(res, 200, 'Procurement summary retrieved', data);
});
