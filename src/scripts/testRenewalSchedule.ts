/**
 * Offline checks for the automatic Sign post renewal: due-date maths and the exactly-once decision.
 * No database, no Stripe. Run: npx ts-node src/scripts/testRenewalSchedule.ts
 */
import assert from 'node:assert/strict';
import { renewalStatusFor } from '../modules/inventory/inventory.renewal';
import { MAX_RENEWAL_ATTEMPTS, RETRY_AFTER_MS, renewalAction, renewalIdempotencyKey } from '../modules/payment/renewal.rules';

// Client example: covered 120 days, then $25 for another 90 days, until the sign is removed.
const post = { product: 'Sign Post', renewalCharge: 25, renewalStartDays: 120, renewalPeriodDays: 90 };
const due = (days: number, up = true) => renewalStatusFor(post, days, up);

assert.equal(due(120).renewalsDue, 0, 'day 120 is still covered');
assert.equal(due(121).renewalsDue, 1, 'day 121 starts renewal 1');
assert.equal(due(121).amountDue, 25);
assert.equal(due(210).renewalsDue, 1, 'day 210 is the last day of renewal 1');
assert.equal(due(211).renewalsDue, 2, 'day 211 starts renewal 2');
assert.equal(due(211).amountDue, 50);
assert.equal(due(301).renewalsDue, 3);
assert.equal(due(500, false).status, 'sign_removed', 'a removed sign is not renewing');
assert.equal(renewalStatusFor({ ...post, renewalCharge: 0 }, 500, true).enabled, false, 'no charge set means no renewal');

// Exactly-once decision.
const now = new Date('2026-06-01T14:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
assert.equal(renewalAction(undefined, now), 'charge', 'nothing recorded: charge');
assert.equal(renewalAction({ status: 'succeeded', attempts: 1 }, now), 'done', 'charged renewals are never charged again');
assert.equal(renewalAction({ status: 'not_charged' }, now), 'done', 'prepaid/no card is recorded once, not retried');
assert.equal(renewalAction({ status: 'pending', attempts: 0 }, now), 'review', 'unknown outcome is never re-charged');
assert.equal(renewalAction({ status: 'review' }, now), 'wait', 'flagged for staff: waits');
assert.equal(renewalAction({ status: 'failed', attempts: 1, lastAttemptAt: ago(60 * 1000) }, now), 'wait', 'no retry within a day');
assert.equal(renewalAction({ status: 'failed', attempts: 1, lastAttemptAt: ago(RETRY_AFTER_MS + 1000) }, now), 'charge', 'retry the next day');
assert.equal(renewalAction({ status: 'failed', attempts: MAX_RENEWAL_ATTEMPTS, lastAttemptAt: ago(10 * RETRY_AFTER_MS) }, now), 'wait', 'stops after 3 failures');

// Same renewal + attempt => same Stripe key (a re-run cannot double charge); a new attempt gets a new key.
assert.equal(renewalIdempotencyKey('o1', 'p1', 2, 0), renewalIdempotencyKey('o1', 'p1', 2, 0));
assert.notEqual(renewalIdempotencyKey('o1', 'p1', 2, 0), renewalIdempotencyKey('o1', 'p1', 3, 0));
assert.notEqual(renewalIdempotencyKey('o1', 'p1', 2, 0), renewalIdempotencyKey('o1', 'p1', 2, 1));

// Simulated daily runs from day 100 to 215 with a fake ledger: each renewal number is charged exactly once.
const ledger: Record<number, { status: string; attempts: number }> = {};
let charges = 0;
for (let day = 100; day <= 215; day++) {
  const n = due(day).renewalsDue;
  for (let i = 1; i <= n; i++) {
    if (renewalAction(ledger[i], now) === 'charge') {
      ledger[i] = { status: 'succeeded', attempts: 1 };
      charges++;
    }
  }
  // the job may run twice in a day (manual re-run): nothing more is charged
  for (let i = 1; i <= n; i++) assert.equal(renewalAction(ledger[i], now), 'done');
}
assert.equal(charges, 2, 'two renewals by day 215: day 121 and day 211');

console.log('testRenewalSchedule: all checks passed');
