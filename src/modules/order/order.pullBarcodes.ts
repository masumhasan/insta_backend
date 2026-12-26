import { Inventory } from '../inventory/inventory.model';

/**
 * Adds the item barcode (`itemBarcode`), where to find the item (`warehouse`, `shelfLocation`) and its `serialNo` (e.g. a lockbox).
 * A unit barcode (`unitCode`) is only ever the unit the technician scanned from the bin: before that the line has none (the UI shows a dash).
 * Removals are the exception: their lines list the installed units to take down. `barcode` stays what was last scanned.
 */
export async function withPullBarcodes<T extends { pullList?: any[]; type?: string }>(orders: T[]): Promise<T[]> {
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
    .select('itemId product location shelveNo serialNo barcode customBarcode')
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
  const enrich = (i: any) => {
    if (i.condition === 'new_item') return i; // not in inventory yet: never borrow the barcode / serial / shelf of a look-alike item
    const d = byOid.get(oidOf(i) || '') || byId.get(i.itemId) || byName.get(String(i.product || '').trim().toLowerCase()) || byName.get(plain(i).toLowerCase());
    if (!d) return i;
    return {
      ...i,
      warehouse: d.location || '',
      shelfLocation: d.shelveNo || '',
      serialNo: d.serialNo || '',
      itemBarcode: d.customBarcode || d.barcode || d.itemId || '',
    };
  };
  return orders.map((o) => {
    if (!Array.isArray(o.pullList)) return o;
    // No pre-assigned unit: a unit code that was not scanned (older saved rows) is not shown.
    const clean = (i: any) => (o.type !== 'Removal' && i.unitCode && !i.unitScanned ? { ...i, unitCode: '' } : i);
    return { ...o, pullList: o.pullList.map((i: any) => enrich(clean(i))) };
  });
}
