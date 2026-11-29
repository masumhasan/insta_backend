import { AppError } from '../../utils/apiError';

/**
 * Auto-renewal terms of a "Sign post" item: the install price covers `renewalStartDays` days in the field; from the
 * next day a renewal of `renewalCharge` ($) keeps the post up for another `renewalPeriodDays`, again and again until
 * the sign is removed. All three at 0 (or empty) means the post never renews.
 */
export const RENEWAL_FIELDS = ['renewalCharge', 'renewalStartDays', 'renewalPeriodDays'] as const;

const SIGN_POST = /^sign post$/i;

const cleanNumber = (raw: unknown, label: string, integer: boolean): number => {
  if (raw === '' || raw === null || raw === undefined) return 0;
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n)) || n > 100000) {
    throw new AppError(`${label} must be ${integer ? 'a whole number of days' : 'an amount'} of 0 or more.`, 400);
  }
  return integer ? n : Math.round(n * 100) / 100;
};

/** Copies the renewal fields from a create/update payload onto `target` (Sign post items only; others are reset). */
export function applyRenewalFields(target: any, payload: any, itemType: string) {
  if (!SIGN_POST.test(itemType || '')) {
    if (payload?.itemType !== undefined) for (const k of RENEWAL_FIELDS) target[k] = 0;
    return;
  }
  if (payload?.renewalCharge !== undefined) target.renewalCharge = cleanNumber(payload.renewalCharge, 'Renewal charge', false);
  if (payload?.renewalStartDays !== undefined) target.renewalStartDays = cleanNumber(payload.renewalStartDays, 'Days in field before renewal', true);
  if (payload?.renewalPeriodDays !== undefined) target.renewalPeriodDays = cleanNumber(payload.renewalPeriodDays, 'Renewal period', true);
  const charge = Number(target.renewalCharge) || 0;
  if (charge > 0 && (!Number(target.renewalStartDays) || !Number(target.renewalPeriodDays))) {
    throw new AppError('A renewal charge needs both the days in field before renewal and the renewal period in days.', 400);
  }
}

/**
 * Where a post that has been in the field `daysInField` days stands against its renewal terms.
 * Day 1..start is covered by the install; day start+1 begins renewal 1 (start+1 .. start+period), and so on.
 */
export function renewalStatusFor(post: any, daysInField: number, signUp: boolean) {
  const charge = Number(post?.renewalCharge) || 0;
  const start = Number(post?.renewalStartDays) || 0;
  const period = Number(post?.renewalPeriodDays) || 0;
  const base = { postName: String(post?.product || ''), renewalCharge: charge, coveredDays: start, renewalPeriodDays: period, daysInField };
  if (!(charge > 0 && start > 0 && period > 0)) return { ...base, enabled: false, status: 'none', renewalsDue: 0, amountDue: 0, nextRenewalOnDay: null };
  const renewalsDue = daysInField > start ? Math.floor((daysInField - start - 1) / period) + 1 : 0;
  return {
    ...base,
    enabled: true,
    status: !signUp ? 'sign_removed' : renewalsDue > 0 ? 'renewing' : 'covered',
    renewalsDue,
    amountDue: Math.round(renewalsDue * charge * 100) / 100,
    nextRenewalOnDay: signUp ? start + renewalsDue * period + 1 : null,
  };
}
