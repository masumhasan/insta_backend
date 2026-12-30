import { ClientInvoice } from './invoice.model';
import { ClientInvoiceService } from './clientInvoice.service';
import { invoiceBalance } from './clientInvoice.payments';
import { Kind, dueOnFor, getInvoicingPrefs, isInvoicePlan, kindOf, latestSlot, localDay, reminderDue } from './invoice.schedule';
import { Order } from '../order/order.model';
import { User } from '../auth/user.model';
import { AppSetting } from '../ops/ops.model';
import { getReschedulePolicy } from '../order/order.reschedulePolicy';
import { invoiceMailConfigured, sendInvoiceMail } from '../../config/mailer';
import { formatUsDate } from '../../utils/formatUsDate';
import { brandName } from '../tenant/brand';

/**
 * Invoice Later emails, run by the daily cron (`GET /invoices/email/run`):
 *  1. Delivery: on each invoice day (Tuesdays / the 1st / the saved custom dates) the unpaid Invoice Later invoices of jobs completed at least
 *     "Invoice Delivery Window" days ago are emailed, one email per invoice or one email per customer (Invoicing Preference), with the PDF attached.
 *  2. Reminders: emailed, unpaid invoices get the Before / After Due Date reminders from the Reminder Schedule.
 * Only jobs completed after the first run are billed, so switching this on never mails old history. Nothing runs until the invoice mailbox is set.
 */
const STATE_KEY = 'invoice_email_state';
type State = { enabledAt: string; done: string[] };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
const money = (n: number) => `$${(Number(n) || 0).toFixed(2)}`;
const page = (brand: string, title: string, body: string) =>
  `<div style="font-family:Arial,sans-serif;padding:20px;color:#333"><h2 style="color:#0988dd">${esc(title)}</h2>${body}<p style="color:#888;font-size:12px">${esc(brand)} Sign Tracker. Reply to this email if you have a question about an invoice.</p></div>`;
const table = (rows: { invoiceNo: string; address: string; type: string; due: string; balance: number }[]) =>
  `<table style="border-collapse:collapse;width:100%;font-size:14px"><tr style="text-align:left;background:#f0f7ff"><th style="padding:6px">Invoice</th><th>Job</th><th>Due</th><th style="text-align:right">Balance</th></tr>${rows
    .map((r) => `<tr><td style="padding:6px;border-top:1px solid #eee">${esc(r.invoiceNo)}</td><td style="border-top:1px solid #eee">${esc(r.type)}${r.address ? `, ${esc(r.address)}` : ''}</td><td style="border-top:1px solid #eee">${esc(r.due)}</td><td style="text-align:right;border-top:1px solid #eee">${money(r.balance)}</td></tr>`)
    .join('')}</table>`;

const row = (inv: any) => ({ invoiceNo: inv.invoiceNo, address: inv.address, type: inv.type, due: formatUsDate(inv.dueOn), balance: invoiceBalance(inv).balanceDue });
const pdfOf = async (inv: any) => {
  const { filename, buffer } = await ClientInvoiceService.generatePdf(String(inv._id));
  return { filename, content: buffer };
};

async function loadState(): Promise<State | null> {
  const v: any = ((await AppSetting.findOne({ key: STATE_KEY }).lean()) as any)?.value;
  return v?.enabledAt ? { enabledAt: String(v.enabledAt), done: Array.isArray(v.done) ? v.done : [] } : null;
}
const saveState = (s: State) =>
  AppSetting.updateOne({ key: STATE_KEY }, { $set: { value: { enabledAt: s.enabledAt, done: s.done.slice(-60) }, updatedBy: 'invoice-email-job' } }, { upsert: true });

/** Claims the invoice (so two runs never send it twice), emails it, and gives the claim back if the email fails. */
async function sendGroup(user: any, claimed: any[], single: boolean, now: Date) {
  const batches = single ? [claimed] : claimed.map((c) => [c]);
  let sent = 0;
  const brand = await brandName();
  for (const batch of batches) {
    const ok = await sendInvoiceMail({
      to: user.email,
      subject: single && batch.length > 1 ? `Your ${brand} invoices (${batch.length})` : `Invoice ${batch[0].invoiceNo}`,
      html: page(
        brand,
        batch.length > 1 ? 'Your invoices' : `Invoice ${batch[0].invoiceNo}`,
        `<p>Hi ${esc(user.name)}, ${batch.length > 1 ? 'these invoices are' : 'this invoice is'} ready. The PDF is attached.</p>${table(batch.map(row))}<p><b>Total due: ${money(batch.reduce((n, i) => n + invoiceBalance(i).balanceDue, 0))}</b></p>`
      ),
      attachments: await Promise.all(batch.map(pdfOf)),
    });
    if (ok) sent += batch.length;
    else await ClientInvoice.updateMany({ _id: { $in: batch.map((i) => i._id) } }, { $set: { sentAt: '', sentTo: '', dueOn: '' } });
  }
  return sent;
}

