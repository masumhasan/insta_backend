/**
 * Server paging for the inventory screens: the item lists and the grouped tabs (agent, office, type, warehouse).
 * Search, filters and totals run over every item the caller may see; only the requested page is formatted and sent.
 */
import { Inventory } from './inventory.model';
import { backfillItemIds, formatInventoryItem, inventoryFilter, resolveBarcode, stockFieldsOf } from './inventory.service';
import { canonicalItemType } from './inventory.categories';
import { ownerNameLookup } from './inventory.ownerName';
import { postTypeLayouts } from './inventory.postTypes';
import { reservedByItem } from './inventory.reserve';
import { WarehouseService } from '../catalog/warehouse.service';
import { slicePage } from '../../utils/paginate';

type Paging = { page: number; limit: number };

export const GROUP_BY = ['agent', 'office', 'type', 'warehouse'] as const;
const LOW = ['Low Stock', 'Critically Low', 'Out of Stock'];
const lower = (v: unknown) => String(v ?? '').toLowerCase();

/** The only stored fields a row is built from (toRow below); `units` and `history` are most of an item's size. */
export const ROW_FIELDS = 'product itemType size ownerType office location ownerId assignedAgentId assignedAgent owner status available installed total customBarcode itemId barcode serialNo units.customBarcode units.barcode units.unitId';

export const toRow = (d: any, ownerOf: Awaited<ReturnType<typeof ownerNameLookup>>, held: Map<string, number>) => ({
  id: String(d._id),
  product: String(d.product || ''),
  type: canonicalItemType(d.itemType) || 'Sign Post',
  size: String(d.size || 'Standard'),
  owner: ownerOf(d),
  ownerImage: ownerOf.imageOf(d),
  ownerType: String(d.ownerType || 'Sign company'),
  office: String(d.office || ''),
  location: String(d.location || 'Warehouse-1'),
  codes: [resolveBarcode(d), d.itemId, d._id, ...(d.units || []).map((u: any) => u.customBarcode || u.barcode || u.unitId)],
  available: Number(d.available) || 0,
  installed: Number(d.installed) || 0,
  total: Number(d.total ?? (d.available ?? 0) + (d.installed ?? 0)) || 0,
  ...stockFieldsOf(d, held),
});

/** Every item the caller may see, newest first, reduced to the values the screens search, filter and add up. */
// shortcut: reads all matching items on each request; move to an aggregation when inventory reaches tens of thousands.
async function scopedRows(query: any, user?: any) {
  await backfillItemIds();
  // `search` is applied here instead of in Mongo because it also has to match the owner's current name.
  const filter = inventoryFilter({ ...query, search: undefined }, user);
  const [docs, held] = await Promise.all([
    Inventory.find(filter).sort({ createdAt: -1, _id: -1 }).select(ROW_FIELDS).lean() as Promise<any[]>,
    reservedByItem(),
  ]);
  const ownerOf = await ownerNameLookup(docs);
  const rows = docs.map((d) => toRow(d, ownerOf, held));
  return { rows, ownerOf, held };
}
type Row = ReturnType<typeof toRow>;

// ---- Warehouse grouping: an item's `location` is free text ("Warehouse-2 (Bin 4)"), matched on the warehouse name. ----
const baseOf = (s: string) => s.replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const inWarehouse = (location: string, name: string) => {
  const [locBase, nBase] = [baseOf(location), baseOf(name)];
  return location.toLowerCase().includes(name.toLowerCase()) || (!!locBase && !!nBase && (locBase === nBase || locBase.includes(nBase) || nBase.includes(locBase)));
};
// Items saved before the saved warehouses existed sit at "Warehouse-1"; that is the default warehouse.
const isLegacyDefault = (location: string) => /^warehouse-?\s*1$/.test(baseOf(location));

const managerOf = (w: any) => {
  const staff: any[] = Array.isArray(w.assignedStaff) ? w.assignedStaff : [];
  return w.manager || (staff.find((s) => /manager/i.test(s.designation || '')) || staff[0])?.name || 'Not assigned';
};

async function warehouseGrouping() {
  const { warehouses } = await WarehouseService.getWarehouses({});
  const takesLegacy = !warehouses.some((w) => isLegacyDefault(w.name || ''));
  const info = new Map<string, { name: string; manager: string; location: string; unlinked: boolean; isDefault: boolean }>(
    warehouses.map((w: any) => [w.id, { name: w.name || 'Warehouse', manager: managerOf(w), location: w.location || 'Address not set', unlinked: false, isDefault: !!w.isDefault }])
  );
  const keyOf = (r: Row) => {
    const hit: any = warehouses.find((w: any) => inWarehouse(r.location, w.name || 'Warehouse') || (w.isDefault && takesLegacy && isLegacyDefault(r.location)));
    if (hit) return hit.id as string;
    const name = r.location.replace(/\s*\(.*?\)\s*/g, ' ').trim() || 'No location set';
    const key = `loose:${name}`;
    if (!info.has(key)) info.set(key, { name, manager: 'Not assigned', location: "Not linked to a saved warehouse. Edit the item's location to a warehouse name.", unlinked: true, isDefault: false });
    return key;
  };
  // Saved warehouses are listed even when they hold nothing.
  return { keyOf, info, seed: warehouses.map((w: any) => w.id as string) };
}

