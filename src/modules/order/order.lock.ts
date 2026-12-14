import { AppError } from '../../utils/apiError';

const LOCKED_STATUSES = ['Installed', 'Completed'];

/**
 * Installed and Completed orders are history: the Sign Company can no longer change their address, technician or due date.
 * An Admin (including an Admin acting as the Sign company, `viaAdmin`) still can.
 */
export function assertSignCompanyCanEdit(order: { status?: string }, actor: any, viaAdmin: unknown, what: 'address' | 'technician' | 'due date') {
  if (actor?.role !== 'Sign company' || viaAdmin) return;
  if (LOCKED_STATUSES.includes(String(order.status))) {
    throw new AppError(`This order is ${order.status}, so its ${what} can no longer be changed.`, 409);
  }
}

const OUTSTANDING = ['Unpaid', 'Failed', 'Pending'];

/**
 * An order cannot be scheduled (a technician assigned) while its payment is outstanding, unless the Sign Company
 * chooses Invoice Later, which switches the order to invoice billing so the payment is posted under Invoices afterwards.
 */
export function requirePaymentOrInvoiceLater(order: any, invoiceLater: unknown) {
  if (!OUTSTANDING.includes(String(order.paymentStatus))) return;
  if (String(order.paymentMethod).toLowerCase() === 'invoice') return;
  if (invoiceLater !== true) {
    throw new AppError('This order has not been paid. Take the payment first, or choose Invoice Later to schedule it without payment.', 409);
  }
  order.paymentMethod = 'invoice';
}
