// Run: npx ts-node src/scripts/testInvoiceEmail.ts
// Part 1 is offline: invoice days, due dates and reminder timing. Part 2 uses throwaway "guardtest" records in the real database and sends
// two real emails to the invoice mailbox itself (plus-addressed), then removes everything. It is skipped when the mailbox is not set.
import '../modules/tenant/script';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { config } from '../config/env';
import { connectDatabase } from '../config/database';
import { invoiceMailConfigured } from '../config/mailer';
import { User } from '../modules/auth/user.model';
import { Order } from '../modules/order/order.model';
import { ClientInvoice } from '../modules/invoice/invoice.model';
import { dueOnFor, kindOf, latestSlot, reminderDue } from '../modules/invoice/invoice.schedule';
import { deliverToCustomer, sendReminders } from '../modules/invoice/invoice.email';
import { chargeClientRescheduleFee } from '../modules/invoice/invoice.fees';

const TZ = 'America/New_York';
const at = (s: string) => new Date(s);

// --- offline ---
assert.equal(kindOf('Agent'), 'agent');
assert.equal(kindOf('Team Lead'), 'company');
// Wed 2026-12-30 17:00 UTC -> the latest Tuesday is 12-29 (weekly) and the 1st is Dec (monthly).
assert.equal(latestSlot('invoice_weekly', [], at('2026-12-30T17:00:00Z'), TZ)?.key, 'w:2026-12-29');
assert.equal(latestSlot('invoice_weekly', [], at('2026-12-29T01:00:00Z'), TZ)?.key, 'w:2026-12-22'); // still Monday evening in New York
assert.equal(latestSlot('invoice_monthly', [], at('2026-12-30T17:00:00Z'), TZ)?.key, 'm:2026-12');
const custom = ['Day 15 at 3:00 PM', 'Day 31 at 9:00 AM'];
assert.equal(latestSlot('invoice_monthly', custom, at('2026-12-15T20:30:00Z'), TZ)?.key, 'c:2026-12-15@3:00PM');
assert.equal(latestSlot('invoice_monthly', custom, at('2026-12-15T19:30:00Z'), TZ)?.key, 'c:2026-11-30@9:00AM'); // Nov has 30 days
assert.equal(latestSlot('invoice_monthly', [], at('2027-01-01T04:00:00Z'), TZ)?.key, 'm:2026-12'); // Jan 1 starts at 05:00 UTC in New York
assert.equal(dueOnFor('2026-12-29', 30), '2027-01-28');
const inv = (o: any) => ({ dueOn: '2027-01-10', sentAt: '2026-12-29T10:00:00Z', lastReminderAt: '', ...o });
assert.equal(reminderDue(inv({}), 7, 7, '2027-01-04'), null); // 6 days after sending
assert.equal(reminderDue(inv({}), 7, 7, '2027-01-05'), 'before');
assert.equal(reminderDue(inv({ lastReminderAt: '2027-01-05T10:00:00Z' }), 7, 7, '2027-01-09'), null);
assert.equal(reminderDue(inv({}), 0, 7, '2027-01-05'), null); // Off
assert.equal(reminderDue(inv({}), 7, 7, '2027-01-10'), null); // due today
assert.equal(reminderDue(inv({}), 7, 7, '2027-01-16'), null);
assert.equal(reminderDue(inv({}), 7, 7, '2027-01-17'), 'after');
assert.equal(reminderDue(inv({ lastReminderAt: '2027-01-12T10:00:00Z' }), 7, 7, '2027-01-17'), null); // after-due counts from the last reminder
assert.equal(reminderDue(inv({ lastReminderAt: '2027-01-12T10:00:00Z' }), 7, 7, '2027-01-19'), 'after');
console.log('offline checks passed');

