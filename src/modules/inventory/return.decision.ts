import { ReturnRecord } from './return.model';
import { Inventory } from './inventory.model';
import { Order } from '../order/order.model';
import { AppError } from '../../utils/apiError';

const OID = /^[0-9a-fA-F]{24}$/;
const RESOLVED = ['Processed', 'Restored & Added to Inventory', 'Permanently Decommissioned'];
const STATUSES = ['Pending Review', ...RESOLVED];
const CONDITIONS = ['reusable', 'repair', 'damaged', 'scrap', 'new_item'];
const RESTORED = 'Restored & Added to Inventory';

const queueTypeOf = (c: string) => (c === 'new_item' ? 'new_item' : c === 'repair' ? 'repair' : c === 'scrap' || c === 'damaged' ? 'damaged' : 'reusable');
const conditionOf = (queueType: string) => (queueType === 'reusable' ? 'reusable' : queueType === 'damaged' ? 'damaged' : queueType);
const invNote = (notes: string, status = 'In Stock', address = '') => ({
  id: `hist-${Date.now()}`,
  date: new Date().toISOString().split('T')[0],
  status,
  address,
  notes,
});

/** Item details for the queue: Item Name, Category/Type, Owner, Barcode, Serial Number and the item's real warehouse, read from the inventory item (by link, else by exact product name). */
export async function inventoryDetailsFor(records: any[]) {
  const ids = records.map((r) => r.inventoryId).filter((i) => OID.test(String(i || '')));
  const names = records.filter((r) => !OID.test(String(r.inventoryId || ''))).map((r) => String(r.itemName || '').trim()).filter(Boolean);
  const docs: any[] = await Inventory.find({ $or: [{ _id: { $in: ids } }, { product: { $in: names } }] })
    .select('product itemType owner barcode customBarcode itemId serialNo location imageUrl homeBinCode')
    .lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const byName = new Map<string, any>();
  docs.forEach((d) => { const k = String(d.product).trim().toLowerCase(); if (!byName.has(k)) byName.set(k, d); });
  return (r: any) => {
    // A New Item waiting in the queue is not in inventory yet: never show the barcode / type of a look-alike item (by link or name).
    const waiting = r.queueType === 'new_item' && r.status === 'Pending Review';
    const d = waiting ? undefined : (OID.test(String(r.inventoryId || '')) && byId.get(String(r.inventoryId))) || byName.get(String(r.itemName || '').trim().toLowerCase());
    return {
      category: d?.itemType || r.itemType || '',
      owner: d?.owner || r.owner || r.agent || '',
      barcode: d?.customBarcode || d?.barcode || d?.itemId || r.barcode || '',
      serialNo: d?.serialNo || r.serialNo || '',
      warehouse: d?.location || r.warehouse || '',
      imageUrl: d?.imageUrl || '',
      homeBin: d?.homeBinCode || '',
      inventoryId: waiting ? '' : r.inventoryId || '', // only a stored link: the name match above is for display, never for stock
    };
  };
}

/**
 * The Sign Company / warehouse decision on a queue item. A decision is applied once: it records the exact stock it changed
 * (`applied`) and a history entry, so an Admin can reverse it later (see reverseDecision).
 */
