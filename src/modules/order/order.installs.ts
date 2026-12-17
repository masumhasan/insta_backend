import { Order } from './order.model';
import { normalizeStatus } from './order.workflow';

/**
 * `GET /orders?latestChange=1` (used by the Sign Removal and Change Request forms): puts the newest change request that
 * is not cancelled on each install row, so the form shows the setup as it stands now, not only as first installed.
 * Change requests point at their install with `specifications.existingOrderId` (the install's _id).
 */
export async function withLatestChange<T extends { _id: string }>(rows: T[]): Promise<T[]> {
  const ids = rows.map((r) => String(r._id)).filter(Boolean);
  if (!ids.length) return rows;
  const changes: any[] = await Order.find({ type: 'Sign Change', status: { $not: /^cancell?ed$/i }, 'specifications.existingOrderId': { $in: ids } })
    .sort({ createdAt: -1 })
    .select('orderNumber status createdAt specifications')
    .lean();
  const latest = new Map<string, any>();
  for (const c of changes) {
    const key = String(c.specifications?.existingOrderId);
    if (!latest.has(key)) latest.set(key, c); // newest first: the first one seen per install wins
  }
  return rows.map((r) => {
    const c = latest.get(String(r._id));
    if (!c) return r;
    const s = c.specifications || {};
    return {
      ...r,
      latestChange: {
        orderNumber: c.orderNumber || '',
        status: normalizeStatus(c.status),
        createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : '',
        notes: String(s.notes || ''),
        lockboxCode: String(s.lockboxCode || ''),
        newLockbox: s.newLockbox?.name ? { id: String(s.newLockbox.id || ''), name: String(s.newLockbox.name) } : null,
        pieces: (Array.isArray(s.changePieces) ? s.changePieces : []).map((p: any) => ({ post: Number(p?.post) || 1, slot: String(p?.slot || ''), slotName: String(p?.slotName || ''), name: String(p?.name || ''), to: p?.to?.name ? { id: String(p.to.id || ''), name: String(p.to.name), image: String(p.to.image || '') } : null })),
      },
    };
  });
}
