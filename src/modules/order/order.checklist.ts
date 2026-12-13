import mongoose from 'mongoose';
import { Inventory } from '../inventory/inventory.model';
import { ServiceItem } from '../catalog/service.model';
import { Package } from '../catalog/package.model';
import { Order } from './order.model';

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
const isPost = (r: Row) => (Array.isArray(r.hardware) && r.hardware.length > 0) || (/\bpost\b|signpost/i.test(String(r.product || '')) && !/rider|panel|lockbox/i.test(String(r.product || '')));
const baseName = (s: unknown) => String(s || '').replace(/^Post \d+ · /, '').trim();
const money = (v: unknown) => (Number.isFinite(parseFloat(String(v))) ? Math.max(0, parseFloat(String(v))) : 0);
const base = (id: string, product: string, extra: Row = {}): Row => ({ id, product, quantity: 1, owner: '', location: '', instruction: '', checked: false, kind: 'item', ...extra });
const addonRows = (list: unknown): Row[] =>
  (Array.isArray(list) ? list : [])
    .map((a: any, i) => ({ id: String(a?.id ?? a?._id ?? i), name: String(a?.label || a?.title || a?.name || '').trim() }))
    .filter((a) => a.name)
    .map((a) => base(`addon-${a.id}`, a.name, { kind: 'addon', group: 'Add-On Services', groupNote: 'Selected by Agent' }));

function signRows(rows: Row[], specs: any): Row[] {
  const out: Row[] = [];
  for (const b of rows) {
    const n = Math.max(1, Math.min(50, Number(b.quantity) || 1));
    for (let i = 1; i <= n; i++) {
      out.push(base(`${b.id}-${i}`, n > 1 ? `${b.product} #${i}` : String(b.product || 'Sign'), { owner: b.owner || '', instruction: b.instruction || '', imageUrl: b.imageUrl || '', kind: 'sign', group: String(b.product || 'Signs'), groupImage: b.imageUrl || '', checked: !!b.checked }));
    }
  }
  return [...out, ...addonRows(specs?.addons)];
}

function otherRows(specs: any): Row[] {
  const services = (Array.isArray(specs?.services) ? specs.services : []).filter((s: any) => s?.name);
  return [
    ...services.map((s: any) => base(`other-${s.id}`, String(s.name), { kind: 'service', group: 'Requested Services', groupNote: String(specs?.notes || '') })),
    ...addonRows(specs?.addons),
  ];
}

function changeRows(order: Orderish, rows: Row[]): Row[] {
  const s = order.specifications || {};
  // Every item the change touches (a new lockbox, a panel or rider to swap) is one line with the condition of what comes off.
  const out: Row[] = rows.map((r) => base(String(r.id), String(r.product || 'Item'), { kind: 'change', condition: 'reusable', note: String(r.instruction || ''), owner: r.owner || '', imageUrl: r.imageUrl || '', checked: !!r.checked, checkedAt: r.checkedAt || '', checkedBy: r.checkedBy || '' }));
  // The pieces of the original install the customer marked "to change" in the Sign Visualizer.
  (Array.isArray(s.changePieces) ? s.changePieces : []).slice(0, 20).forEach((p: any, i: number) => {
    const n = Number(p?.post) || 1;
    out.push(base(`change-piece-${i}`, String(p?.name || p?.slotName || 'Sign piece'), { kind: 'change', condition: 'reusable', note: `Change the ${p?.slotName || 'piece'}${n > 1 ? ` on post ${n}` : ''}`, imageUrl: String(p?.image || '') }));
  });
  if (String(s.lockboxCode || '').trim()) out.push(base('change-lockbox', 'Lockbox Check', { kind: 'change', condition: 'reusable', note: `Verify code ${String(s.lockboxCode).trim()} & placement` }));
  if (String(s.notes || '').trim()) out.push(base('change-notes', 'Requested Change', { kind: 'change', condition: 'reusable', note: String(s.notes).trim() }));
  return out.length ? out : [base('change-notes', 'Requested Change', { kind: 'change', condition: 'reusable', note: 'See the order notes' })];
}

