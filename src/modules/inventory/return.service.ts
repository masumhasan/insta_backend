import { ReturnRecord } from './return.model';
import { Inventory } from './inventory.model';
import { AppError } from '../../utils/apiError';
import { assertNoBase64 } from '../../utils/imageGuard';
import { NotificationService } from '../notification/notification.service';
import { Order } from '../order/order.model';
import { buildScopeClause, isOrderVisibleToUser } from '../order/order.service';
import { isFieldUser } from '../order/order.workflow';
import { slicePage } from '../../utils/paginate';
import { inventoryDetailsFor, processQueueItem, reverseDecision } from './return.decision';
import { brandName, isFirstCompany } from '../tenant/brand';
import { SIGN_COMPANY_MARKER } from './inventory.ownerName';

/** Where a returned item must go: its Home BIN when usable (a New Item has none yet), else the warehouse's repair or damaged area. */
const expectedBinCode = (r: any, d: any) => (r.condition === 'repair' ? 'REPAIR' : ['damaged', 'scrap'].includes(r.condition) ? 'DAMAGED' : r.queueType === 'new_item' && r.status === 'Pending Review' ? '' : d.homeBin || '');

/** Photos from the pull lists of the orders the returns came from (the removal's own list, else the install it removes): `orderNumber|item name` -> image. */
async function pullListImages(records: any[]) {
  const nums = [...new Set(records.map((r) => String(r.orderId || '')).filter(Boolean))];
  const out = new Map<string, string>();
  if (!nums.length) return out;
  const orders: any[] = await Order.find({ orderNumber: { $in: nums } }).select('orderNumber pullList specifications.existingOrderNumber').lean();
  const installNums = orders.map((o) => o.specifications?.existingOrderNumber).filter(Boolean);
  const installs: any[] = installNums.length ? await Order.find({ orderNumber: { $in: installNums } }).select('orderNumber pullList').lean() : [];
  const installBy = new Map(installs.map((i) => [i.orderNumber, i.pullList || []]));
  for (const o of orders) {
    for (const i of [...(o.pullList || []), ...(installBy.get(o.specifications?.existingOrderNumber) || [])]) {
      const key = `${o.orderNumber}|${String(i.product || '').trim().toLowerCase()}`;
      if (i.imageUrl && !out.has(key)) out.set(key, i.imageUrl);
    }
  }
  return out;
}

const CONDITIONS = ['reusable', 'repair', 'damaged', 'scrap', 'new_item'];

const RESOLVED = ['Processed', 'Restored & Added to Inventory', 'Permanently Decommissioned'];
/** What the search box of each screen matches: the Item & Review Queue, the Return Log and the technician's list. */
const SEARCH_FIELDS: Record<string, string[]> = {
  queue: ['itemName', 'recoveredFrom', 'recoveredBy', '_id', 'office', 'owner', 'barcode', 'serialNo', 'warehouse'],
  log: ['itemName', '_id', 'orderId', 'agent', 'office', 'barcode', 'warehouse'],
  technician: ['itemName', 'orderId'],
};
const queueOf = (r: any) => r.queueType || (r.condition === 'repair' ? 'repair' : r.condition === 'scrap' || r.condition === 'damaged' ? 'damaged' : 'new_item');

/** The tab / search filters of a paged return list (the totals always cover every record the caller can see). */
function matchesReturn(r: any, query: any) {
  const open = !RESOLVED.includes(r.status);
  if (query.resolved === 'false' && !open) return false;
  if (query.queue === 'processed' && open) return false;
  if (query.queue && query.queue !== 'processed' && (!open || queueOf(r) !== query.queue)) return false;
  if (query.condition && query.condition !== 'all' && !String(query.condition).split(',').includes(r.condition)) return false;
  if (query.status && query.status !== 'all' && r.status !== query.status) return false;
  // One warehouse's share of the queue (by the return's office; "Warehouse-1" is the old name of the default one).
  if (query.wh && !(r.office.toLowerCase().includes(String(query.wh).toLowerCase()) || (query.whDefault === 'true' && /^warehouse-?\s*1/i.test(r.office)))) return false;
  const term = String(query.search || '').trim().toLowerCase();
  return !term || (SEARCH_FIELDS[String(query.view)] || SEARCH_FIELDS.log).some((f) => String(r[f] || '').toLowerCase().includes(term));
}