/** Emails the ready Invoice Later invoices of every customer of one kind (agents / companies). */
async function deliverKind(kind: Kind, prefs: Awaited<ReturnType<typeof getInvoicingPrefs>>, enabledAt: Date, now: Date) {
  const cutoff = new Date(now.getTime() - prefs.windowDays[kind] * 864e5);
  const orders: any[] = await Order.find({ paymentMethod: 'invoice', agentId: { $nin: [null, ''] }, completedAt: { $gte: enabledAt, $lte: cutoff } }).select('orderNumber agentId').lean();
  if (!orders.length) return 0;
  const owner = new Map(orders.map((o) => [String(o.orderNumber), String(o.agentId)]));
  const invoices: any[] = await ClientInvoice.find({ orderId: { $in: [...owner.keys()] }, payment: 'Unpaid', sentAt: '' }).lean();
  const users = new Map((await User.find({ _id: { $in: [...new Set(owner.values())] } }).select('name email role').lean()).map((u: any) => [String(u._id), u]));
  const today = now.toISOString().slice(0, 10);
  const byUser = new Map<string, any[]>();
  for (const inv of invoices) {
    const uid = owner.get(String(inv.orderId)) || '';
    const u: any = users.get(uid);
    if (!u?.email || kindOf(u.role) !== kind) continue;
    byUser.set(uid, [...(byUser.get(uid) || []), inv]);
  }
  let sent = 0;
  for (const [uid, list] of byUser) {
    const user: any = users.get(uid);
    const claimed: any[] = [];
    for (const inv of list) {
      const won = await ClientInvoice.findOneAndUpdate({ _id: inv._id, sentAt: '' }, { $set: { sentAt: now.toISOString(), sentTo: user.email, dueOn: dueOnFor(today, prefs.termsDays), clientEmail: user.email } }, { new: true });
      if (won) claimed.push(won);
    }
    if (claimed.length) sent += await sendGroup(user, claimed, prefs.preference[kind] === 'always_single', now);
  }
  return sent;
}

export async function sendReminders(prefs: Awaited<ReturnType<typeof getInvoicingPrefs>>, now: Date, today: string) {
  const open: any[] = await ClientInvoice.find({ payment: 'Unpaid', sentAt: { $ne: '' }, dueOn: { $ne: '' } }).lean();
  const kinds = new Map<string, Kind>();
  let sent = 0;
  for (const inv of open) {
    if (!kinds.has(inv.sentTo)) kinds.set(inv.sentTo, kindOf(String(((await User.findOne({ email: inv.sentTo }).select('role').lean()) as any)?.role || '')));
    const kind = kinds.get(inv.sentTo) as Kind;
    const which = reminderDue(inv, prefs.before[kind], prefs.after[kind], today);
    if (!which) continue;
    const balance = invoiceBalance(inv).balanceDue;
    const ok = await sendInvoiceMail({
      to: inv.sentTo,
      subject: which === 'before' ? `Reminder: invoice ${inv.invoiceNo} is due ${formatUsDate(inv.dueOn)}` : `Overdue: invoice ${inv.invoiceNo} was due ${formatUsDate(inv.dueOn)}`,
      html: page(await brandName(), which === 'before' ? 'Payment reminder' : 'Invoice overdue', `<p>${which === 'before' ? 'This invoice is not paid yet and is due soon.' : 'This invoice is past its due date and is still unpaid.'} The PDF is attached.</p>${table([row(inv)])}<p><b>Balance due: ${money(balance)}</b></p>`),
      attachments: [await pdfOf(inv)],
    });
    if (ok) {
      await ClientInvoice.updateOne({ _id: inv._id }, { $set: { lastReminderAt: now.toISOString() }, $inc: { remindersSent: 1 } });
      sent++;
    }
  }
  return sent;
}

export async function runInvoiceEmails(now = new Date()) {
  if (!invoiceMailConfigured()) return { skipped: 'The invoice mailbox is not set (INCOICE_EMAIL / INCOICE_EMAIL_APP_PASSWORD).' };
  const prefs = await getInvoicingPrefs();
  if (!prefs.configured) return { skipped: 'Settings > Invoicing has not been saved yet.' };
  const { timezone } = await getReschedulePolicy();
  const kinds = (['agent', 'company'] as Kind[]).filter((k) => isInvoicePlan(prefs.plan[k]));
  const slots = kinds.map((k) => ({ kind: k, slot: latestSlot(prefs.plan[k], prefs.dates[k], now, timezone) }));

  let state = await loadState();
  if (!state) {
    // First run: remember the starting point and treat today's invoice day as already handled, so old jobs are never billed.
    state = { enabledAt: now.toISOString(), done: slots.filter((s) => s.slot).map((s) => `${s.kind}:${s.slot!.key}`) };
    await saveState(state);
    return { initialized: true, delivered: 0, reminders: 0 };
  }

  let delivered = 0;
  for (const { kind, slot } of slots) {
    const key = slot && `${kind}:${slot.key}`;
    if (!key || state.done.includes(key)) continue;
    delivered += await deliverKind(kind, prefs, new Date(state.enabledAt), now);
    state.done.push(key);
    await saveState(state);
  }
  const reminders = await sendReminders(prefs, now, localDay(now, timezone));
  return { delivered, reminders };
}

/** Emails one customer's ready invoices right now (used by the check script; ignores the invoice day and the start date). */
export async function deliverToCustomer(userId: string, now = new Date()) {
  const prefs = await getInvoicingPrefs();
  const user: any = await User.findById(userId).select('name email role').lean();
  if (!user?.email) return 0;
  const kind = kindOf(user.role);
  const orders: any[] = await Order.find({ paymentMethod: 'invoice', agentId: userId }).select('orderNumber').lean();
  const claimed: any[] = [];
  for (const inv of await ClientInvoice.find({ orderId: { $in: orders.map((o) => String(o.orderNumber)) }, payment: 'Unpaid', sentAt: '' }).lean()) {
    const won = await ClientInvoice.findOneAndUpdate({ _id: inv._id, sentAt: '' }, { $set: { sentAt: now.toISOString(), sentTo: user.email, dueOn: dueOnFor(now.toISOString().slice(0, 10), prefs.termsDays), clientEmail: user.email } }, { new: true });
    if (won) claimed.push(won);
  }
  return claimed.length ? sendGroup(user, claimed, prefs.preference[kind] === 'always_single', now) : 0;
}