async function mediaRows(specs: any): Promise<Row[]> {
  const m = specs?.media || {};
  const lines: any[] = Array.isArray(m.lines) ? m.lines : [];
  const ids = [m.packageId, ...(m.serviceIds || [])].filter((x) => mongoose.isValidObjectId(x));
  const [pkgs, svcs] = await Promise.all([
    m.packageId && mongoose.isValidObjectId(m.packageId) ? Package.find({ _id: m.packageId }).select('title features imageUrl').lean() : [],
    ids.length ? ServiceItem.find({ _id: { $in: ids } }).select('name options.features imageUrl').lean() : [],
  ]);
  const out: Row[] = [];
  const group = (id: string, title: string, image: string, items: string[]) =>
    (items.length ? items : [title]).forEach((name, i) => out.push(base(`media-${id}-${i}`, name, { kind: 'service', group: title, groupImage: image })));
  (pkgs as any[]).forEach((p) => group(String(p._id), p.title, p.imageUrl || '', (p.features || []).map((f: any) => String(typeof f === 'string' ? f : f?.name || '')).filter(Boolean)));
  (svcs as any[]).forEach((s) => group(String(s._id), s.name, s.imageUrl || '', Array.isArray(s.options?.features) ? s.options.features.map(String).filter(Boolean) : []));
  const picked = new Set([m.packageId, ...(m.serviceIds || [])].map(String));
  lines.filter((l) => !picked.has(String(l.id))).forEach((l) => out.push(base(`media-extra-${l.id}`, String(l.name), { kind: 'addon', group: 'Add-On Services', groupNote: 'Selected by Agent' })));
  // A selection that no longer exists in the catalog still gets its saved lines.
  if (!out.length) lines.forEach((l) => out.push(base(`media-extra-${l.id}`, String(l.name), { kind: 'service', group: 'Media Services' })));
  return out;
}

async function removalRows(order: Orderish): Promise<Row[] | null> {
  const id = order.specifications?.existingOrderId;
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const install: any = await Order.findById(id).select('pullList').lean();
  const source: Row[] = Array.isArray(install?.pullList) ? install.pullList.filter((r: Row) => !['service', 'addon', 'change'].includes(r.kind)) : [];
  if (!source.length) return null;
  // One item per product: every unit of a sign (kind "sign") folds back into its product.
  const items: Row[] = [];
  for (const r of source) {
    const prev = r.kind === 'sign' ? items.find((x) => x.sign && x.product === r.group) : null;
    if (prev) prev.quantity += 1;
    else items.push(r.kind === 'sign' ? { ...r, product: r.group, quantity: 1, sign: true } : { ...r });
  }
  const names = [...new Set(items.map((r) => baseName(r.product)))];
  const inv: any[] = await Inventory.find({ $or: [{ itemId: { $in: items.map((r) => r.itemId).filter(Boolean) } }, { product: { $in: names } }] })
    .select('itemId product barcode customBarcode replacementCost hardwareCosts units.unitId units.barcode units.customBarcode')
    .lean();
  const find = (r: Row) => inv.find((d) => d.itemId && d.itemId === r.itemId) || inv.find((d) => String(d.product || '').trim().toLowerCase() === baseName(r.product).toLowerCase());
  const out: Row[] = [];
  for (const r of items) {
    const d = find(r);
    const code = d ? d.customBarcode || d.barcode || d.itemId || '' : '';
    const common = { owner: r.owner || '', imageUrl: r.imageUrl || '', cost: money(d?.replacementCost), condition: 'reusable' };
    const qty = Math.max(1, Math.min(50, Number(r.quantity) || 1));
    if (isPost(r)) {
      const costs = d?.hardwareCosts && d.hardwareCosts.enabled !== false ? d.hardwareCosts : {};
      const hardware = POST_PARTS.map(([name, key, n]) => ({ name, qty: n, checked: false, missing: false, cost: money(costs[key]) * n, reason: '', condition: 'reusable' }));
      out.push(base(`rm-${r.id}`, String(r.product), { ...common, kind: 'post', unitCode: code, hardware }));
    } else if (qty > 1) {
      for (let i = 0; i < qty; i++) {
        const u = d?.units?.[i];
        out.push(base(`rm-${r.id}-${i + 1}`, `${r.product} #${i + 1}`, { ...common, kind: 'unit', group: String(r.product), groupImage: r.imageUrl || '', unitCode: u ? u.customBarcode || u.barcode || u.unitId : '' }));
      }
    } else out.push(base(`rm-${r.id}`, String(r.product), { ...common, kind: 'item', unitCode: code }));
  }
  return out;
}

/** The checklist rows for an order, or null when its type keeps the rows saved by the order form. */
async function derive(order: Orderish): Promise<Row[] | null> {
  const stored: Row[] = Array.isArray(order.pullList) ? order.pullList : [];
  switch (order.type) {
    case 'Open House Services':
    case 'For Sale Directionals':
      return signRows(stored, order.specifications);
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
      if (stored.some((r) => r.kind)) return o;
      const rows = await derive(o).catch(() => null);
      if (!rows) return o;
      // Legacy rows keep their tick: a ticked form row ticks every line made from it.
      const prev = new Map(stored.map((r) => [String(r.id), r]));
      return { ...o, pullList: rows.map((r) => { const p = prev.get(r.id) || prev.get(String(r.id).replace(/-\d+$/, '')); return p?.checked ? { ...r, checked: true, checkedAt: p.checkedAt || '', checkedBy: p.checkedBy || '' } : r; }) } as T;
    })
  );
}
