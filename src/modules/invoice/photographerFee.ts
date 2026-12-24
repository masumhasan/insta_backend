import { User } from '../auth/user.model';
import { TechnicianInvoice } from './invoice.model';
import { recalculateTechTotals } from './technicianInvoice.service';
import { openInvoiceFor } from './technicianPayout.service';
import { getPhotographerSettings } from '../ops/ops.fieldSettings';
import { appointmentStart, hoursUntil } from '../order/order.appointment';
import { formatUsDate } from '../../utils/formatUsDate';

/**
 * Settings > Photographer > Rescheduling and Cancellation: when a Media Services appointment is cancelled or moved less than the
 * set number of hours before it starts, the assigned photographer is paid that fee as a custom fee on their invoice.
 * Call it BEFORE the order's date changes. Never throws (non-blocking) and books each order's fee once per kind.
 */
export async function chargePhotographerFee(order: any, kind: 'cancel' | 'reschedule', now = new Date()) {
  try {
    if (order?.type !== 'Media Services' || !(order.installerId || order.installerEmail)) return;
    const s = await getPhotographerSettings();
    const fee = kind === 'cancel' ? s.cancellationFee : s.rescheduleFee;
    const windowHours = kind === 'cancel' ? s.cancellationWindow : s.rescheduleWindow;
    if (!fee || !windowHours) return;
    const start = await appointmentStart(order);
    if (!start || hoursUntil(start, now) >= windowHours) return;

    const tech: any = /^[0-9a-fA-F]{24}$/.test(String(order.installerId || ''))
      ? await User.findById(order.installerId).select('name email role').lean()
      : await User.findOne({ email: String(order.installerEmail).toLowerCase() }).select('name email role').lean();
    if (tech?.role !== 'Photographer') return;

    const id = `fee-${kind}-${order.orderNumber}`;
    if (await TechnicianInvoice.exists({ 'appointmentList.id': id })) return;
    const invoice = await openInvoiceFor(tech, now);
    invoice.appointmentList.push({
      id,
      orderId: String(order.orderNumber),
      address: order.address || '-',
      date: now.toISOString().slice(0, 10),
      dateTimeLabel: formatUsDate(now),
      aboveGroundSqFt: 0,
      belowGroundSqFt: 0,
      services: [],
      customFees: [{ id, amount: fee, reason: `${kind === 'cancel' ? 'Late cancellation' : 'Late reschedule'} fee (less than ${windowHours}h notice), order ${order.orderNumber}` }],
      mileageFee: 0,
    } as any);
    recalculateTechTotals(invoice);
    await invoice.save();
  } catch {
    // The fee is bookkeeping and must never block the cancel or reschedule.
  }
}
