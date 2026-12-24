import { Order } from '../order/order.model';
import { Inventory } from './inventory.model';
import { ReturnRecord } from './return.model';
import { stockLinesOf } from './inventory.reserve';

/**
 * The automatic stock cycle. An item is counted in exactly one place at a time:
 *   warehouse (`available`)  ->  installed at a property (`installed`)  ->  back to the warehouse.
 *
 * - Installed (install, directionals, open house): the order's items leave `available` and join `installed`.
 * - Sign Change completed: each new piece goes out, the piece it replaces comes back (reusable).
 * - Removal Removed/Completed (or directionals Removed): everything still at the property comes back to `available`,
 *   except what the removal checklist marks missing (written off) or repair/damaged/scrap (sent to the Returns queue as
 *   Pending Review; the warehouse restores it there).
 *
 * What is at a property is kept on the install order: `specifications.fieldStock` (item id -> units) and
 * `specifications.fieldSlots` ("p1:main" / "lockbox" -> item id, so a change knows which piece it replaces). Every step is
 * claimed atomically on the order first, so it runs once. Installs made before this existed have no ledger: their original
 * items are never added back (the warehouse already counted them out by hand); only pieces a later change put there are.
 * It never blocks the order itself: a failure is logged.
 */
const OID = /^[0-9a-f]{24}$/i;
const INSTALLS = ['Installation', 'For Sale Directionals', 'Open House Services'];
type Ledger = Record<string, number>;
type Move = { out?: Ledger; back?: Ledger; lost?: Ledger; /** Exact unit codes per item id: these units are flipped first, the rest of the count falls back to the next ones. */ outUnits?: Record<string, string[]>; backUnits?: Record<string, string[]> };

const add = (l: Ledger, id: string, n = 1) => { l[id] = (l[id] || 0) + n; };
const idOf = (v: any) => String(v?.id ?? v?._id ?? v ?? '').trim();

/** Where each piece of an install sits: "p1:post", "p1:main", "p1:top1", ... and "lockbox" -> inventory item id. */
export function slotsOf(spec: any = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const setups: any[] = Array.isArray(spec.postSetups) && spec.postSetups.length ? spec.postSetups : spec.postId ? [{ postId: spec.postId, slots: spec.slots }] : [];
  setups.forEach((setup, i) => {
    if (OID.test(idOf(setup?.postId))) out[`p${i + 1}:post`] = idOf(setup.postId);
    for (const [slot, v] of Object.entries(setup?.slots || {}) as [string, any][]) if (!v?.custom && OID.test(idOf(v))) out[`p${i + 1}:${slot}`] = idOf(v);
  });
  if (OID.test(idOf(spec.lockbox))) out.lockbox = idOf(spec.lockbox);
  return out;
}

async function moveStock(order: any, move: Move, what: string) {
  const ids = new Set([...Object.keys(move.out || {}), ...Object.keys(move.back || {}), ...Object.keys(move.lost || {})]);
  const now = new Date();
  for (const id of ids) {
    const inv: any = await Inventory.findById(id);
    if (!inv) continue;
    const out = move.out?.[id] || 0, back = move.back?.[id] || 0, lost = move.lost?.[id] || 0;
    inv.available = Math.max(0, (inv.available || 0) - out) + back;
    inv.installed = Math.max(0, (inv.installed || 0) + out - back - lost);
    inv.total = inv.available + inv.installed;
    // Unit barcodes follow the counts, so the Barcodes tab and the pull list see which units are out.
    if (Array.isArray(inv.units) && inv.units.length) {
      let o = out, b = back;
      const named = (u: any, codes?: string[]) => !!codes?.length && [u.customBarcode, u.barcode, u.unitId].some((c) => c && codes.some((x) => x.toLowerCase() === String(c).toLowerCase()));
      for (const u of inv.units) {
        if (o > 0 && named(u, move.outUnits?.[id]) && (!u.status || u.status === 'Available')) { u.status = 'Installed'; o--; }
        else if (b > 0 && named(u, move.backUnits?.[id]) && u.status === 'Installed') { u.status = 'Available'; b--; }
      }
      for (const u of inv.units) {
        if (o > 0 && (!u.status || u.status === 'Available')) { u.status = 'Installed'; o--; }
        else if (b > 0 && u.status === 'Installed') { u.status = 'Available'; b--; }
      }
      inv.markModified('units');
    }
    const parts = [out && `${out} out to the field`, back && `${back} back in stock`, lost && `${lost} off the count`].filter(Boolean).join(', ');
    inv.history = [
      { id: `hist-${now.getTime()}-${order.orderNumber}-${id.slice(-4)}`, date: now.toISOString().split('T')[0], status: out ? 'In Field' : 'In Stock', address: String(order.address || ''), installer: String(order.installerName || ''), agent: String(order.agent || ''), notes: `Order ${order.orderNumber} (${order.type}): ${what}. ${parts} (${inv.available} on hand, ${inv.installed} installed)` },
      ...(inv.history || []),
    ];
    await inv.save();
  }
}

