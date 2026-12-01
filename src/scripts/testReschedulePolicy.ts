import assert from 'node:assert';
import { rescheduleClosed, rescheduleClosesAt } from '../modules/order/order.reschedulePolicy';

// Offline check of the sign company's reschedule cut-off (no database).
const on = { enabled: true, cutoffTime: '17:00', timezone: 'America/New_York' };
// 2026-11-21 install: closes 17:00 EST (UTC-5) on 2026-11-20 = 22:00 UTC.
assert.equal(rescheduleClosesAt('2026-11-21', on)?.toISOString(), '2026-11-20T22:00:00.000Z');
assert.equal(rescheduleClosed('2026-11-21', on, new Date('2026-11-20T21:59:00Z')), false);
assert.equal(rescheduleClosed('2026-11-21', on, new Date('2026-11-20T22:00:00Z')), true);
// Summer time (EDT, UTC-4): 2026-07-10 install closes 21:00 UTC on 2026-07-09.
assert.equal(rescheduleClosesAt('2026-07-10', on)?.toISOString(), '2026-07-09T21:00:00.000Z');
assert.equal(rescheduleClosed('2026-11-21', { ...on, enabled: false }, new Date('2030-01-01T00:00:00Z')), false);
assert.equal(rescheduleClosed('Standard', on, new Date('2030-01-01T00:00:00Z')), false);
console.log('reschedule policy OK');
