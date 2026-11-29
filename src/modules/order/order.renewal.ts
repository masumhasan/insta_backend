import { Inventory } from '../inventory/inventory.model';
import { renewalStatusFor } from '../inventory/inventory.renewal';
import { computeDaysInField } from './order.dates';

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/**
 * Renewal standing of each post on an order, from the renewal terms saved on its Sign post item and the order's
 * days in field. Read-only: nothing is charged here. Empty for orders whose posts have no renewal terms.
 */
export async function renewalsForOrder(order: any) {
  const specs = order?.specifications || {};
  const setups = Array.isArray(specs.postSetups) && specs.postSetups.length ? specs.postSetups : [{ postId: specs.postId }];
  const ids = Array.from(new Set(setups.map((s: any) => String(s?.postId || '')).filter((id: string) => OBJECT_ID.test(id))));
  if (!ids.length) return [];
  const posts = await Inventory.find({ _id: { $in: ids } }).select('product renewalCharge renewalStartDays renewalPeriodDays').lean();
  const daysInField = computeDaysInField(order);
  const signUp = !!order.installedAt && !order.removedAt;
  return posts.map((p: any) => ({ postId: String(p._id), ...renewalStatusFor(p, daysInField, signUp) })).filter((r) => r.enabled);
}
