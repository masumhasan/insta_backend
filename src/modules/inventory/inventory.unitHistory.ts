import { Order } from '../order/order.model';

export type UnitEvent = { at: string; event: string; where: string; detail: string };

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d?: Date | string) => (d ? new Date(d).toISOString() : '');

/**
 * The life of one barcoded unit, newest first: its condition / note changes (saved in the item's history as "Unit <code>: ...")
 * and every order whose pull list it was scanned onto, with when that order installed / removed it.
 * Units have no movement log of their own, so only moves recorded from now on (and scans already saved on orders) appear.
 */
export async function buildUnitHistory(item: any, unit: any): Promise<UnitEvent[]> {
  const codes = [unit.barcode, unit.unitId, unit.customBarcode, ...(unit.legacyCodes || [])].filter(Boolean).map(String);
  const events: UnitEvent[] = (item.history || [])
    .filter((h: any) => codes.some((c) => String(h.notes || '').startsWith(`Unit ${c}:`)))
    .map((h: any) => ({ at: String(h.date || ''), event: h.status || 'Updated', where: h.address || '', detail: String(h.notes || '').replace(/^Unit [^:]+:\s*/, '') }));

  const orders: any[] = await Order.find({ 'pullList.barcode': { $in: codes.map((c) => new RegExp(`^${escapeRe(c)}$`, 'i')) } })
    .select('orderNumber type status address installerName installedAt removedAt completedAt pullList.barcode pullList.pulledAt pullList.pulledBy')
    .lean();
  for (const o of orders) {
    const line = (o.pullList || []).find((p: any) => codes.some((c) => String(p.barcode || '').toLowerCase() === c.toLowerCase()));
    const label = `Order ${o.orderNumber} (${o.type})`;
    events.push({ at: line?.pulledAt || '', event: 'Pulled for order', where: o.address || '', detail: `${label}: scanned${line?.pulledBy ? ` by ${line.pulledBy}` : ''}${o.installerName ? `, installer ${o.installerName}` : ''}` });
    if (o.installedAt) events.push({ at: iso(o.installedAt), event: 'Installed', where: o.address || '', detail: label });
    if (o.removedAt) events.push({ at: iso(o.removedAt), event: 'Removed', where: o.address || '', detail: label });
  }
  return events.sort((a, b) => b.at.localeCompare(a.at));
}
