import assert from 'node:assert';
import { addBusinessDays, assertPrintTurnaround, weekdayOf } from '../modules/order/order.businessDays';
import { AppSetting } from '../modules/ops/ops.model';

// Offline check of the weekday lookup behind Business Days (no database).
assert.equal(weekdayOf('2026-12-05'), 'saturday');
assert.equal(weekdayOf('2026-12-06'), 'sunday');
assert.equal(weekdayOf('2026-12-07'), 'monday');
for (const v of ['Rush', 'ASAP', 'Standard', '', undefined, '12/05/2026']) assert.equal(weekdayOf(v), '');
// Print lead time: ordered Fri 12/18 with 5 business days (weekends closed) = Fri 12/25; with every day open = Wed 12/23.
const weekend = ['saturday', 'sunday'];
assert.equal(addBusinessDays(new Date('2026-12-18T15:00:00Z'), 5, weekend), '2026-12-25');
assert.equal(addBusinessDays(new Date('2026-12-18T15:00:00Z'), 5, []), '2026-12-23');
assert.equal(addBusinessDays(new Date('2026-12-19T15:00:00Z'), 1, weekend), '2026-12-21');

// Print turnaround rules (settings stubbed, no database): 5-day lead time set.
(AppSetting as any).findOne = ({ key }: any) => ({ lean: async () => (key === 'print_lead_time' ? { value: { days: 5 } } : null) });
const bad = async (payload: any, printJob: boolean, re: RegExp) => assert.rejects(assertPrintTurnaround(payload, printJob), re);
(async () => {
  const ack = { printLeadAck: true };
  await bad({ dueDate: 'Rush', specifications: ack }, false, /Rush and ASAP/); // install with a designed rider
  await bad({ dueDate: 'ASAP', specifications: ack }, false, /Rush and ASAP/);
  await bad({ dueDate: 'standard', rushFee: 25, specifications: ack }, false, /Rush and ASAP/);
  await assert.doesNotReject(assertPrintTurnaround({ dueDate: 'ASAP', specifications: ack }, true)); // stand-alone print job may be ASAP
  await bad({ dueDate: '2026-12-30', specifications: {} }, true, /confirm/); // not confirmed
  await assert.doesNotReject(assertPrintTurnaround({ dueDate: '2026-12-30', specifications: ack }, false));
  await assert.doesNotReject(assertPrintTurnaround({ dueDate: 'Rush', rushFee: 25, specifications: ack }, true)); // print job may be Rush
  (AppSetting as any).findOne = ({ key }: any) => ({ lean: async () => (key === 'print_lead_time' ? { value: { days: 5, rushEnabled: false } } : null) });
  await bad({ dueDate: 'Rush', rushFee: 25, specifications: ack }, true, /Rush is not offered/); // sign company switched Rush off
  console.log('business days OK');
})();
