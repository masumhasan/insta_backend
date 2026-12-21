import { Order } from '../order/order.model';
import { Inventory } from './inventory.model';
import { AppError } from '../../utils/apiError';

/**
 * Stock held by open orders. Nothing is written to the inventory rows: an item's `available` stays the warehouse's on-hand count
 * and "available to order" = on hand minus what open orders still need. An order holds its items from the moment it is placed
 * until it is Installed / Removed / Completed or Cancelled (when it is Installed, inventory.cycle.ts moves the items from
 * `available` to `installed`, and a removal moves them back); a deleted order simply no longer exists. Removal orders bring items back, so they hold nothing.
 */
const HOLDING_TYPES = ['Installation', 'For Sale Directionals', 'Open House Services', 'Sign Change'];
const RELEASED = /^(installed|removed|completed|cancell?ed)$/i;
const OID = /^[0-9a-f]{24}$/i;
const idOf = (v: any) => String(v?.id ?? v?._id ?? v ?? '').trim();

type Orderish = { type?: string; specifications?: any };

/** Inventory item id -> units this order needs (custom printed pieces are made for the order, not taken from stock). */
export function stockLinesOf(order: Orderish): Map<string, number> {
  const s = order.specifications || {};
  const out = new Map<string, number>();
  const add = (v: any, qty = 1) => {
    const id = idOf(v);
    if (OID.test(id)) out.set(id, (out.get(id) || 0) + qty);
  };
  if (order.type === 'Installation') {
    const setups: any[] = Array.isArray(s.postSetups) && s.postSetups.length ? s.postSetups : s.postId ? [{ postId: s.postId, slots: s.slots }] : [];
    for (const setup of setups) {
      add(setup?.postId);
      for (const slot of Object.values(setup?.slots || {}) as any[]) if (!slot?.custom) add(slot);
    }
    add(s.lockbox);
  } else if (order.type === 'For Sale Directionals' || order.type === 'Open House Services') {
    for (const pick of Object.values(s.signs || {}) as any[]) add(pick, Math.max(1, Math.floor(Number(pick?.quantity)) || 1));
  } else if (order.type === 'Sign Change') {
    for (const p of Array.isArray(s.changePieces) ? s.changePieces : []) add(p?.to);
    add(s.newLockbox);
  }
  return out;
}

/** Units held by open orders, per inventory item id. `exceptOrderId` leaves one order out (when that order is being checked or edited). */
export async function reservedByItem(exceptOrderId?: string): Promise<Map<string, number>> {
  const open = await Order.find({ type: { $in: HOLDING_TYPES }, status: { $not: RELEASED }, ...(exceptOrderId ? { _id: { $ne: exceptOrderId } } : {}) })
    .select('type specifications.postSetups specifications.postId specifications.slots specifications.lockbox specifications.signs specifications.changePieces specifications.newLockbox')
    .lean();
  const held = new Map<string, number>();
  for (const o of open) for (const [id, n] of stockLinesOf(o as any)) held.set(id, (held.get(id) || 0) + n);
  return held;
}

/** Refuses an order that asks for more of an item than is left once the open orders are counted. */
export async function assertStockAvailable(order: Orderish, exceptOrderId?: string): Promise<void> {
  const lines = stockLinesOf(order);
  if (!lines.size) return;
  const [items, held] = await Promise.all([Inventory.find({ _id: { $in: [...lines.keys()] } }).select('product available').lean(), reservedByItem(exceptOrderId)]);
  for (const it of items) {
    const id = String(it._id);
    const onHand = Number(it.available) || 0;
    const reserved = held.get(id) || 0;
    const free = Math.max(0, onHand - reserved);
    const want = lines.get(id) || 0;
    if (want <= free) continue;
    const detail = `${onHand} on hand, ${reserved} already on open orders`;
    throw new AppError(free > 0 ? `Not enough "${it.product}" in stock: you asked for ${want} but only ${free} ${free === 1 ? 'is' : 'are'} left (${detail}).` : `"${it.product}" has none left to order (${detail}).`, 409);
  }
}

/**
 * Every move an order makes with an item goes into that item's history (newest first), with the order number and the property
 * address, so the warehouse can see where any item is: Reserved when the order is placed, Released when it is cancelled or
 * deleted, In Field once installed. Never blocks the order: a failed history write is only logged.
 */
export async function logOrderMove(order: any, status: 'Reserved' | 'Released' | 'In Field', what: string): Promise<void> {
  try {
    const lines = stockLinesOf(order);
    if (!lines.size) return;
    const now = new Date();
    await Inventory.bulkWrite(
      [...lines].map(([id, qty]) => ({
        updateOne: {
          filter: { _id: id },
          update: {
            $push: {
              history: {
                $each: [{ id: `hist-${now.getTime()}-${order.orderNumber}`, date: now.toISOString().split('T')[0], status, address: String(order.address || ''), installer: String(order.installerName || ''), agent: String(order.agent || ''), notes: `Order #${order.orderNumber} (${order.type}): ${what}${qty > 1 ? ` (x${qty})` : ''}` }],
                $position: 0,
              },
            },
          },
        },
      }))
    );
  } catch (e) {
    console.error('Could not write the item history for order', order?.orderNumber, e);
  }
}
