import { ClientInvoice } from './invoice.model';
import { ClientInvoiceService } from './clientInvoice.service';
import { getInvoicingPrefs } from './invoice.schedule';
import { appointmentStart, hoursUntil } from '../order/order.appointment';
import { formatUsDate } from '../../utils/formatUsDate';

/**
 * Settings > Invoicing > "Charge for Reschedules": when a customer moves an order less than the set number of hours before its appointment, the
 * reschedule fee goes on their invoice (added to the order's open invoice, or a new invoice when that one is already paid).
 * Call it BEFORE the order's date changes. Never throws (bookkeeping must not block the reschedule).
 */
export async function chargeClientRescheduleFee(order: any, now = new Date(), prefs?: Awaited<ReturnType<typeof getInvoicingPrefs>>) {
  try {
    const { configured, reschedule } = prefs || (await getInvoicingPrefs());
    if (!configured || !reschedule.charge || !reschedule.hours || !reschedule.fee) return;
    const start = await appointmentStart(order);
    if (!start || hoursUntil(start, now) >= reschedule.hours) return;

    const fee = reschedule.fee;
    const label = `Late reschedule fee (less than ${reschedule.hours}h notice, ${formatUsDate(now)})`;
    const orderId = String(order.orderNumber);
    const open = await ClientInvoice.findOneAndUpdate(
      { orderId, payment: 'Unpaid' },
      { $push: { lineItems: { label, quantity: 1, unitPrice: fee, total: fee } }, $inc: { price: fee, subtotal: fee } },
      { sort: { createdAt: 1 } }
    );
    if (open) return;
    await ClientInvoiceService.createInvoice({
      orderId,
      clientName: order.agent || 'Client',
      address: order.address || '',
      type: order.type || 'Installation',
      price: fee,
      subtotal: fee,
      paymentMethod: order.paymentMethod || '',
      lineItems: [{ label, quantity: 1, unitPrice: fee, total: fee }],
    });
  } catch {
    // The fee is bookkeeping and must never block the reschedule.
  }
}
