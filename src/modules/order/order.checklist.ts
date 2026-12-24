import mongoose from 'mongoose';
import { Inventory } from '../inventory/inventory.model';
import { ServiceItem } from '../catalog/service.model';
import { Package } from '../catalog/package.model';
import { postTypeLayouts } from '../inventory/inventory.postTypes';
import { layoutOfPost } from '../inventory/inventory.plyRules';
import { Order } from './order.model';
import { ORIGINAL_GROUP, NEW_GROUP, tidyChangeRow } from './order.workflow';

/**
 * The Checklist tab (order.pullList) of an order, built from what the customer ordered so the technician can tick every duty:
 * - Open House / For Sale Directionals: one tick per sign, then the add-on services.
 * - Removal: what was installed, one line per barcoded unit, with a condition (reusable / repair / damaged / missing) and the post hardware.
 * - Media Services: every package / service with its features, then the add-ons.
 * - Sign Change: one line per requested change.   - Other Services: one line per chosen service.
 * Installations keep the rows saved by the order form. Rows carry `kind`; a list that already has any `kind` is saved and returned as is.
 */
type Row = Record<string, any>;
type Orderish = { type?: string; specifications?: any; pullList?: any[] };

const POST_PARTS: [string, string, number][] = [
  ['Top Cap', 'topCap', 1],
  ['End Caps', 'endCaps', 2],
  ['Carabiners', 'carabiners', 2],
  ['Rider Clips', 'riderClips', 2],
  ['Company Badge', 'companyBadge', 1],
  ['Metal Stake', 'metalStake', 1],
];
const SLOT_NAMES: Record<string, string> = { top1: 'Top Rider 1', top2: 'Top Rider 2', main: 'Main Panel', bottom: 'Bottom Rider 1', bottom2: 'Bottom Rider 2' };
const baseName = (s: unknown) => String(s || '').replace(/^Post \d+ · /, '').trim();
const money = (v: unknown) => (Number.isFinite(parseFloat(String(v))) ? Math.max(0, parseFloat(String(v))) : 0);

// Only a Hanging Post has the 6-part hardware check (Slider and other posts do not). Install rows of a post are `post<n>-<inventory id>`.
const POST_ROW = /^post\d+-([0-9a-f]{24})$/i;
const postName = (s: unknown) => /\bpost\b|signpost/i.test(String(s || '')) && !/rider|panel|lockbox/i.test(String(s || ''));
const hardwareOfPost = (costs: Row = {}): Row[] => POST_PARTS.map(([name, key, n]) => ({ name, qty: n, checked: false, missing: false, cost: money(costs[key]) * n, reason: '', condition: 'reusable' }));

/** Ids of the rows that are Hanging Posts: decided by the post's Sign Visualizer layout in inventory, else by "Hanging" in its name (any size wording: 6 ft, 6 foot, 6). */
async function hangingRowIds(rows: Row[]): Promise<Set<string>> {
  const oids = rows.map((r) => POST_ROW.exec(String(r.id))?.[1]).filter(Boolean) as string[];
  const [inv, layouts] = oids.length ? await Promise.all([Inventory.find({ _id: { $in: oids } }).select('product visualizerLayout').lean(), postTypeLayouts()]) : [[], new Map<string, string>()];
  const layoutById = new Map((inv as any[]).map((p) => [String(p._id), layoutOfPost(p, layouts)]));
  const out = new Set<string>();
  for (const r of rows) {
    const layout = layoutById.get(POST_ROW.exec(String(r.id))?.[1] || '');
    if (layout ? layout === 'Hanging Post' : postName(r.product) && /hanging/i.test(String(r.product))) out.add(String(r.id));
  }
  return out;
}

