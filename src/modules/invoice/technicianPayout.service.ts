import { ServiceItem } from '../catalog/service.model';
import { User } from '../auth/user.model';
import { TechnicianInvoice } from './invoice.model';
import { recalculateTechTotals } from './technicianInvoice.service';
import { Counter, nextSequence } from '../inventory/counter.model';
import { formatUsDate } from '../../utils/formatUsDate';

/**
 * Technician Charge (Settings): what an installer is paid per service. Each rate is an `installer_charge` catalog item
 * whose `options.serviceKey` is `type:<order type>` (a whole job: Sign Install, Sign Removal, ...) or `addon:<add-on id>`.
 * When an installer completes a field step the order is added to that installer's open invoice for the month
 * (one appointment per order); staff can still override any line on the technician invoice.
 */
export const RATE_TYPE = 'installer_charge';
const money = (n: number) => Number(n.toFixed(2));
const idOf = (v: any) => String(v?.id ?? v?._id ?? v ?? '').trim();
const isoDay = (d: Date) => d.toISOString().split('T')[0];

/** Payout lines for one order from the configured rates. A job with no rate set still gets a $0 line to be filled in. */
export function payoutLines(order: any, rates: any[]) {
  const rateOf = (key: string) => rates.find((r) => r.options?.serviceKey === key);
  const specs = order.specifications || {};
  const posts = order.type === 'Installation' && Array.isArray(specs.postSetups) && specs.postSetups.length ? specs.postSetups.length : 1;
  const base = rateOf(`type:${order.type}`);
  const lines: any[] = [
    {
      id: `svc-${order.orderNumber}-base`,
      name: base?.name || order.type,
      category: 'base' as const,
      icon: 'wrench' as const,
      subtitle: base ? (posts > 1 ? `${posts} posts x $${Number(base.price).toFixed(2)}` : '') : 'No payout set in Settings > Technician Charge',
      payout: money((Number(base?.price) || 0) * posts),
      overrideAmount: null,
      overrideReason: '',
      enabled: true,
    },
  ];
  for (const a of Array.isArray(specs.addons) ? specs.addons : []) {
    const rate = rateOf(`addon:${idOf(a)}`);
    if (!rate) continue;
    lines.push({ id: `svc-${order.orderNumber}-addon-${idOf(a)}`, name: rate.name, category: 'addon', icon: 'wrench', subtitle: '', payout: money(Number(rate.price) || 0), overrideAmount: null, overrideReason: '', enabled: true });
  }
  return lines;
}

/** Next TECH-#### number, lifted above any existing one first so it never collides. */
async function nextInvoiceNumber() {
  const [top] = await TechnicianInvoice.aggregate([
    { $match: { invoiceNumber: /^TECH-\d+$/ } },
    { $project: { n: { $toInt: { $substrBytes: ['$invoiceNumber', 5, 20] } } } },
    { $group: { _id: null, max: { $max: '$n' } } },
  ]);
  await Counter.updateOne({ _id: 'technician-invoice' }, { $max: { seq: Math.max(10000, top?.max || 0) } }, { upsert: true });
  return `TECH-${await nextSequence('technician-invoice')}`;
}

/** Adds a completed field order to the installer's pending invoice for this month. Never throws (non-blocking). */
export async function recordTechnicianPayout(order: any, now = new Date()) {
  try {
    const orderNumber = String(order?.orderNumber || '');
    if (!orderNumber || !(order.installerId || order.installerEmail)) return;
    const tech: any = /^[0-9a-fA-F]{24}$/.test(String(order.installerId || ''))
      ? await User.findById(order.installerId).select('name email role').lean()
      : await User.findOne({ email: String(order.installerEmail).toLowerCase() }).select('name email role').lean();
    if (!tech || tech.role !== 'Installer') return;
    const apptId = `apt-${orderNumber}`;
    if (await TechnicianInvoice.exists({ 'appointmentList.id': apptId })) return;

    const rates = await ServiceItem.find({ type: RATE_TYPE, 'options.active': { $ne: false } }).lean();
    const appointment = {
      id: apptId,
      orderId: orderNumber,
      address: order.address || '-',
      date: isoDay(now),
      dateTimeLabel: `${formatUsDate(now)}, ${now.toLocaleTimeString('en-US')}`,
      aboveGroundSqFt: 0,
      belowGroundSqFt: 0,
      services: payoutLines(order, rates),
      customFees: [],
      mileageFee: 0,
    };
    const periodStart = isoDay(new Date(now.getFullYear(), now.getMonth(), 1));
    const periodEnd = isoDay(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    const invoice =
      (await TechnicianInvoice.findOne({ technicianEmail: tech.email, role: 'Installer', status: 'pending', periodStart, periodEnd })) ||
      new TechnicianInvoice({
        invoiceNumber: await nextInvoiceNumber(),
        technicianName: tech.name,
        technicianEmail: tech.email,
        role: 'Installer',
        dateRange: `${periodStart} - ${periodEnd}`,
        periodStart,
        periodEnd,
        appointmentList: [],
      });
    invoice.appointmentList.push(appointment as any);
    recalculateTechTotals(invoice);
    await invoice.save();
  } catch {
    // Payout bookkeeping must never block the field workflow.
  }
}
