import { ClientInvoice, IClientInvoiceDocument } from './invoice.model';
import { Order } from '../order/order.model';
import { historyEntry } from '../order/order.lock';
import { NotificationService } from '../notification/notification.service';
import { AppError } from '../../utils/apiError';
import { formatUsDate, usDatesInText } from '../../utils/formatUsDate';
import { buildClientInvoicePdf } from './clientInvoice.pdf';
import { loadBillTo, loadInvoiceCompany, loadInvoiceOptions } from './invoice.company';
import { AppSetting } from '../ops/ops.model';
import { Counter, nextSequence } from '../inventory/counter.model';
import { buildScopeClause, isOrderVisibleToUser } from '../order/order.service';
import { invoiceBalance, parseRecordPayment } from './clientInvoice.payments';
import { invoiceBreakdown, ordersForInvoices } from './clientInvoice.lines';

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const findClientInvoiceOrThrow = async (id: string) => {
  const clean = decodeURIComponent(String(id || '').trim());
  const clauses: any[] = [{ invoiceNo: clean }, { orderId: clean }];
  if (OBJECT_ID_RE.test(clean)) clauses.unshift({ _id: clean });
  const doc = await ClientInvoice.findOne({ $or: clauses });
  if (!doc) throw new AppError('Client invoice not found.', 404);
  return doc;
};

const CUSTOMER_ROLES = ['Agent', 'Team Lead', 'Assistant'];
/** Columns the client invoice list may be sorted by (`sortBy` + `sortOrder=asc|desc`). */
const CLIENT_INVOICE_SORTS = ['invoiceNo', 'orderId', 'clientName', 'address', 'type', 'orderDate', 'price', 'payment', 'createdAt'];

/**
 * Invoice lines for an order. A New Sign Install with post setups gets one line per post (its install fee and
 * items), then one line for the rest (lockbox, add-ons, rush, fees, tax, discount) so the lines add up to the price.
 */
const orderLineItems = (order: any, price: number, orderNum: string) => {
  const setups: any[] = Array.isArray(order.specifications?.postSetups) ? order.specifications.postSetups : [];
  const single = [{ label: `${order.type || 'Service'} — ${order.address || orderNum}`, quantity: 1, unitPrice: price, total: price }];
  if (!setups.length || !setups.every((s) => Number.isFinite(Number(s?.total)))) return single;
  const lines = setups.map((s, i) => {
    const t = Number(s.total) || 0;
    return { label: `Post ${i + 1} install — ${s.postLabel || s.postName || 'Sign post'}`, quantity: 1, unitPrice: t, total: t };
  });
  const rest = Number((price - lines.reduce((sum, l) => sum + l.total, 0)).toFixed(2));
  if (Math.abs(rest) >= 0.01) lines.push({ label: 'Lockbox, add-ons, fees, tax & discounts', quantity: 1, unitPrice: rest, total: rest });
  return lines;
};

/** Customers see the invoices of the orders they can see (same rule as orders), plus any invoice made out to them. */
const assertInvoiceVisible = async (doc: any, user?: any) => {
  if (!user || !CUSTOMER_ROLES.includes(user.role)) return;
  const addressedToUser =
    (doc.clientEmail && doc.clientEmail === String(user.email || '').toLowerCase()) || doc.clientName === user.name;
  if (addressedToUser) return;
  const order = doc.orderId ? await Order.findOne({ orderNumber: doc.orderId }).lean() : null;
  if (!order || !(await isOrderVisibleToUser(order, user))) throw new AppError('Access forbidden for this invoice.', 403);
};

/** Next free INV-#### number. The counter is lifted to the highest existing number first, so it never collides. */
const nextInvoiceNo = async () => {
  const [top] = await ClientInvoice.aggregate([
    { $match: { invoiceNo: /^INV-\d+$/ } },
    { $project: { n: { $toInt: { $substrBytes: ['$invoiceNo', 4, 20] } } } },
    { $group: { _id: null, max: { $max: '$n' } } },
  ]);
  // Settings > Invoicing > Invoice start number: the next hand-made invoice is numbered from it (never below an existing number).
  const start = Number((((await AppSetting.findOne({ key: 'invoicing_settings' }).lean()) as any)?.value || {}).invoiceStartNumber) || 0;
  await Counter.updateOne({ _id: 'client-invoice' }, { $max: { seq: Math.max(7510, top?.max || 0, start - 1) } }, { upsert: true });
  return `INV-${await nextSequence('client-invoice')}`;
};