/** A new sign install keeps its form rows; Hanging Post rows get the hardware check, other posts have none. */
async function installRows(stored: Row[]): Promise<Row[] | null> {
  if (!stored.some((r) => POST_ROW.test(String(r.id)))) return null;
  const hanging = await hangingRowIds(stored);
  return stored.map((r) => {
    if (!POST_ROW.test(String(r.id))) return r;
    if (!hanging.has(String(r.id))) return { ...r, kind: 'item', hardware: [] };
    return { ...r, kind: 'post', hardware: Array.isArray(r.hardware) && r.hardware.length ? r.hardware : hardwareOfPost() };
  });
}
const base = (id: string, product: string, extra: Row = {}): Row => ({ id, product, quantity: 1, owner: '', location: '', instruction: '', checked: false, kind: 'item', ...extra });
const addonRows = (list: unknown): Row[] =>
  (Array.isArray(list) ? list : [])
    .map((a: any, i) => ({ id: String(a?.id ?? a?._id ?? i), name: String(a?.label || a?.title || a?.name || '').trim() }))
    .filter((a) => a.name)
    .map((a) => base(`addon-${a.id}`, a.name, { kind: 'addon', group: 'Add-On Services', groupNote: 'Selected by Agent' }));

/** One tick per sign; each line shows the barcode of its inventory unit (the available units in order, blank when the item has none). */
async function signRows(rows: Row[], specs: any): Promise<Row[]> {
  const oid = (b: Row) => /^sign-([0-9a-f]{24})$/i.exec(String(b.id))?.[1];
  const oids = rows.map(oid).filter(Boolean) as string[];
  const names = rows.map((b) => String(b.product || '').trim()).filter(Boolean);
  const inv: any[] = rows.length ? await Inventory.find({ $or: [{ _id: { $in: oids } }, { product: { $in: names } }] }).select('product units.unitId units.barcode units.customBarcode units.status').lean() : [];
  const out: Row[] = [];
  for (const b of rows) {
    const d = inv.find((x) => String(x._id) === oid(b)) || inv.find((x) => String(x.product || '').trim().toLowerCase() === String(b.product || '').trim().toLowerCase());
    const units = (d?.units || []).filter((u: any) => !u.status || u.status === 'Available');
    const n = Math.max(1, Math.min(50, Number(b.quantity) || 1));
    for (let i = 1; i <= n; i++) {
      const u = units[i - 1];
      out.push(base(`${b.id}-${i}`, n > 1 ? `${b.product} #${i}` : String(b.product || 'Sign'), { itemId: b.itemId || '', unitCode: u ? u.customBarcode || u.barcode || u.unitId || '' : '', owner: b.owner || '', instruction: b.instruction || '', imageUrl: b.imageUrl || '', kind: 'sign', group: String(b.product || 'Signs'), groupImage: b.imageUrl || '', checked: !!b.checked }));
    }
  }
  return [...out, ...addonRows(specs?.addons)];
}

function otherRows(specs: any): Row[] {
  const services = (Array.isArray(specs?.services) ? specs.services : []).filter((s: any) => s?.name);
  return [
    ...services.map((s: any) => base(`other-${s.id}`, String(s.name), { kind: 'service', group: 'Requested Services', groupNote: String(specs?.notes || '').trim() })),
    ...addonRows(specs?.addons),
  ];
}

