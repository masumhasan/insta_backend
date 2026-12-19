import { Order } from '../order/order.model';

const money = (n: unknown) => Number((Number(n) || 0).toFixed(2));
const isNum = (n: unknown) => n !== '' && n !== null && n !== undefined && Number.isFinite(Number(n));

export type InvoiceLine = { label: string; quantity: number; unitPrice: number; total: number };
export type InvoiceFeeLine = { label: string; amount: number };

const line = (label: string, total: number): InvoiceLine => ({ label, quantity: 1, unitPrice: money(total), total: money(total) });

/** Lines the invoice builder wrote itself (safe to rebuild); a hand-made invoice with its own lines is left alone. */
const AUTO_LINE = /^(Post \d+ install — |Lockbox, add-ons, fees|Additional charge — |.+ — )/;

/**
 * Splits an invoice into what was bought (one line per service: each post, the lockbox, every add-on) and a
 * separate list of fees, tax and discounts. Built from the order when it still matches the invoice total, otherwise
 * from the invoice's own figures.
 */
export function invoiceBreakdown(doc: any, order: any | null): { lineItems: InvoiceLine[]; feeLines: InvoiceFeeLine[] } {
  const price = money(doc.price);
  const useOrder = Boolean(order) && Math.abs(money(order.totalAmount) - price) < 0.01;
  const extras: any[] = useOrder && Array.isArray(order.extraCharges) ? order.extraCharges.filter((e: any) => isNum(e?.amount)) : [];
  const extrasSum = money(extras.reduce((s, e) => s + Number(e.amount), 0));
  const rush = useOrder ? money(order.rushFee) : 0;
  const travel = useOrder ? money(order.travelFee) : 0;
  const discount = money(useOrder ? order.discountAmount : doc.discountAmount);
  const tax = money(useOrder ? order.taxAmount : doc.taxAmount);
  const base = money(useOrder && Number(order.subtotal) > 0 ? order.subtotal : useOrder ? price - extrasSum - tax - rush - travel + discount : Number(doc.subtotal) || price - tax);
  const other = money(price - extrasSum - base - rush - travel + discount - tax);

  const feeLines: InvoiceFeeLine[] = [];
  if (rush > 0) feeLines.push({ label: 'Rush fee', amount: rush });
  if (travel > 0) feeLines.push({ label: 'Travel fee', amount: travel });
  if (discount > 0) feeLines.push({ label: 'Discount', amount: -discount });
  if (Math.abs(other) >= 0.01) feeLines.push({ label: other > 0 ? 'Card processing fee' : 'Adjustment', amount: other });
  if (tax > 0) feeLines.push({ label: 'Tax', amount: tax });

  const stored: InvoiceLine[] = Array.isArray(doc.lineItems) ? doc.lineItems : [];
  if (!useOrder || (stored.length && !stored.every((l) => AUTO_LINE.test(String(l.label))))) {
    // No matching order (or a hand-made invoice): keep its lines, but never leave a lump "fees & tax" line in them.
    const kept = stored.filter((l) => !/^Lockbox, add-ons, fees/.test(String(l.label)));
    return { lineItems: kept.length ? kept : [line(`${doc.type || 'Service'} — ${doc.address || doc.orderId || ''}`, base)], feeLines };
  }

  const specs = order.specifications || {};
  const setups: any[] = Array.isArray(specs.postSetups) ? specs.postSetups.filter((s: any) => isNum(s?.total)) : [];
  const addons = (Array.isArray(specs.addons) ? specs.addons : [])
    .filter((a: any) => a && isNum(a.price) && Number(a.price) > 0)
    .map((a: any) => ({ label: String(a.label || a.name || a.title || 'Add-on'), price: money(a.price) }));
  const postsSum = money(setups.reduce((s: number, x: any) => s + Number(x.total), 0));
  const addonsSum = money(addons.reduce((s: number, a: any) => s + a.price, 0));

  const lines: InvoiceLine[] = [];
  const withPosts = setups.length > 0 && postsSum <= base + 0.01;
  if (withPosts) setups.forEach((s, i) => lines.push(line(`Post ${i + 1} install — ${s.postLabel || s.postName || 'Sign post'}`, Number(s.total))));
  const rest = money(base - (withPosts ? postsSum : 0));
  const addOnsFit = addons.length > 0 && addonsSum <= rest + 0.01;
  const remainder = money(rest - (addOnsFit ? addonsSum : 0));
  const lockboxName = String(specs.lockbox?.name || '').trim();
  if (!withPosts && (remainder > 0.005 || !addOnsFit)) lines.push(line(`${order.type || doc.type || 'Service'} — ${order.address || doc.address || order.orderNumber}`, remainder));
  if (addOnsFit) addons.forEach((a: any) => lines.push(line(a.label, a.price)));
  if (withPosts && remainder > 0.005) lines.push(line(lockboxName ? `Lockbox: ${lockboxName}` : 'Lockbox & other items', remainder));
  extras.forEach((e) => lines.push(line(`Additional charge — ${e.label || 'Extra'}`, Number(e.amount))));
  return { lineItems: lines.length ? lines : stored, feeLines };
}

/** Loads the orders behind a set of invoices in one query, keyed by order number. */
export async function ordersForInvoices(docs: any[]): Promise<Map<string, any>> {
  const numbers = [...new Set(docs.map((d) => String(d.orderId || '')).filter(Boolean))];
  if (!numbers.length) return new Map();
  const orders = await Order.find({ orderNumber: { $in: numbers } })
    .select('orderNumber type address totalAmount subtotal rushFee travelFee discountAmount taxAmount extraCharges specifications.postSetups specifications.addons specifications.lockbox')
    .lean();
  return new Map(orders.map((o: any) => [String(o.orderNumber), o]));
}