export const formatClientInvoice = (doc: any, order: any | null = null) => ({
  id: doc._id.toString(),
  _id: doc._id.toString(),
  invoiceNo: doc.invoiceNo,
  orderId: doc.orderId || '',
  clientName: doc.clientName || 'Client',
  clientEmail: doc.clientEmail || '',
  address: doc.address || '',
  type: doc.type || 'Installation',
  orderDate: doc.orderDate || (doc.createdAt ? new Date(doc.createdAt).toISOString().split('T')[0] : ''),
  dueDate: doc.dueDate || '',
  subtotal: Number(doc.subtotal) || Number(doc.price) || 0,
  taxAmount: Number(doc.taxAmount) || 0,
  discountAmount: Number(doc.discountAmount) || 0,
  price: Number(doc.price) || 0,
  payment: doc.payment || 'Unpaid',
  paymentMethod: doc.paymentMethod || '',
  paymentDate: doc.paymentDate || '',
  paymentReference: doc.paymentReference || '',
  notes: doc.notes || '',
  sentAt: doc.sentAt || '',
  dueOn: doc.dueOn || '',
  ...invoiceBreakdown(doc, order),
  refunds: Array.isArray(doc.refunds) ? doc.refunds : [],
  payments: Array.isArray(doc.payments) ? doc.payments : [],
  ...invoiceBalance(doc),
  createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : undefined,
});

/** formatClientInvoice for one invoice, with the order behind it loaded for the services / fees split. */
const formatWithOrder = async (doc: any) => formatClientInvoice(doc, (await ordersForInvoices([doc])).get(String(doc.orderId)) || null);