function changeRows(order: Orderish, rows: Row[]): Row[] {
  const s = order.specifications || {};
  // Two cards, never mixed: what is on the sign now ("Original install", with the condition of what comes off) and what the installer brings.
  const original = (r: Row): Row => ({ ...r, kind: 'change', condition: 'reusable', group: ORIGINAL_GROUP, checked: true });
  const added = (r: Row): Row => ({ ...r, kind: 'change', group: NEW_GROUP });
  const oldRows: Row[] = [];
  const newRows: Row[] = rows.map((r) => added(base(String(r.id), String(r.product || 'Item'), { note: String(r.instruction || ''), itemId: r.itemId || '', owner: r.owner || '', imageUrl: r.imageUrl || '', checked: !!r.checked, checkedAt: r.checkedAt || '', checkedBy: r.checkedBy || '' })));
  // The pieces of the original install the customer marked "to change" in the Sign Visualizer.
  (Array.isArray(s.changePieces) ? s.changePieces : []).slice(0, 20).forEach((p: any, i: number) => {
    const n = Number(p?.post) || 1;
    const to = p?.to?.name ? ` → replace with ${p.to.name}` : '';
    oldRows.push(original(base(`change-piece-${i}`, String(p?.name || p?.slotName || 'Sign piece'), { note: `${p?.slotName || 'Piece'}${n > 1 ? ` on post ${n}` : ''}${to}`, imageUrl: String(p?.image || '') })));
  });
  // The lockbox on the install is named by its inventory item so its serial number shows on the line (withPullBarcodes reads it from `lockbox-<inventory id>`).
  const box = s.currentLockbox?.name ? s.currentLockbox : null;
  if (String(s.lockboxCode || '').trim()) oldRows.push(original(base(box && mongoose.isValidObjectId(box.id) ? `lockbox-${box.id}` : 'change-lockbox', String(box?.name || 'Lockbox Check'), { note: `Lockbox check: verify code ${String(s.lockboxCode).trim()} & placement` })));
  const out = [...oldRows, ...newRows];
  if (String(s.notes || '').trim()) out.push(base('change-notes', 'Requested Change', { kind: 'change', condition: 'reusable', note: String(s.notes).trim() }));
  return out.length ? out : [base('change-notes', 'Requested Change', { kind: 'change', condition: 'reusable', note: 'See the order notes' })];
}

/**
 * Media Services: every chosen package / service is its own card (its picture, then the features it includes). The additional
 * (a la carte) services and add-ons the customer picked are a separate "Add-On Services" card with its own picture.
 */
async function mediaRows(specs: any): Promise<Row[]> {
  const m = specs?.media || {};
  const lines: any[] = Array.isArray(m.lines) ? m.lines : [];
  const ids = [m.packageId, ...(m.serviceIds || [])].filter((x) => mongoose.isValidObjectId(x));
  const [pkgs, svcs] = await Promise.all([
    m.packageId && mongoose.isValidObjectId(m.packageId) ? Package.find({ _id: m.packageId }).select('title features imageUrl').lean() : [],
    ids.length ? ServiceItem.find({ _id: { $in: ids } }).select('name options.features imageUrl').lean() : [],
  ]);
  const out: Row[] = [];
  // Each package / service is its own card (named after it, with its picture) holding its features.
  const main = (id: string, title: string, features: string[], image: string, label: string) => {
    const g = { group: title, groupImage: image, groupNote: label, kind: 'service' };
    if (!features.length) out.push(base(`media-${id}`, title, g));
    features.forEach((f, i) => out.push(base(`media-${id}-${i}`, f, g)));
  };
  (pkgs as any[]).forEach((p) => main(String(p._id), p.title, (p.features || []).map((f: any) => String(typeof f === 'string' ? f : f?.name || '')).filter(Boolean), p.imageUrl || '', 'Media package'));
  (svcs as any[]).forEach((s) => main(String(s._id), s.name, Array.isArray(s.options?.features) ? s.options.features.map(String).filter(Boolean) : [], s.imageUrl || '', 'Media service'));
  const picked = new Set([m.packageId, ...(m.serviceIds || [])].map(String));
  const extras = lines.filter((l) => !picked.has(String(l.id)));
  // Each add-on shows its own catalog picture.
  const extraIds = extras.map((l) => l.id).filter((x) => mongoose.isValidObjectId(x));
  const [extraSvcs, extraPkgs] = extraIds.length ? await Promise.all([ServiceItem.find({ _id: { $in: extraIds } }).select('imageUrl').lean(), Package.find({ _id: { $in: extraIds } }).select('imageUrl').lean()]) : [[], []];
  const imageOf = new Map([...(extraSvcs as any[]), ...(extraPkgs as any[])].map((d) => [String(d._id), String(d.imageUrl || '')]));
  extras.forEach((l) => out.push(base(`media-extra-${l.id}`, String(l.name), { kind: 'addon', group: 'Add-On Services', groupNote: 'Selected by Agent', imageUrl: imageOf.get(String(l.id)) || '' })));
  // A selection that no longer exists in the catalog still gets its saved lines.
  if (!out.length) lines.forEach((l) => out.push(base(`media-extra-${l.id}`, String(l.name), { kind: 'service', group: 'Media Services' })));
  return out;
}