const findInstall = (ref: unknown) => {
  const r = String(ref || '');
  return r ? Order.findOne({ type: { $in: INSTALLS }, $or: [{ _id: OID.test(r) ? r : null }, { orderNumber: r }] }) : null;
};

/** Unit code of each pulled checklist line, grouped by the inventory item id inside the line id. */
function unitsPulled(pullList: any[] = []): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of pullList) {
    const id = (String(r?.id).match(/[0-9a-f]{24}/i) || [])[0];
    if (id && r?.unitCode && (r.pulled || r.checked)) (out[id] = out[id] || []).push(String(r.unitCode));
  }
  return out;
}

async function takeOut(order: any) {
  const lines = stockLinesOf(order);
  const fieldStock: Ledger = Object.fromEntries(lines);
  // The exact units the installer pulled (scanned) are the ones that go out, and the ones a removal later lists.
  const fieldUnits = unitsPulled(order.pullList);
  const claim = await Order.updateOne({ _id: order._id, 'specifications.fieldStock': { $exists: false } }, { $set: { 'specifications.fieldStock': fieldStock, 'specifications.fieldUnits': fieldUnits, 'specifications.fieldSlots': slotsOf(order.specifications) } });
  if (claim.modifiedCount) await moveStock(order, { out: fieldStock, outUnits: fieldUnits }, `installed at ${order.address}`);
}

async function swapPieces(change: any) {
  const s = change.specifications || {};
  const install: any = await findInstall(s.existingOrderId || s.existingOrderNumber);
  const claim = await Order.updateOne({ _id: change._id, 'specifications.stockCycle': { $exists: false } }, { $set: { 'specifications.stockCycle': { at: new Date() } } });
  if (!claim.modifiedCount) return;
  const stock: Ledger = { ...(install?.specifications?.fieldStock || {}) };
  const slots: Record<string, string> = { ...(install?.specifications?.fieldSlots || {}) };
  const out: Ledger = {}, back: Ledger = {};
  const swap = (key: string, to: any) => {
    const next = idOf(to);
    if (!OID.test(next)) return;
    add(out, next); add(stock, next);
    const old = slots[key];
    if (old && (stock[old] || 0) > 0) { add(back, old); stock[old] -= 1; }
    slots[key] = next;
  };
  for (const p of Array.isArray(s.changePieces) ? s.changePieces : []) swap(`p${Number(p?.post) || 1}:${String(p?.slot)}`, p?.to);
  swap('lockbox', s.newLockbox);
  if (install) await Order.updateOne({ _id: install._id }, { $set: { 'specifications.fieldStock': stock, 'specifications.fieldSlots': slots } });
  await moveStock(change, { out, back }, 'sign change completed');
}

/** The removal's checklist says what came back in what state; rows carry the inventory id inside their row id. */
function conditionsOf(pullList: any[], ledger: Ledger) {
  const bad: Record<string, Record<'missing' | 'repair' | 'damaged', number>> = {};
  for (const r of pullList || []) {
    const id = (String(r?.id).match(/[0-9a-f]{24}/i) || [])[0];
    if (!id || !ledger[id]) continue;
    const c = r.missing || r.condition === 'missing' ? 'missing' : r.condition === 'repair' ? 'repair' : r.condition === 'damaged' || r.condition === 'scrap' ? 'damaged' : '';
    if (!c) continue;
    bad[id] = bad[id] || { missing: 0, repair: 0, damaged: 0 };
    bad[id][c] += r.kind === 'unit' ? 1 : Math.max(1, Number(r.quantity) || 1);
  }
  return bad;
}