export class ClientInvoiceService {
  static async getInvoices(query: { status?: string; searchQuery?: string; page?: any; limit?: any; sortBy?: string; sortOrder?: string }, currentUser?: any) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const filter: any = {};
    if (query.status && query.status !== 'all') {
      filter.payment = { $regex: `^${String(query.status).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' };
    }
    if (query.searchQuery && query.searchQuery.trim() !== '') {
      const term = query.searchQuery.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { invoiceNo: { $regex: term, $options: 'i' } },
        { orderId: { $regex: term, $options: 'i' } },
        { clientName: { $regex: term, $options: 'i' } },
        { type: { $regex: term, $options: 'i' } },
        { address: { $regex: term, $options: 'i' } },
      ];
    }
    if (currentUser?.role && CUSTOMER_ROLES.includes(currentUser.role)) {
      const scope = await buildScopeClause(currentUser);
      const visibleOrders = scope ? await Order.find(scope).select('orderNumber').lean() : [];
      filter.$and = [
        ...(filter.$and || []),
        {
          $or: [
            { orderId: { $in: visibleOrders.map((o: any) => o.orderNumber) } },
            { clientEmail: currentUser.email?.toLowerCase() },
            { clientName: currentUser.name },
          ],
        },
      ];
    }

    const sortKey = CLIENT_INVOICE_SORTS.includes(String(query.sortBy)) ? String(query.sortBy) : 'createdAt';
    const sortDir = String(query.sortOrder).toLowerCase() === 'asc' ? 1 : -1;
    const [total, docs, [sums]] = await Promise.all([
      ClientInvoice.countDocuments(filter),
      ClientInvoice.find(filter)
        .collation({ locale: 'en', numericOrdering: true })
        .sort({ [sortKey]: sortDir, _id: sortDir })
        .skip(skip)
        .limit(limit)
        .lean(),
      // Totals cover every invoice that matches the filters, not only the current page.
      ClientInvoice.aggregate([
        { $match: filter },
        { $group: { _id: null, price: { $sum: '$price' }, subtotal: { $sum: '$subtotal' }, taxAmount: { $sum: '$taxAmount' }, discountAmount: { $sum: '$discountAmount' } } },
      ]),
    ]);
    const money = (n: unknown) => Number((Number(n) || 0).toFixed(2));
    const orders = await ordersForInvoices(docs);

    return {
      invoices: docs.map((d) => formatClientInvoice(d, orders.get(String(d.orderId)) || null)),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        totals: { price: money(sums?.price), subtotal: money(sums?.subtotal), taxAmount: money(sums?.taxAmount), discountAmount: money(sums?.discountAmount) },
      },
    };
  }

  static async getInvoiceById(id: string, user?: any) {
    const doc = await findClientInvoiceOrThrow(id);
    await assertInvoiceVisible(doc, user);
    return formatWithOrder(doc.toObject());
  }

  static async createInvoice(payload: any) {
    const invoiceNo = payload.invoiceNo || (await nextInvoiceNo());
    const price = Number(payload.price) || 0;
    const lineItems = Array.isArray(payload.lineItems) && payload.lineItems.length > 0
      ? payload.lineItems
      : [{ label: payload.type || 'Signage Service', quantity: 1, unitPrice: price, total: price }];

    const doc = await ClientInvoice.create({
      invoiceNo,
      orderId: payload.orderId || '',
      clientName: payload.clientName || 'Client',
      clientEmail: (payload.clientEmail || '').toLowerCase(),
      address: payload.address || '',
      type: payload.type || 'Installation',
      orderDate: payload.orderDate || new Date().toISOString().split('T')[0],
      dueDate: payload.dueDate || '',
      subtotal: Number(payload.subtotal) || price,
      taxAmount: Number(payload.taxAmount) || 0,
      discountAmount: Number(payload.discountAmount) || 0,
      price,
      payment: payload.payment || 'Unpaid',
      paymentMethod: payload.paymentMethod || '',
      paymentDate: payload.paymentDate || '',
      paymentReference: payload.paymentReference || '',
      notes: payload.notes || '',
      lineItems,
      refunds: Array.isArray(payload.refunds) ? payload.refunds : [],
    });
    return formatWithOrder(doc.toObject());
  }

  static async syncFromOrder(order: any) {
    try {
      const orderNum = String(order.orderNumber || order.id || '').trim();
      if (!orderNum) return;
      const invoiceNo = `INV-${orderNum.replace(/^#/, '')}`;
      const exists = await ClientInvoice.findOne({ $or: [{ invoiceNo }, { orderId: orderNum }] });
      if (exists) return;
      const price = Number(order.totalAmount) || Number(String(order.price || '').replace(/[^0-9.-]/g, '')) || 0;
      await ClientInvoice.create({
        invoiceNo,
        orderId: orderNum,
        clientName: order.agent || 'Client',
        address: order.address || '',
        type: order.type || 'Installation',
        orderDate: order.orderDate || new Date().toISOString().split('T')[0],
        dueDate: order.dueDate || 'Standard',
        subtotal: Number(order.subtotal) || price,
        taxAmount: Number(order.taxAmount) || 0,
        discountAmount: Number(order.discountAmount) || 0,
        price,
        payment: order.paymentStatus === 'Paid' ? 'Paid' : 'Unpaid',
        paymentMethod: order.paymentMethod || '',
        lineItems: orderLineItems(order, price, orderNum),
      });
    } catch {
      // Non-blocking sync so order placement never fails
    }
  }

  /**
   * Staff record a manual payment (ACH / Check / Cash / Other) against an unpaid invoice. Partial payments are kept in
   * `payments`; the invoice turns Paid once the balance reaches zero. An amount above the balance is refused.
   */
  static async recordPayment(id: string, body: any, user?: any) {
    const input = parseRecordPayment(body);
    const doc = await findClientInvoiceOrThrow(id);
    if (!['Unpaid', 'Failed'].includes(String(doc.payment))) throw new AppError('This invoice has no unpaid balance.', 400);

    const { balanceDue } = invoiceBalance(doc);
    const amount = Number(input.amount.toFixed(2));
    if (amount > balanceDue + 0.001) throw new AppError(`Payment exceeds the balance due ($${balanceDue.toFixed(2)}).`, 400);

    const remaining = Number((balanceDue - amount).toFixed(2));
    const entry = {
      id: `pay-${Date.now()}`,
      amount,
      method: input.method,
      reference: input.reference,
      date: input.date || new Date().toISOString().split('T')[0],
      recordedBy: user?.name || 'Staff',
      recordedAt: new Date().toISOString(),
    };
    const set: Record<string, unknown> = { paymentMethod: entry.method, paymentDate: entry.date, paymentReference: entry.reference };
    if (remaining <= 0) set.payment = 'Paid';
    // Only applies if nobody else recorded a payment meanwhile (stops a double submit from over-paying).
    const res = await ClientInvoice.updateOne(
      { _id: doc._id, payment: { $in: ['Unpaid', 'Failed'] }, payments: { $size: (doc.payments || []).length } },
      { $push: { payments: entry }, $set: set }
    );
    if (!res.matchedCount) throw new AppError('This invoice was just updated. Reload it and try again.', 409);

    if (remaining <= 0 && doc.orderId) {
      await Order.updateOne({ orderNumber: doc.orderId }, { $set: { paymentStatus: 'Paid' } }).catch(() => {});
      await Order.updateOne({ orderNumber: doc.orderId, paymentOverride: { $exists: true } }, { $push: { noteLog: historyEntry(`Payment posted after the override: invoice ${doc.invoiceNo} paid in full (${entry.method}).`, user) } }).catch(() => {});
    }

    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: remaining <= 0 ? `Invoice Paid (${doc.invoiceNo})` : `Partial Payment (${doc.invoiceNo})`,
      message: `Payment of $${amount.toFixed(2)} via ${entry.method}${entry.reference ? ` (${entry.reference})` : ''} recorded for ${doc.clientName}.${remaining > 0 ? ` Balance due $${remaining.toFixed(2)}.` : ''}`,
      type: 'order',
      referenceId: doc.invoiceNo,
    });

    const fresh = await ClientInvoice.findById(doc._id).lean();
    return formatWithOrder(fresh);
  }

