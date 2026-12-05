import { AppSetting } from '../ops/ops.model';
import { AppError } from '../../utils/apiError';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Business Days set by the sign company (Settings > Schedules > Business Days, setting `business_days`:
 * `{ days: [{ id: 'monday', enabled: true }, ...] }`). A weekday with `enabled: false` is closed: customers cannot
 * schedule a service for it. Hours do not matter here (Media Working Hours is a separate setting). Never saved = open every day.
 */
export async function closedWeekdays(): Promise<string[]> {
  const doc: any = await AppSetting.findOne({ key: 'business_days' }).lean();
  const days: any[] = Array.isArray(doc?.value?.days) ? doc.value.days : [];
  return days.filter((d) => d?.enabled === false).map((d) => String(d.id || '').toLowerCase());
}

/** The weekday name of an ISO date (YYYY-MM-DD), or '' when it is not one (Rush, ASAP, Standard). */
export const weekdayOf = (iso: unknown): string => {
  const s = String(iso || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? WEEKDAYS[new Date(`${s}T12:00:00Z`).getUTCDay()] || '' : '';
};

/** Rejects a due date / appointment date that falls on a closed weekday. Non-date values (Rush, ASAP, Standard) pass. */
export async function assertBusinessDay(dueDate: unknown): Promise<void> {
  const day = weekdayOf(dueDate);
  if (day && (await closedWeekdays()).includes(day)) {
    throw new AppError(`We are closed on ${day.charAt(0).toUpperCase()}${day.slice(1)}s. Please choose a different date.`, 400);
  }
}
