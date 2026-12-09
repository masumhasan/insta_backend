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
  const names = [...new Set(items.map((i) => String(i.product || '').trim()).filter(Boolean))];
  const inv: any[] = await Inventory.find({ $or: [{ itemId: { $in: ids } }, { product: { $in: names } }] })
    .select('itemId product location shelveNo serialNo barcode customBarcode units.unitId units.barcode units.customBarcode units.status')
    .lean();
  const byId = new Map(inv.map((d) => [d.itemId, d]));
  const byName = new Map(inv.map((d) => [String(d.product || '').trim().toLowerCase(), d]));
  const enrich = (i: any) => {
    const d = byId.get(i.itemId) || byName.get(String(i.product || '').trim().toLowerCase());
    if (!d) return i;
    const units = (d.units || []).filter((u: any) => !u.status || u.status === 'Available');
    return {
      ...i,
      warehouse: d.location || '',
      shelfLocation: d.shelveNo || '',
      serialNo: d.serialNo || '',
      itemBarcode: d.customBarcode || d.barcode || d.itemId || '',
      unitBarcodes: units.slice(0, Math.max(1, Number(i.quantity) || 1)).map((u: any) => u.customBarcode || u.barcode || u.unitId).filter(Boolean),
    };
  };
  return orders.map((o) => (Array.isArray(o.pullList) ? { ...o, pullList: o.pullList.map(enrich) } : o));
}