  static async refundInvoice(id: string, payload: { type: 'full' | 'partial'; amount: number; reason?: string }) {
    const doc = await findClientInvoiceOrThrow(id);
    const total = Number(doc.price) || 0;
    const prevRefunded = (doc.refunds || []).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const remaining = Math.max(0, Number((total - prevRefunded).toFixed(2)));

    const requested = payload.type === 'full' ? (remaining > 0 ? remaining : total) : Number(payload.amount) || 0;
    if (requested <= 0) throw new AppError('Refund amount must be positive.', 400);
    if (remaining > 0 && requested > remaining + 0.01) {
      throw new AppError(`Refund exceeds remaining balance ($${remaining.toFixed(2)}).`, 400);
    }

    const entry = {
      id: `ref-${Date.now()}`,
      type: payload.type || 'partial',
      amount: Number(requested.toFixed(2)),
      reason: String(payload.reason || 'Invoice refund').trim(),
      createdAt: new Date().toISOString().split('T')[0],
    };
    doc.refunds.push(entry);

    const newTotalRefunded = prevRefunded + entry.amount;
    doc.payment = newTotalRefunded >= total && total > 0 ? 'Refunded' : 'Partially Refunded';
    await doc.save();

    if (doc.orderId) {
      await Order.updateOne(
        { orderNumber: doc.orderId },
        { $set: { paymentStatus: doc.payment, refunds: doc.refunds } }
      ).catch(() => {});
    }

    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: `Refund Issued (${doc.invoiceNo})`,
      message: `${doc.payment} — $${entry.amount.toFixed(2)} (${entry.reason})`,
      type: 'order',
      referenceId: doc.invoiceNo,
    });

    return formatWithOrder(doc.toObject());
  }

  static async generatePdf(id: string, user?: any): Promise<{ filename: string; buffer: Buffer }> {
    const doc = await findClientInvoiceOrThrow(id);
    await assertInvoiceVisible(doc, user);
    const inv: IClientInvoiceDocument = doc;
    const breakdown = invoiceBreakdown(inv, (await ordersForInvoices([inv])).get(String(inv.orderId)) || null);

    const opt = await loadInvoiceOptions();
    const [company, billTo] = await Promise.all([loadInvoiceCompany(opt), loadBillTo(inv)]);
    const issued = inv.sentAt || inv.createdAt; // Invoice Later invoices count from the day they were emailed
    const issuedAt = new Date(issued as any);
    const terms =
      opt.termsDays === null ? '' : opt.termsDays === 0 ? 'Due upon receipt' : `Net ${opt.termsDays} (due ${formatUsDate(new Date(issuedAt.getTime() + opt.termsDays * 86400000))})`;
    // Tax / card fee wording the Sign Company chose in Settings > Invoicing.
    const feeLabel = (l: string) => (l === 'Tax' && opt.taxLabel ? opt.taxLabel : l === 'Card processing fee' && opt.ccLabel ? opt.ccLabel : l);
    const buffer = await buildClientInvoicePdf({
      company,
      invoiceNo: inv.invoiceNo,
      issued: formatUsDate(issued),
      status: `${inv.payment}${inv.paymentMethod ? ` (${inv.paymentMethod})` : ''}`,
      billTo: billTo.lines,
      agent: billTo.agent,
      orderDate: formatUsDate(inv.orderDate, { dayFirst: true }),
      dueDate: formatUsDate(inv.dueDate),
      type: inv.type,
      code: inv.orderId || inv.invoiceNo,
      address: inv.address || '',
      services: breakdown.lineItems.map((li) => ({ label: li.label, quantity: li.quantity, total: Number(li.total) })),
      fees: breakdown.feeLines.map((f) => ({ ...f, label: feeLabel(f.label) })),
      total: Number(inv.price),
      payments: (inv.payments || []).map((p) => ({ label: `${formatUsDate(p.date)} ${p.method}${p.reference ? ` (${p.reference})` : ''}`, amount: Number(p.amount) })),
      refunds: (inv.refunds || []).map((r) => ({ label: `${usDatesInText(r.createdAt)} ${r.type}${r.reason ? ` - ${r.reason}` : ''}`, amount: Number(r.amount) })),
      balanceDue: invoiceBalance(inv).balanceDue,
      terms,
      extraInfo: opt.extraInfo,
      memo: opt.memo,
    });
    return { filename: `${inv.invoiceNo.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`, buffer };
  }
}

