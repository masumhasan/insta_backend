import { Order } from '../order/order.model';

/** An order counts as finished once the work is in the field or done. */
const DONE_STATUSES = ['Completed', 'Installed', 'Removed', 'Delivered'];
const CANCELLED = ['Cancelled', 'cancelled', 'Canceled'];

export type CustomerStats = {
  totalOrders: number;
  completedOrders: number;
  /** Whole days since the last order was placed; null when there is none yet. */
  inactiveDays: number | null;
  avgThisYear: number;
  avgLastYear: number;
};

const EMPTY: CustomerStats = { totalOrders: 0, completedOrders: 0, inactiveDays: null, avgThisYear: 0, avgLastYear: 0 };
const money = (n: number) => Number((n || 0).toFixed(2));

/**
 * Real order counts for agents/offices, from the orders collection: an order belongs to its `agentId`
 * (or, for an assistant's own older orders, to the `parentAgentId`). Cancelled orders are left out.
 * Sale price = order total; the averages cover orders placed in the calendar year.
 */
export async function customerStats(ids: string[]): Promise<Map<string, CustomerStats>> {
  const out = new Map<string, CustomerStats>();
  if (!ids.length) return out;
  const now = new Date();
  const thisYear = new Date(now.getFullYear(), 0, 1);
  const lastYear = new Date(now.getFullYear() - 1, 0, 1);
  const inYear = (from: Date, to: Date) => ({ $and: [{ $gte: ['$createdAt', from] }, { $lt: ['$createdAt', to] }] });
  const rows: any[] = await Order.aggregate([
    { $match: { status: { $nin: CANCELLED }, $or: [{ agentId: { $in: ids } }, { parentAgentId: { $in: ids } }] } },
    { $addFields: { owner: { $cond: [{ $in: ['$agentId', ids] }, '$agentId', '$parentAgentId'] } } },
    {
      $group: {
        _id: '$owner',
        total: { $sum: 1 },
        done: { $sum: { $cond: [{ $in: ['$status', DONE_STATUSES] }, 1, 0] } },
        last: { $max: '$createdAt' },
        thisSum: { $sum: { $cond: [inYear(thisYear, new Date(now.getFullYear() + 1, 0, 1)), { $ifNull: ['$totalAmount', 0] }, 0] } },
        thisCount: { $sum: { $cond: [inYear(thisYear, new Date(now.getFullYear() + 1, 0, 1)), 1, 0] } },
        lastSum: { $sum: { $cond: [inYear(lastYear, thisYear), { $ifNull: ['$totalAmount', 0] }, 0] } },
        lastCount: { $sum: { $cond: [inYear(lastYear, thisYear), 1, 0] } },
      },
    },
  ]);
  for (const r of rows) {
    out.set(String(r._id), {
      totalOrders: r.total,
      completedOrders: r.done,
      inactiveDays: r.last ? Math.max(0, Math.floor((now.getTime() - new Date(r.last).getTime()) / 86_400_000)) : null,
      avgThisYear: r.thisCount ? money(r.thisSum / r.thisCount) : 0,
      avgLastYear: r.lastCount ? money(r.lastSum / r.lastCount) : 0,
    });
  }
  return out;
}

export const statsOf = (map: Map<string, CustomerStats>, id: string) => map.get(id) ?? EMPTY;
