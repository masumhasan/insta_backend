import assert from 'assert';
import { invoicePeriod } from '../modules/ops/ops.fieldSettings';

// Wed 2026-12-23, Sat 2026-12-12, Tue 2026-12-01
assert.deepStrictEqual(invoicePeriod('weekly', new Date(2026, 11, 23)), { start: '2026-12-21', end: '2026-12-27' });
assert.deepStrictEqual(invoicePeriod('weekly', new Date(2026, 11, 27)), { start: '2026-12-21', end: '2026-12-27' });
assert.deepStrictEqual(invoicePeriod('biweekly', new Date(2026, 11, 12)), { start: '2026-12-01', end: '2026-12-15' });
assert.deepStrictEqual(invoicePeriod('biweekly', new Date(2026, 11, 23)), { start: '2026-12-16', end: '2026-12-31' });
assert.deepStrictEqual(invoicePeriod('monthly', new Date(2026, 11, 23)), { start: '2026-12-01', end: '2026-12-31' });
assert.deepStrictEqual(invoicePeriod('custom', new Date(2026, 1, 10)), { start: '2026-02-01', end: '2026-02-28' });
console.log('field settings OK');
