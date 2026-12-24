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

/**
 * Print lead time set by the sign company (Settings > Schedules, setting `print_lead_time`: `{ days: N }`): printed pieces
 * (Sign Printing orders, a designed / uploaded Rider or Main Panel on an install) are ready after N open Business Days,
 * so a customer cannot pick a due date inside that window. Never saved or 0 = no lead time.
 */
/** The date (YYYY-MM-DD) `need` open days after `from`, skipping the closed weekdays. */
export function addBusinessDays(from: Date, need: number, closed: string[]): string {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  for (let counted = 0, guard = 0; counted < need && guard < 800; guard++) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (!closed.includes(WEEKDAYS[d.getUTCDay()])) counted++;
  }
  return d.toISOString().slice(0, 10);
}

export async function earliestPrintDate(from = new Date()): Promise<string | null> {
  const doc: any = await AppSetting.findOne({ key: 'print_lead_time' }).lean();
  const need = Math.floor(Number(doc?.value?.days));
  return need > 0 ? addBusinessDays(from, need, await closedWeekdays()) : null;
}

/** Rejects an ISO due date inside the print lead time. Rush / ASAP / Standard are not dates and pass. */
export async function assertPrintLeadTime(dueDate: unknown): Promise<void> {
  if (!weekdayOf(dueDate)) return;
  // shortcut: counts from yesterday's UTC date so a US browser's local "today" can never be rejected; upgrade to the company time zone if one day of slack matters.
  const earliest = await earliestPrintDate(new Date(Date.now() - 24 * 60 * 60 * 1000));
  if (earliest && String(dueDate) < earliest) {
    const [y, m, d] = earliest.split('-');
    throw new AppError(`Printed signs need extra production time. The soonest due date is ${m}/${d}/${y}.`, 400);
  }
}

/** Rush on a stand-alone print job is offered unless the sign company switched it off (`print_lead_time.rushEnabled`). */
async function printRushOffered(): Promise<boolean> {
  const doc: any = await AppSetting.findOne({ key: 'print_lead_time' }).lean();
  return doc?.value?.rushEnabled !== false;
}

/**
 * Customer rules for printed pieces: a designed / uploaded Rider or Main Panel ordered with a New Sign Installation (`printJob` false)
 * cannot be rushed or ASAP; a stand-alone print job may be ASAP, and Rush (paid) while the sign company offers it.
 * While a lead time is set, the customer must also have confirmed they understand it (`specifications.printLeadAck`).
 */
export async function assertPrintTurnaround(payload: any, printJob: boolean): Promise<void> {
  const due = String(payload.dueDate || '').toLowerCase();
  const rush = due === 'rush' || Number(payload.rushFee) > 0;
  if (!printJob && (due === 'asap' || rush)) {
    throw new AppError('Rush and ASAP are not available when the order includes a designed or uploaded Rider or Main Panel. Please choose a due date.', 400);
  }
  if (printJob && rush && !(await printRushOffered())) {
    throw new AppError('Rush is not offered for printed signs right now. Choose a due date or ASAP.', 400);
  }
  const ack = payload.specifications?.printLeadAck;
  if ((await earliestPrintDate()) && ack !== true && ack !== 'true') {
    throw new AppError('Please confirm that you understand the turnaround time and the earliest due date.', 400);
  }
}