/**
 * The setup as it stands now: the install's rows with every completed Sign Change applied, oldest first. A swapped piece (post, slot)
 * is replaced by the item the customer chose, and a new lockbox replaces the old one. Pieces with no chosen replacement stay as installed.
 */
export function applyChanges(rows: Row[], changes: any[]): Row[] {
  const out = rows.map((r) => ({ ...r }));
  for (const c of changes) {
    const s = c.specifications || {};
    for (const p of Array.isArray(s.changePieces) ? s.changePieces : []) {
      if (!p?.to?.name) continue;
      const prefix = `post${Number(p.post) || 1}-${String(p.slot)}-`;
      const i = out.findIndex((r) => String(r.id).startsWith(prefix));
      if (i < 0) continue;
      const pre = /^Post \d+ · /.exec(String(out[i].product || ''))?.[0] || '';
      out[i] = { ...out[i], id: `${prefix}${String(p.to.id || 'changed')}`, product: `${pre}${String(p.to.name)} (${SLOT_NAMES[String(p.slot)] || 'Piece'})`, itemId: '', owner: String(p.to.owner || out[i].owner || ''), imageUrl: String(p.to.image || '') };
    }
    const box = s.newLockbox;
    if (box?.name) {
      const j = out.findIndex((r) => /^lockbox-/.test(String(r.id)));
      const row = { ...(j >= 0 ? out[j] : base('', '')), id: `lockbox-${String(box.id || 'changed')}`, product: String(box.name), itemId: '', owner: String(box.owner || ''), imageUrl: String(box.image || ''), kind: 'item' };
      if (j >= 0) out[j] = row;
      else out.push(row);
    }
  }
  return out;
}

/** Completed Sign Changes of an install, oldest first. */
const completedChanges = (installId: string) =>
  Order.find({ type: 'Sign Change', status: /^(installed|completed)$/i, 'specifications.existingOrderId': installId })
    .select('specifications completedAt createdAt')
    .sort({ completedAt: 1, createdAt: 1 })
    .lean();

async function removalRows(order: Orderish): Promise<Row[] | null> {
  const id = order.specifications?.existingOrderId;
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const install: any = await Order.findById(id).select('pullList specifications.addons specifications.fieldUnits').lean();
  const original: Row[] = Array.isArray(install?.pullList) ? install.pullList.filter((r: Row) => !['service', 'addon', 'change'].includes(r.kind)) : [];
  if (!original.length) return null;
  // The installer finds what is on the property now: the original install with its completed change orders applied.
  const source = applyChanges(original, await completedChanges(String(id)));
  // One item per product: every unit of a sign (kind "sign") folds back into its product.
  const items: Row[] = [];
  for (const r of source) {
    const prev = r.kind === 'sign' ? items.find((x) => x.sign && x.product === r.group) : null;
    if (prev) prev.quantity += 1;
    else items.push(r.kind === 'sign' ? { ...r, product: r.group, quantity: 1, sign: true } : { ...r });
  }
  const hanging = await hangingRowIds(items);
  const names = [...new Set(items.map((r) => baseName(r.product)))];
  const inv: any[] = await Inventory.find({ $or: [{ itemId: { $in: items.map((r) => r.itemId).filter(Boolean) } }, { product: { $in: names } }] })
    .select('itemId product barcode customBarcode replacementCost hardwareCosts units.unitId units.barcode units.customBarcode units.status')
    .lean();
  const find = (r: Row) => inv.find((d) => d.itemId && d.itemId === r.itemId) || inv.find((d) => String(d.product || '').trim().toLowerCase() === baseName(r.product).toLowerCase());
  const out: Row[] = [];
  // What the installer takes down is what is installed: each line gets the next Installed unit of its item (the codes of the Barcodes tab), never twice.
  const used = new Map<any, number>();
  const recorded = (install?.specifications?.fieldUnits || {}) as Record<string, string[]>; // the exact units the installer pulled for this install
  const nextUnit = (d: any): string => {
    if (!d) return '';
    const mine = recorded[String(d._id)];
    if (mine?.length) {
      const k = used.get(d) || 0;
      used.set(d, k + 1);
      if (mine[k]) return String(mine[k]);
    }
    const installed = (d.units || []).filter((u: any) => u.status === 'Installed');
    const n = used.get(d) || 0;
    used.set(d, n + 1);
    const u = installed[n];
    return u ? String(u.customBarcode || u.barcode || u.unitId || '') : '';
  };
  for (const r of items) {
    const d = find(r);
    const code = d ? d.customBarcode || d.barcode || d.itemId || '' : '';
    const common = { itemId: r.itemId || d?.itemId || '', owner: r.owner || '', imageUrl: r.imageUrl || '', cost: money(d?.replacementCost), condition: 'reusable' };
    const qty = Math.max(1, Math.min(50, Number(r.quantity) || 1));
    if (hanging.has(String(r.id))) {
      const costs = d?.hardwareCosts && d.hardwareCosts.enabled !== false ? d.hardwareCosts : {};
      out.push(base(`rm-${r.id}`, String(r.product), { ...common, kind: 'post', unitCode: nextUnit(d) || code, hardware: hardwareOfPost(costs) }));
    } else if (qty > 1) {
      for (let i = 0; i < qty; i++) {
        out.push(base(`rm-${r.id}-${i + 1}`, `${r.product} #${i + 1}`, { ...common, kind: 'unit', group: String(r.product), groupImage: r.imageUrl || '', unitCode: nextUnit(d) }));
      }
    } else out.push(base(`rm-${r.id}`, String(r.product), { ...common, kind: 'item', unitCode: nextUnit(d) || code }));
  }
  // Add-ons bought on the original install (brochure box, shoe covers, ...) get their own section to recover.
  const addons = addonRows(install?.specifications?.addons).map((a) => ({ ...a, id: `rm-${a.id}`, group: 'Add-Ons', groupNote: 'Added on the original order', condition: 'reusable' }));
  return [...out, ...addons];
}

