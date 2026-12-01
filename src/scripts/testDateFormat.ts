import assert from 'node:assert/strict';
import { formatUsDate, usDatesInText } from '../utils/formatUsDate';

assert.equal(formatUsDate('2026-12-01'), '12/01/2026'); // date-only: no timezone shift
assert.equal(formatUsDate('2026-03-05'), '03/05/2026'); // padding
assert.equal(formatUsDate('2026-3-5'), '03/05/2026');
assert.equal(formatUsDate('2026-07-04T12:00:00Z'), '07/04/2026'); // ISO timestamp (midday: safe in any zone)
assert.equal(formatUsDate(new Date(2026, 0, 9, 12)), '01/09/2026'); // Date object
assert.equal(formatUsDate(new Date(2026, 0, 9, 12).getTime()), '01/09/2026'); // epoch ms
assert.equal(formatUsDate('25/12/2026', { dayFirst: true }), '12/25/2026'); // en-GB orderDate
assert.equal(formatUsDate('01/02/2026', { dayFirst: true }), '02/01/2026');
assert.equal(formatUsDate(null), '');
assert.equal(formatUsDate(undefined), '');
assert.equal(formatUsDate(''), '');
assert.equal(formatUsDate('Rush'), 'Rush'); // not a date: unchanged
assert.equal(formatUsDate(new Date('nope')), 'Invalid Date');
assert.equal(usDatesInText('2026-03-05 to Nov 6, 2026'), '03/05/2026 to 11/06/2026');
console.log('testDateFormat: all checks passed');