/** Which card an item belongs to on a grouped tab (null = not on that tab). */
async function grouping(by: string) {
  if (by === 'warehouse') return warehouseGrouping();
  const keyOf = (r: Row): string | null =>
    by === 'type' ? r.type : by === 'office' ? (r.ownerType !== 'Office' ? r.office : r.owner) || null : r.owner || 'Instapost LLC';
  return { keyOf, info: null, seed: [] as string[] };
}

const typesOf = (rows: Row[]) => Array.from(new Set(rows.map((r) => r.type)));

/** One page of items: `search`, `type`, `status`, `category` (type, or part of the name) and `by` + `group` narrow the list. */
export async function pagedInventory(query: any, user: any, paging: Paging) {
  const { rows: all, ownerOf, held } = await scopedRows(query, user);
  const search = lower(query.search).trim();
  const category = lower(query.category);
  const type = String(query.type || '');
  const status = String(query.status || '');
  const by = GROUP_BY.find((b) => b === query.by);
  const group = String(query.group || '');
  const keyOf = by && group ? (await grouping(by)).keyOf : null;

  const matched = all.filter(
    (r) =>
      (!keyOf || keyOf(r) === group) &&
      (!type || r.type === type) &&
      (!status || r.status === status) &&
      (!category || category === 'all' || lower(r.type) === category || lower(r.product).includes(category)) &&
      (!search || [r.product, r.owner, r.size, r.type, r.location, ...r.codes].some((v) => lower(v).includes(search)))
  );

  const { rows, skip, meta } = slicePage(matched, paging);
  const [docs, shapes] = await Promise.all([
    Inventory.find({ _id: { $in: rows.map((r) => r.id) } }).lean() as Promise<any[]>,
    postTypeLayouts(),
  ]);
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const items = await Promise.all(
    rows.map((r) => byId.get(r.id)).filter(Boolean).map((d, i) => formatInventoryItem(d, skip + i, shapes, ownerOf, held))
  );
  return { items, meta: { ...meta, types: typesOf(all) } };
}

/** One page of cards for a grouped tab, each with totals over all its items. `search` matches the card name or its types. */
export async function inventoryGroups(query: any, user: any, paging: Paging) {
  const by = GROUP_BY.find((b) => b === query.by) || 'agent';
  const { rows: all } = await scopedRows(query, user);
  const { keyOf, info, seed } = await grouping(by);
  const type = String(query.type || '');

  const cards = new Map<string, Row[]>(seed.map((key) => [key, []]));
  const names = new Set<string>(); // for the drop-down: every card, whatever the filters
  for (const r of all) {
    const key = keyOf(r);
    if (key === null) continue;
    names.add(key);
    if (type && r.type !== type) continue;
    if (!cards.has(key)) cards.set(key, []);
    cards.get(key)!.push(r);
  }

  const sum = (list: Row[], field: 'total' | 'available' | 'free' | 'reserved' | 'installed') => list.reduce((s, r) => s + r[field], 0);
  const search = lower(query.search).trim();
  const group = String(query.group || '');
  const groups = Array.from(cards, ([id, list]) => ({
    id,
    name: info?.get(id)?.name ?? id,
    ...info?.get(id),
    count: list.length,
    totalQty: sum(list, 'total'),
    available: sum(list, 'available'),
    availableToOrder: sum(list, 'free'),
    reserved: sum(list, 'reserved'),
    checkedOut: sum(list, 'installed'),
    lowStock: list.filter((r) => LOW.includes(r.stockLevel)).length,
    owners: new Set(list.map((r) => r.owner).filter(Boolean)).size,
    types: typesOf(list),
    sizes: Array.from(new Set(list.map((r) => r.size))),
    image: list[0]?.ownerImage || '',
  })).filter((g) => (!group || g.id === group) && (!search || g.name.toLowerCase().includes(search) || g.types.join(', ').toLowerCase().includes(search)));

  const { rows, meta } = slicePage(groups, paging);
  return { groups: rows, meta: { ...meta, names: Array.from(names), types: typesOf(all) } };
}
