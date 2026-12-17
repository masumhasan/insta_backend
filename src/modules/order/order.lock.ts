import { AppError } from '../../utils/apiError';

/** Installed and Completed orders are history; Cancelled orders are closed. */
const LOCKED_STATUSES = ['Installed', 'Completed', 'Cancelled'];

/**
 * Installed, Completed and Cancelled orders: the Sign Company can no longer change their address, technician or due date.
 * An Admin (including an Admin acting as the Sign company, `viaAdmin`) still can.
 */
export function assertSignCompanyCanEdit(order: { status?: string }, actor: any, viaAdmin: unknown, what: 'address' | 'technician' | 'due date') {
  if (actor?.role !== 'Sign company' || viaAdmin) return;
  if (LOCKED_STATUSES.includes(String(order.status))) {
    throw new AppError(`This order is ${order.status}, so its ${what} can no longer be changed.`, 409);
  }
}

const OUTSTANDING = ['Unpaid', 'Failed', 'Pending'];

/** On Hold / Waiting on Payment with the money still outstanding (and no Invoice Later override). */
export const isOnPaymentHold = (order: any) =>
  /^(on hold|waiting on payment)$/i.test(String(order?.status || '')) && OUTSTANDING.includes(String(order?.paymentStatus)) && String(order?.paymentMethod).toLowerCase() !== 'invoice';

/** The checklist and the job photos stay locked while the order is on a payment hold. */
export function assertNotOnPaymentHold(order: any) {
  if (isOnPaymentHold(order)) throw new AppError('This order is On Hold until it is paid or set to Invoice Later, so its checklist and photos are locked.', 409);
}

/** One line in the order's internal history (noteLog), e.g. the payment override and the payment posted afterwards. */
export const historyEntry = (text: string, actor?: any) => ({
  id: `note-${Date.now()}`,
  text,
  status: 'Payment',
  mentions: [],
  author: actor?.name || 'Staff',
  authorId: String(actor?._id || ''),
  createdAt: new Date(),
});

/**
 * An order cannot be scheduled (a technician assigned) while its payment is outstanding, unless the Sign Company
 * overrides with Invoice Later: the order becomes an invoice order (payment stays Unpaid, so it is posted under Invoices
 * afterwards), and who approved it and when is kept on the order and in its history.
 */
export function requirePaymentOrInvoiceLater(order: any, invoiceLater: unknown, actor?: any) {
  if (!OUTSTANDING.includes(String(order.paymentStatus))) return;
  if (String(order.paymentMethod).toLowerCase() === 'invoice') return;
  if (invoiceLater !== true) {
    throw new AppError('This order has not been paid. Take the payment first, or choose Invoice Later to schedule it without payment.', 409);
  }
  const at = new Date();
  order.paymentMethod = 'invoice';
  order.paymentOverride = { by: actor?.name || 'Staff', byId: String(actor?._id || ''), role: actor?.role || '', at };
  order.noteLog = [
    ...(order.noteLog || []),
    historyEntry(`Payment override approved by ${actor?.name || 'Staff'}${actor?.role ? ` (${actor.role})` : ''} on ${at.toISOString()}: scheduled without payment as Invoice Later. Payment status stays Unpaid until it is posted under Invoices.`, actor),
  ];
}

/** Records the payment that later settles an overridden order (a no-op for orders that were never overridden). */
export const paymentPostedNote = (order: any, how: string, actor?: any) => {
  if (!order?.paymentOverride) return;
  order.noteLog = [...(order.noteLog || []), historyEntry(`Payment posted after the override: ${how}.`, actor)];
};
