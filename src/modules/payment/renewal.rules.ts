/** Pure rules of the automatic Sign post renewal charge (no database or Stripe here, so they can be tested offline). */

export const MAX_RENEWAL_ATTEMPTS = 3;
/** A failed renewal is retried at most once a day (a little under 24h so a daily cron never skips a day by seconds). */
export const RETRY_AFTER_MS = 23 * 60 * 60 * 1000;

export type RenewalEntry = { status: string; attempts?: number; lastAttemptAt?: Date | string };

/**
 * What the job does with one renewal number of one post:
 * - charge: nothing recorded yet, or a failed one that may be retried
 * - done:   already charged, or recorded as "not charged" for staff to collect (never touched again)
 * - wait:   failed and not due for a retry yet (or out of attempts, or waiting on staff review): later renewals wait too
 * - review: a charge started but its result was never recorded (crash/network): unknown outcome, staff must check Stripe
 */
export function renewalAction(entry: RenewalEntry | undefined, now: Date): 'charge' | 'done' | 'wait' | 'review' {
  if (!entry) return 'charge';
  if (entry.status === 'succeeded' || entry.status === 'not_charged') return 'done';
  if (entry.status === 'pending') return 'review';
  if (entry.status === 'failed') {
    if ((entry.attempts || 0) >= MAX_RENEWAL_ATTEMPTS) return 'wait';
    const last = entry.lastAttemptAt ? new Date(entry.lastAttemptAt).getTime() : 0;
    return now.getTime() - last >= RETRY_AFTER_MS ? 'charge' : 'wait';
  }
  return 'wait'; // review (already flagged) or unknown
}

/** Same key for the same order + post + renewal number + attempt; the attempt only grows after a definite failure. */
export const renewalIdempotencyKey = (orderId: string, postId: string, number: number, attempts: number) =>
  `order-${orderId}-renewal-${postId}-${number}-a${attempts}`;