/**
 * Manages field return inspections, review queues, and restock/decommission transitions.
 */
export class InventoryReturnService {
  static async getReturns(
    query: { condition?: string; status?: string; search?: string } = {},
    user?: any,
    paging?: { page: number; limit: number } | null
  ) {
    const filter: any = {};
    // Installers and photographers only see the returns they logged themselves; the warehouse and staff see all.
    if (isFieldUser(user)) filter.recoveredBy = user.name;
    if (!paging && query.condition && query.condition !== 'all') filter.condition = query.condition;
    if (!paging && query.status && query.status !== 'all') filter.status = query.status;
    if (!paging && query.search?.trim()) {
      const term = query.search.trim();
      filter.$or = [
        { itemName: { $regex: term, $options: 'i' } },
        { agent: { $regex: term, $options: 'i' } },
        { office: { $regex: term, $options: 'i' } },
        { orderId: { $regex: term, $options: 'i' } },
      ];
    }

    const records = await ReturnRecord.find(filter).sort({ createdAt: -1 }).lean();
    const detailsOf = await inventoryDetailsFor(records);
    // 'Instapost LLC' is the stored marker for the sign company's own stock; other companies see their own name.
    const house = isFirstCompany() ? SIGN_COMPANY_MARKER : await brandName();
    const mapped = records.map((r: any) => ({
      id: r._id.toString(),
      _id: r._id.toString(),
      ...detailsOf(r), // category, owner, barcode, serialNo, warehouse and the linked inventoryId
      imageUrl: detailsOf(r).imageUrl || r.imageUrl || '',
      itemName: r.itemName,
      name: r.itemName,
      orderId: r.orderId || '',
      quantity: r.quantity || 1,
      condition: r.condition,
      queueType: r.queueType,
      status: r.status,
      agent: !r.agent || r.agent === SIGN_COMPANY_MARKER ? house : r.agent,
      office: r.office || 'Main Office',
      recoveredFrom: r.recoveredFrom || r.orderId || 'Field Pickup',
      recoveredBy: r.recoveredBy || 'Field Technician',
      inspectionNotes: r.inspectionNotes || '',
      decisionNotes: r.decisionNotes || '',
      repairCost: r.repairCost || 0,
      shelfLocation: r.shelfLocation || '',
      checkIn: r.checkIn || null,
      expectedBin: expectedBinCode(r, detailsOf(r)),
      history: (r.history || []).map((h: any) => ({ at: h.at, by: h.by, action: h.action, fromStatus: h.fromStatus, toStatus: h.toStatus, notes: h.notes || '' })),
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString().split('T')[0] : '',
    }));

    const stats = {
      total: mapped.length,
      reusable: mapped.filter((r) => r.condition === 'reusable').length,
      repair: mapped.filter((r) => r.condition === 'repair').length,
      damaged: mapped.filter((r) => r.condition === 'damaged').length,
      scrap: mapped.filter((r) => r.condition === 'scrap').length,
      newItems: mapped.filter((r) => r.condition === 'new_item').length,
      pendingReview: mapped.filter((r) => r.status === 'Pending Review').length,
      unresolved: mapped.filter((r) => !RESOLVED.includes(r.status)).length,
      queue: Object.fromEntries(
        ['new_item', 'repair', 'damaged', 'processed'].map((queue) => [queue, mapped.filter((r) => matchesReturn(r, { queue })).length])
      ),
    };

    const page = paging ? slicePage(mapped.filter((r) => matchesReturn(r, query)), paging) : null;
    const shown = page ? page.rows : mapped;
    // The inventory item's photo, else the photo saved with the return, else the one on the order's pull list (a New Item has no inventory row).
    const pullImages = await pullListImages(shown);
    for (const r of shown) r.imageUrl ||= pullImages.get(`${r.orderId}|${String(r.itemName || '').trim().toLowerCase()}`) || '';

    return { records: shown, stats, meta: page?.meta };
  }