async function bringBack(install: any, trigger: any) {
  const claimed: any = await Order.findOneAndUpdate(
    { _id: install._id, 'specifications.fieldStock': { $exists: true, $ne: {} } },
    { $set: { 'specifications.fieldStock': {}, 'specifications.fieldSlots': {} } },
    { new: false }
  ).lean();
  const ledger: Ledger = claimed?.specifications?.fieldStock || {};
  if (!Object.keys(ledger).length) return;
  // Units that come back on the shelf: the ones recorded at install, minus those the removal checklist marks missing / repair / damaged.
  const gone = new Set((trigger.pullList || []).filter((r: any) => r?.unitCode && (r.missing || ['missing', 'repair', 'damaged', 'scrap'].includes(r.condition))).map((r: any) => String(r.unitCode).toLowerCase()));
  const backUnits: Record<string, string[]> = {};
  for (const [id, codes] of Object.entries((claimed?.specifications?.fieldUnits || {}) as Record<string, string[]>)) backUnits[id] = codes.filter((c) => !gone.has(String(c).toLowerCase()));
  const bad = conditionsOf(trigger.pullList, ledger);
  const back: Ledger = {}, lost: Ledger = {}, returned: Ledger = {}, queued: Record<string, { repair: number; damaged: number }> = {};
  for (const [id, have] of Object.entries(ledger)) {
    const b = bad[id] || { missing: 0, repair: 0, damaged: 0 };
    const missing = Math.min(have, b.missing), repair = Math.min(have - missing, b.repair), damaged = Math.min(have - missing - repair, b.damaged);
    const reusable = have - missing - repair - damaged;
    if (reusable) { back[id] = reusable; returned[id] = reusable; }
    if (missing + repair + damaged) lost[id] = missing + repair + damaged;
    if (repair || damaged) queued[id] = { repair, damaged };
  }
  await moveStock(trigger, { back, lost, backUnits }, 'taken down, recycled into stock');
  for (const [id, q] of Object.entries(queued)) {
    const inv: any = await Inventory.findById(id).select('product owner office').lean();
    for (const [condition, qty] of Object.entries(q) as [string, number][]) {
      if (!qty || !inv) continue;
      await ReturnRecord.create({ inventoryId: id, itemName: inv.product, orderId: trigger.orderNumber, quantity: qty, condition, queueType: condition, status: 'Pending Review', agent: install.agent || inv.owner, office: inv.office || 'Main Office', recoveredFrom: install.address || '', recoveredBy: trigger.installerName || 'Installer', inspectionNotes: `Marked ${condition} on the removal checklist of order ${trigger.orderNumber}.` });
    }
  }
  await Order.updateOne({ _id: trigger._id }, { $set: { 'specifications.stockCycle': { at: new Date(), returned, lost } } });
}

/** Call after an order's status changed. Safe to call for any order and any status. */
export async function runStockCycle(order: any): Promise<void> {
  try {
    const o = typeof order?.toObject === 'function' ? order.toObject() : order;
    const status = String(o.status || '');
    if (INSTALLS.includes(o.type)) {
      if (/^(installed|completed)$/i.test(status)) await takeOut(o);
      else if (/^removed$/i.test(status)) await bringBack(o, o);
    } else if (o.type === 'Sign Change' && /^(installed|completed)$/i.test(status)) await swapPieces(o);
    else if (o.type === 'Removal' && /^(removed|completed)$/i.test(status)) {
      const install = await findInstall(o.specifications?.existingOrderId || o.specifications?.existingOrderNumber);
      if (install) await bringBack(install.toObject(), o);
    }
  } catch (e) {
    console.error('Stock cycle failed for order', order?.orderNumber, e);
  }
}