/** The checklist rows for an order, or null when its type keeps the rows saved by the order form. */
async function derive(order: Orderish): Promise<Row[] | null> {
  const stored: Row[] = Array.isArray(order.pullList) ? order.pullList : [];
  switch (order.type) {
    case 'Open House Services':
    case 'For Sale Directionals':
      return signRows(stored, order.specifications);
    case 'Installation':
      return installRows(stored);
    case 'Other Services':
      return otherRows(order.specifications);
    case 'Sign Change':
      return changeRows(order, stored);
    case 'Media Services':
      return order.specifications?.media ? mediaRows(order.specifications) : null;
    case 'Removal':
      return removalRows(order);
    default:
      return null;
  }
}

/** Fills in (does not save) the checklist of orders that do not have it yet; ticks already saved on the order are kept. */
export async function withChecklists<T extends Orderish>(orders: T[]): Promise<T[]> {
  return Promise.all(
    orders.map(async (o) => {
      const stored: Row[] = Array.isArray(o.pullList) ? o.pullList : [];
      if (stored.some((r) => r.kind)) return o.type === 'Sign Change' ? { ...o, pullList: stored.map(tidyChangeRow) } : o;
      const rows = await derive(o).catch(() => null);
      if (!rows) return o;
      // Legacy rows keep their tick: a ticked form row ticks every line made from it.
      const prev = new Map(stored.map((r) => [String(r.id), r]));
      return { ...o, pullList: rows.map((r) => { const p = prev.get(r.id) || prev.get(String(r.id).replace(/-\d+$/, '')); return tidyChangeRow(p?.checked ? { ...r, checked: true, checkedAt: p.checkedAt || '', checkedBy: p.checkedBy || '' } : r); }) } as T;
    })
  );
}

/** Only staff write a line's `staffNote`: for everyone else it is reset to what is already saved on the order (nothing for a new order). */
export const lockStaffNotes = (incoming: any[], previous: any[] = []) => {
  const saved = new Map(previous.map((r: any) => [String(r?.id), String(r?.staffNote || '')]));
  return incoming.map((r: any) => ({ ...r, staffNote: saved.get(String(r?.id)) || '' }));
};