  /**
   * What a technician can log a return for: their Removal orders, each with the items expected back (the signs, posts and
   * lockbox installed at that address: the pull list of the install it removes, else the removal's own pull list).
   */
  static async getExpectedReturns(user?: any) {
    const scope = await buildScopeClause(user);
    const removals: any[] = await Order.find({ type: 'Removal', status: { $ne: 'Cancelled' }, ...(scope || {}) })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const installNumbers = removals.map((o) => o.specifications?.existingOrderNumber).filter(Boolean);
    const installs: any[] = installNumbers.length ? await Order.find({ orderNumber: { $in: installNumbers } }).select('orderNumber pullList').lean() : [];
    const installBy = new Map(installs.map((i) => [i.orderNumber, i.pullList || []]));
    const lists = removals.map((o) => {
      const own: any[] = o.pullList || [];
      return (own.length ? own : installBy.get(o.specifications?.existingOrderNumber) || []) as any[];
    });
    const names = [...new Set(lists.flat().map((i) => String(i.product || '').trim()).filter(Boolean))];
    const inv: any[] = names.length ? await Inventory.find({ product: { $in: names } }).select('product itemId').lean() : [];
    const invBy = new Map(inv.map((d) => [String(d.product).trim().toLowerCase(), String(d._id)]));
    return removals.map((o, n) => ({
      orderId: o.orderNumber,
      type: o.type,
      status: o.status,
      address: o.address,
      items: lists[n]
        .filter((i) => i.product)
        .map((i) => ({ product: i.product, quantity: Number(i.quantity) || 1, imageUrl: i.imageUrl || '', inventoryId: invBy.get(String(i.product).trim().toLowerCase()) || '' })),
    }));
  }