export async function processQueueItem(id: string, payload: any, user?: any) {
  const record = OID.test(id) ? await ReturnRecord.findById(id) : null;
  if (!record) throw new AppError('Return record not found.', 404);

  let status: string | undefined = payload.status;
  let condition: string | undefined = payload.condition;
  // Older portal builds send "In Repair Queue": the item stays in the queue, now as a repair.
  if (status === 'In Repair Queue') { status = 'Pending Review'; condition = 'repair'; }
  if (status && !STATUSES.includes(status)) throw new AppError(`Status must be one of: ${STATUSES.join(', ')}.`, 400);
  if (condition && !CONDITIONS.includes(condition)) throw new AppError(`Condition must be one of: ${CONDITIONS.join(', ')}.`, 400);

  if (RESOLVED.includes(record.status)) {
    if (status === record.status) return record; // approving twice never adds stock twice
    throw new AppError('This item was already decided. An Admin can reverse that decision first.', 409);
  }

  const qty = record.quantity || 1;
  const before = { status: record.status, condition: record.condition as string, queueType: record.queueType as string };
  const notes = String(payload.notes ?? '').trim();
  const linkId = OID.test(String(payload.inventoryId || '')) ? String(payload.inventoryId) : OID.test(String(record.inventoryId || '')) ? String(record.inventoryId) : '';
  let applied: any = null;

  if (status === RESTORED || (status === 'Processed' && record.queueType === 'new_item')) {
    const inv = linkId ? await Inventory.findById(linkId) : null;
    if (!inv && record.queueType === 'new_item') throw new AppError('Add this new item to inventory first ("Add New Inventory Item").', 400);
    // A removal that was finished already put its reusable items back in stock (inventory.cycle.ts): a return logged for the same order must not add them twice.
    const auto = inv && status === RESTORED && record.orderId ? await Order.findOneAndUpdate({ orderNumber: record.orderId, [`specifications.stockCycle.returned.${inv._id}`]: { $gte: qty } }, { $inc: { [`specifications.stockCycle.returned.${inv._id}`]: -qty } }) : null;
    if (inv && status === RESTORED && auto) {
      applied = { inventoryId: String(inv._id), available: 0 };
      inv.history = [invNote(`Return of ${qty} from order ${record.orderId} confirmed; it was already back in stock when the removal was finished.`, 'In Stock', inv.location || 'Warehouse'), ...(inv.history || [])] as any;
      await inv.save();
    } else if (inv && status === RESTORED) {
      inv.available += qty;
      inv.total = inv.available + inv.installed;
      inv.history = [invNote(`Queue restored (+${qty})${record.orderId ? ` from order #${record.orderId}` : ''}${record.recoveredFrom ? `, picked up at ${record.recoveredFrom}` : ''}`, 'In Stock', inv.location || 'Warehouse'), ...(inv.history || [])] as any;
      await inv.save();
      applied = { inventoryId: String(inv._id), available: qty };
    } else if (inv) {
      // "Add New Inventory Item" already created the stock; this only links the queue entry to it.
      applied = { inventoryId: String(inv._id), available: Math.min(Math.max(0, Number(payload.addedQuantity) || 0), inv.available || 0) };
    }
    if (inv) record.inventoryId = String(inv._id);
  }

  if (status) record.status = status as any;
  if (condition) {
    record.condition = condition as any;
    if (!status || status === 'Pending Review') record.queueType = queueTypeOf(condition) as any; // moves between the New / Repair / Damaged tabs
  }
  if (notes) record.decisionNotes = notes;
  if (payload.repairCost !== undefined) record.repairCost = Math.max(0, Number(payload.repairCost) || 0);
  if (payload.shelfLocation) record.shelfLocation = String(payload.shelfLocation).trim();
  record.applied = RESOLVED.includes(record.status) ? applied : null;
  record.history.push({
    at: new Date(), by: user?.name || '', role: user?.role || '', action: 'decision',
    fromStatus: before.status, toStatus: record.status, fromCondition: before.condition, toCondition: record.condition, fromQueueType: before.queueType, notes, applied,
  } as any);
  await record.save();
  return record;
}

/** Admin only: puts a decided queue item back to where it was before the decision and undoes exactly the stock that decision changed. */
export async function reverseDecision(id: string, reason: string, user?: any) {
  const record = OID.test(id) ? await ReturnRecord.findById(id) : null;
  if (!record) throw new AppError('Return record not found.', 404);
  if (!RESOLVED.includes(record.status)) throw new AppError('This item has no decision to reverse.', 409);
  const note = String(reason || '').trim();
  if (!note) throw new AppError('Please give a short reason for reversing the decision.', 400);

  const last = [...record.history].reverse().find((h) => h.action === 'decision');
  const qty = record.quantity || 1;
  // Records decided before history existed: assume the standard restore (+qty on the linked item) and never go below zero.
  const inferred = !record.applied && !last && record.status === RESTORED && OID.test(String(record.inventoryId || ''));
  const applied: any = record.applied || (inferred ? { inventoryId: record.inventoryId, available: qty } : null);

  if (applied?.inventoryId && OID.test(String(applied.inventoryId))) {
    const inv = await Inventory.findById(applied.inventoryId);
    if (inv) {
      const take = Number(applied.available) || 0;
      if (inv.available < take && !inferred) throw new AppError(`Only ${inv.available} left in stock; ${take} would be taken back. Adjust the item's stock first.`, 409);
      const removed = Math.min(take, inv.available);
      inv.available -= removed;
      inv.installed += Number(applied.installed) || 0;
      inv.total = inv.available + inv.installed;
      inv.history = [invNote(`Queue decision reversed by ${user?.name || 'Admin'} (-${removed})`, 'In Stock', inv.location || 'Warehouse'), ...(inv.history || [])] as any;
      await inv.save();
    }
  }

  const from = { status: record.status, condition: record.condition as string, queueType: record.queueType as string };
  record.status = (last?.fromStatus || 'Pending Review') as any;
  record.condition = (last?.fromCondition || conditionOf(record.queueType)) as any;
  record.queueType = (last?.fromQueueType || record.queueType) as any;
  record.applied = null;
  record.history.push({
    at: new Date(), by: user?.name || '', role: user?.role || '', action: 'reversed',
    fromStatus: from.status, toStatus: record.status, fromCondition: from.condition, toCondition: record.condition, fromQueueType: from.queueType, notes: note, applied,
  } as any);
  await record.save();
  return record;
}
