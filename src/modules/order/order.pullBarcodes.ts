import { Inventory } from '../inventory/inventory.model';

/**
 * Adds the printed barcode numbers to pull-list items so the installer can check or type them in by eye:
 * `itemBarcode` (the item label) and `unitBarcodes` (the first `quantity` available unit labels).
 * It also adds where to find the item (`warehouse`, `shelfLocation`) and its `serialNo` (e.g. a lockbox).
 * `barcode` stays what was last scanned. Items are matched on itemId, else on the product name.
 */
export async function withPullBarcodes<T extends { pullList?: any[] }>(orders: T[]): Promise<T[]> {
  const items = orders.flatMap((o) => (Array.isArray(o.pullList) ? o.pullList : []));
  if (items.length === 0) return orders;
  const ids = [...new Set(items.map((i) => i.itemId).filter(Boolean))];
  // Checklist rows rename the product ("Post 1 · Sign #2"), so match on the plain inventory name.
  const plain = (i: any) => String(i.group || i.product || '').replace(/^Post \d+ · /, '').replace(/ #\d+$/, '').trim();
  // Order-form lines carry the exact inventory id in their line id (`post1-<id>`, `post1-top1-<id>`, `lockbox-<id>`, `sign-<id>-2`,
  // and `rm-...` for removals). The label on the line ("3 foot, Slider Post, Black", "Coming Soon (Top Rider 1)") is not the
  // inventory product name, so the id is the reliable link to its warehouse, shelf, serial and barcodes.
  const oidOf = (i: any) => /(?:^|-)([0-9a-f]{24})(?:-\d+)?$/i.exec(String(i.id || ''))?.[1];
  const oids = [...new Set(items.map(oidOf).filter(Boolean))] as string[];
  const names = [...new Set(items.flatMap((i) => [String(i.product || '').trim(), plain(i)]).filter(Boolean))];
  const inv: any[] = await Inventory.find({ $or: [{ itemId: { $in: ids } }, { product: { $in: names } }, { _id: { $in: oids } }] })
    .select('itemId product location shelveNo serialNo barcode customBarcode units.unitId units.barcode units.customBarcode units.status')
    .lean();
  const byId = new Map(inv.map((d) => [d.itemId, d]));
  const byOid = new Map(inv.map((d) => [String(d._id), d]));
  // Several records can share a name: prefer the one that actually has a location / shelf / serial number.
  const filled = (d: any) => (d.location ? 1 : 0) + (d.shelveNo ? 1 : 0) + (d.serialNo ? 1 : 0);
  const byName = new Map<string, any>();
  for (const d of inv) {
    const k = String(d.product || '').trim().toLowerCase();
    if (!byName.has(k) || filled(d) > filled(byName.get(k))) byName.set(k, d);
  }
  // Each line of an order gets its own units: a code already shown on one line (its title code, or handed to an earlier line) is never reused.
  const enrich = (i: any, taken: Set<string>) => {
    if (i.condition === 'new_item') return i; // not in inventory yet: never borrow the barcode / serial / shelf of a look-alike item
    const d = byOid.get(oidOf(i) || '') || byId.get(i.itemId) || byName.get(String(i.product || '').trim().toLowerCase()) || byName.get(plain(i).toLowerCase());
    if (!d) return i;
    const codeOf = (u: any) => String(u.customBarcode || u.barcode || u.unitId || '');
    const units = (d.units || []).filter((u: any) => !u.status || u.status === 'Available').filter((u: any) => !taken.has(codeOf(u)));
    const own = i.unitCode && ((i.kind !== 'post' && i.kind !== 'item') || i.unitScanned) ? [String(i.unitCode)] : units.slice(0, Math.max(1, Number(i.quantity) || 1)).map(codeOf).filter(Boolean);
    own.forEach((c: string) => taken.add(c));
    return {
      ...i,
      warehouse: d.location || '',
      shelfLocation: d.shelveNo || '',
      serialNo: d.serialNo || '',
      itemBarcode: d.customBarcode || d.barcode || d.itemId || '',
      unitBarcodes: own,
    };
  };
  return orders.map((o) => {
    if (!Array.isArray(o.pullList)) return o;
    // Lines that already carry their own unit code (signs, units) claim it first, so a line without one cannot take the same unit.
    const taken = new Set<string>(o.pullList.filter((i: any) => i.unitCode && ((i.kind !== 'post' && i.kind !== 'item') || i.unitScanned)).map((i: any) => String(i.unitCode)));
    return { ...o, pullList: o.pullList.map((i: any) => enrich(i, taken)) };
  });
}