  static async createReturn(payload: any, user?: any) {
    const qty = Math.max(1, Number(payload.quantity) || 1);
    // The portals have used both "new" and "new_item", and "notes" / "inspectionNotes".
    const cond = (String(payload.condition || 'reusable') === 'new' ? 'new_item' : payload.condition || 'reusable') as any;
    if (!CONDITIONS.includes(cond)) throw new AppError(`Condition must be one of: ${CONDITIONS.join(', ')}.`, 400);
    const notes = String(payload.inspectionNotes ?? payload.notes ?? '').trim();
    const fieldStaff = isFieldUser(user);
    assertNoBase64(payload.imageUrl, 'imageUrl');

    // A return can be linked to an order, but only one the person can see.
    let linkedOrder: any = null;
    if (payload.orderId) {
      linkedOrder = await Order.findOne({ orderNumber: String(payload.orderId) }).lean();
      if (!linkedOrder) throw new AppError('That order was not found.', 404);
      if (user && !(await isOrderVisibleToUser(linkedOrder, user))) throw new AppError('You cannot log a return for that order.', 403);
    }
    const queueType = cond === 'new_item' ? 'new_item' : cond === 'repair' ? 'repair' : cond === 'scrap' || cond === 'damaged' ? 'damaged' : 'reusable';
    let itemName = String(payload.itemName || '').trim();
    let inventoryDoc: any = null;

    // A New Item is something not in inventory, so it is never linked to an existing item.
    if (cond !== 'new_item' && payload.inventoryId && String(payload.inventoryId).match(/^[0-9a-fA-F]{24}$/)) {
      inventoryDoc = await Inventory.findById(payload.inventoryId);
      if (inventoryDoc && !itemName) itemName = inventoryDoc.product;
    }
    if (!itemName) throw new AppError('Item name is required.', 400);

    const record = await ReturnRecord.create({
      inventoryId: inventoryDoc?._id?.toString() || '', // never keep a link to an item that does not exist
      itemName,
      orderId: payload.orderId || '',
      quantity: qty,
      condition: cond,
      queueType,
      // Field staff only report what they recovered; the warehouse confirms it and the stock is added at that point.
      status: cond === 'reusable' && !fieldStaff ? 'Restored & Added to Inventory' : 'Pending Review',
      agent: linkedOrder?.agent || payload.agent || inventoryDoc?.owner || 'Instapost LLC',
      office: payload.office || inventoryDoc?.office || 'Main Office',
      recoveredFrom: linkedOrder?.address || payload.recoveredFrom || 'Field pickup',
      recoveredBy: user?.name || payload.recoveredBy || 'Installer',
      inspectionNotes: notes,
      imageUrl: String(payload.imageUrl || '').trim() || inventoryDoc?.imageUrl || '',
    });

    await NotificationService.safeNotify({
      recipientRole: 'Warehouse manager',
      title: `Return Logged: ${itemName}`,
      message: `Qty ${qty} (${cond}) recovered by ${record.recoveredBy}. ${record.inspectionNotes}`.trim(),
      type: 'system',
      referenceId: record._id.toString(),
      createdBy: record.recoveredBy,
    });

    // An item the technician found on site (not on the original order) is added to the order it was picked up on, and the
    // sign company is told so it can charge the Extra Removal Services (extra charge on the order).
    if (cond === 'new_item' && linkedOrder) {
      await Order.updateOne(
        { _id: linkedOrder._id },
        { $push: { 'specifications.foundItems': { id: String(record._id), name: itemName, quantity: qty, foundBy: record.recoveredBy, foundAt: new Date().toISOString() } } }
      );
      await NotificationService.safeNotify({
        recipientRole: 'Sign company',
        title: `Extra item picked up (${linkedOrder.orderNumber})`,
        message: `${record.recoveredBy} picked up ${itemName} (x${qty}), which was not on the order. Add an Extra Removal Services charge if it should be billed.`,
        type: 'order',
        referenceId: linkedOrder.orderNumber,
        createdBy: record.recoveredBy,
      });
    }

    if (inventoryDoc && cond === 'reusable' && !fieldStaff) {
      inventoryDoc.available = (inventoryDoc.available || 0) + qty;
      inventoryDoc.installed = Math.max(0, (inventoryDoc.installed || 0) - qty);
      inventoryDoc.total = inventoryDoc.available + inventoryDoc.installed;
      inventoryDoc.history = [
        {
          id: `hist-${Date.now()}`,
          date: new Date().toISOString().split('T')[0],
          status: 'In Stock',
          address: inventoryDoc.location || 'Warehouse-1',
          installer: record.recoveredBy,
          agent: inventoryDoc.owner,
          notes: `Returned (${cond}, qty: ${qty})${record.orderId ? ` from order #${record.orderId}` : ''}${record.recoveredFrom ? ` at ${record.recoveredFrom}` : ''} ${notes}`.trim(),
        },
        ...(inventoryDoc.history || []),
      ];
      await inventoryDoc.save();
    }
    // A new item is never added to inventory here: it waits in the New Item queue until the warehouse adds it ("Add New Inventory Item").

    return { ...record.toObject(), id: String(record._id) };
  }

  /**
   * Remove an item that still waits in the review queue (nothing has touched stock yet, so there is nothing to undo).
   * Technicians: only their own New Item. Warehouse: New Items. Admin / Sign company: any queue type (New, Repair, Damaged).
   */
  static async deleteNewItemReturn(id: string, user?: any) {
    const record: any = await ReturnRecord.findById(id);
    if (!record) throw new AppError('Return not found.', 404);
    if (record.status !== 'Pending Review' || record.applied) throw new AppError('Only an item that is still waiting in the queue can be removed.', 400);
    if (record.condition !== 'new_item' && !['Admin', 'Sign company'].includes(user?.role)) throw new AppError('Only the Sign Company or Admin can remove this item from the queue.', 403);
    if (isFieldUser(user) && record.recoveredBy !== user.name) throw new AppError('You can only remove items you logged.', 403);
    await ReturnRecord.deleteOne({ _id: record._id });
    await Order.updateOne({ orderNumber: record.orderId }, { $pull: { 'specifications.foundItems': { id: String(record._id) } } });
    return { id };
  }

  static processQueueItem(id: string, payload: any, user?: any) {
    return processQueueItem(id, payload || {}, user);
  }

  static reverseDecision(id: string, reason: string, user?: any) {
    return reverseDecision(id, reason, user);
  }
}
