import assert from 'node:assert';
import { addBusinessDays, weekdayOf } from '../modules/order/order.businessDays';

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
console.log('business days OK');