// --- live ---
(async () => {
  if (!invoiceMailConfigured()) return console.log('live checks skipped: invoice mailbox not set');
  await connectDatabase();
  const [local, domain] = config.invoiceMail.email.split('@');
  const user: any = await User.create({ name: 'guardtest invoice', email: `${local}+guardtest@${domain}`, password: 'OldPass#1234', role: 'Agent' });
  const ids: any[] = [];
  try {
    const mk = async (n: string, extra: any = {}) => {
      const o: any = await Order.create({ orderNumber: `#GTI-${n}`, type: 'Installation', address: '9 Invoice Test Rd, Dallas, TX', agent: user.name, agentId: String(user._id), dueDate: 'Standard', status: 'Installed', paymentMethod: 'invoice', completedAt: new Date(), ...extra });
      const i: any = await ClientInvoice.create({ invoiceNo: `GTI-${n}`, orderId: o.orderNumber, clientName: user.name, price: 100, subtotal: 100, payment: 'Unpaid', paymentMethod: 'invoice' });
      ids.push(o._id, i._id);
      return { o, i };
    };
    const a = await mk('1');
    const sent = await deliverToCustomer(String(user._id));
    assert.equal(sent, 1, 'one invoice emailed');
    const after: any = await ClientInvoice.findById(a.i._id).lean();
    assert.ok(after.sentAt && after.dueOn && after.sentTo === user.email, 'invoice marked as sent with a due day');
    assert.equal(await deliverToCustomer(String(user._id)), 0, 'an emailed invoice is not sent twice');

    // A reminder: pretend it was sent 8 days ago and is due in 5 days.
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString();
    await ClientInvoice.updateOne({ _id: a.i._id }, { $set: { sentAt: day(-8), dueOn: day(5).slice(0, 10) } });
    const prefs: any = { before: { agent: 7, company: 7 }, after: { agent: 7, company: 7 } };
    assert.equal(await sendReminders(prefs, new Date(), new Date().toISOString().slice(0, 10)), 1, 'one reminder emailed');
    const rem: any = await ClientInvoice.findById(a.i._id).lean();
    assert.equal(rem.remindersSent, 1);
    assert.equal(await sendReminders(prefs, new Date(), new Date().toISOString().slice(0, 10)), 0, 'no second reminder the same day');

    // Reschedule fee: inside the window it is added to the open invoice; a paid invoice gets a new one.
    const rp: any = { configured: true, reschedule: { charge: true, hours: 24, fee: 25 } };
    const soon = new Date(Date.now() + 2 * 36e5);
    const b = await mk('2', { dueDate: soon.toISOString().slice(0, 10) });
    await chargeClientRescheduleFee(b.o, new Date(), { ...rp, reschedule: { ...rp.reschedule, hours: 100000 } });
    const withFee: any = await ClientInvoice.findById(b.i._id).lean();
    assert.equal(withFee.price, 125, 'fee added to the open invoice');
    assert.equal(withFee.lineItems.length, 1);
    await ClientInvoice.updateOne({ _id: b.i._id }, { $set: { payment: 'Paid' } });
    await chargeClientRescheduleFee(b.o, new Date(), { ...rp, reschedule: { ...rp.reschedule, hours: 100000 } });
    const extra: any[] = await ClientInvoice.find({ orderId: b.o.orderNumber, _id: { $ne: b.i._id } }).lean();
    assert.equal(extra.length, 1, 'a paid invoice gets a new fee invoice');
    assert.equal(extra[0].price, 25);
    ids.push(extra[0]._id);
    await chargeClientRescheduleFee(b.o, new Date(), { ...rp, reschedule: { ...rp.reschedule, hours: 1 } }); // far outside a 1 hour window: no new fee
    assert.equal(await ClientInvoice.countDocuments({ orderId: b.o.orderNumber }), 2, 'no fee outside the window');
    console.log('live checks passed (2 emails sent to the invoice mailbox)');
  } finally {
    await ClientInvoice.deleteMany({ $or: [{ _id: { $in: ids } }, { invoiceNo: /^GTI-/ }, { orderId: /^#GTI-/ }] });
    await Order.deleteMany({ orderNumber: /^#GTI-/ });
    await User.deleteOne({ _id: user._id });
    await mongoose.disconnect();
  }
})().catch((e) => { console.error(e); process.exit(1); });
