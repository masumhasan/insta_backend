import { AppSetting } from '../ops/ops.model';

/**
 * Reschedule rule set by the sign company (Settings > Schedules > Reschedule Cut-off, setting `reschedule_policy`):
 * when on, agents, assistants and team leads can no longer move an order's due date once `cutoffTime` (in `timezone`)
 * of the day before the install date has passed. Off (or never saved) means no cut-off.
 */
export type ReschedulePolicy = { enabled: boolean; cutoffTime: string; timezone: string };

export const DEFAULT_RESCHEDULE_POLICY: ReschedulePolicy = { enabled: false, cutoffTime: '17:00', timezone: 'America/New_York' };

export async function getReschedulePolicy(): Promise<ReschedulePolicy> {
  const doc: any = await AppSetting.findOne({ key: 'reschedule_policy' }).lean();
  const v = doc?.value || {};
  return {
    enabled: v.enabled === true,
    cutoffTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v.cutoffTime)) ? String(v.cutoffTime) : DEFAULT_RESCHEDULE_POLICY.cutoffTime,
    timezone: String(v.timezone || DEFAULT_RESCHEDULE_POLICY.timezone),
  };
}

/** The UTC instant at which `time` ("HH:mm") on the calendar day `day` ("YYYY-MM-DD") happens in `timezone`. */
export function zonedInstant(day: string, time: string, timezone: string): Date {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(guess));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const shown = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  return new Date(guess - (shown - guess));
}

/** The moment reschedules close for an order due on `dueDate` (YYYY-MM-DD): the cut-off time on the day before. */
export function rescheduleClosesAt(dueDate: string, policy: ReschedulePolicy): Date | null {
  if (!policy.enabled || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const dayBefore = new Date(Date.parse(`${dueDate}T00:00:00Z`) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  try {
    return zonedInstant(dayBefore, policy.cutoffTime, policy.timezone);
  } catch {
    return null; // an unknown timezone name must not lock everyone out
  }
}

export const rescheduleClosed = (dueDate: string, policy: ReschedulePolicy, now = new Date()): boolean => {
  const closes = rescheduleClosesAt(dueDate, policy);
  return !!closes && now.getTime() >= closes.getTime();
};

const clock = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
export const rescheduleClosedMessage = (policy: ReschedulePolicy) =>
  `Reschedules for this order closed at ${clock(policy.cutoffTime)} the day before the install date. Contact the sign company to change it.`;
