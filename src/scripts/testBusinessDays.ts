import assert from 'node:assert';
import { weekdayOf } from '../modules/order/order.businessDays';

// Offline check of the weekday lookup behind Business Days (no database).
assert.equal(weekdayOf('2026-12-05'), 'saturday');
assert.equal(weekdayOf('2026-12-06'), 'sunday');
assert.equal(weekdayOf('2026-12-07'), 'monday');
for (const v of ['Rush', 'ASAP', 'Standard', '', undefined, '12/05/2026']) assert.equal(weekdayOf(v), '');
console.log('business days OK');
