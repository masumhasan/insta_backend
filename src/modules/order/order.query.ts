import { Order } from './order.model';

/**
 * Sorting and date-range filtering for GET /orders.
 *
 * Query params:
 *   sortBy   = orderDate (default, newest first) | dueDate | completedDate | orderNumber | type | address | agent
 *              | installerName | status | totalAmount | route (staff only: route-plan visiting order, see order.service.ts)
 *   sortDir  = desc (default) | asc
 *   dateField = order (default) | due | completed   (which date startDate/endDate apply to)
 *
 * Due dates are stored as text ("2026-11-21", "Rush", "ASAP", "Standard"), so a real date is derived in the
 * pipeline: ISO and MM/DD/YYYY dates as written, Rush/ASAP on the order date, Standard from the date picked on the form.
 * Orders without the sort date (e.g. no due date, not completed) always come last.
 */

const SORT_FIELDS: Record<string, string> = {
  orderDate: 'createdAt',
  createdAt: 'createdAt',
  dueDate: 'dueAt',
  completedDate: 'completedAt',
  completedAt: 'completedAt',
  // Column sorts from the order tables (text sorts ignore case, blanks come last).
  orderNumber: 'orderNumber',
  type: 'type',
  address: 'address',
  agent: 'agent',
  installerName: 'installerName',
  status: 'status',
  totalAmount: 'totalAmount',
};

const textOf = (path: string) => ({ $cond: [{ $eq: [{ $type: path }, 'string'] }, path, ''] });
const isoDay = (path: string) => ({
  $dateFromString: { dateString: { $substrCP: [path, 0, 10] }, format: '%Y-%m-%d', onError: null, onNull: null },
});
const matches = (path: string, regex: string) => ({ $regexMatch: { input: textOf(path), regex } });

const DUE_AT = {
  $switch: {
    branches: [
      { case: matches('$dueDate', '^\\d{4}-\\d{2}-\\d{2}'), then: isoDay('$dueDate') },
      {
        case: matches('$dueDate', '^\\d{1,2}/\\d{1,2}/\\d{4}$'),
        then: { $dateFromString: { dateString: '$dueDate', format: '%m/%d/%Y', onError: null, onNull: null } },
      },
      { case: { $in: [{ $toLower: textOf('$dueDate') }, ['rush', 'asap']] }, then: '$createdAt' },
      { case: matches('$specifications.dueDate', '^\\d{4}-\\d{2}-\\d{2}'), then: isoDay('$specifications.dueDate') },
    ],
    default: null,
  },
};

export interface IListQuery {
  sortBy?: string;
  sortDir?: string;
  dateField?: string;
  startDate?: string;
  endDate?: string;
}

const dayStart = (d: string) => new Date(`${d}T00:00:00.000Z`);
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999Z`);
const isIsoDay = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d.trim());

/** Date-range clause for startDate/endDate (YYYY-MM-DD), applied after the due date is derived. */
export function dateRangeClause(q: IListQuery): Record<string, any> | null {
  const start = isIsoDay(q.startDate) ? dayStart(q.startDate!.trim()) : null;
  const end = isIsoDay(q.endDate) ? dayEnd(q.endDate!.trim()) : null;
  if (!start && !end) return null;
  const range: any = {};
  if (start) range.$gte = start;
  if (end) range.$lte = end;
  const field = q.dateField === 'due' ? 'dueAt' : q.dateField === 'completed' ? 'completedAt' : 'createdAt';
  return { [field]: range };
}

/** Runs the list query: filter, derived due date, optional date range, sort (missing dates last) and paging. */
export async function listOrders(filter: Record<string, any>, q: IListQuery, skip: number, limit: number, derivedMatch?: Record<string, any> | null, sequence?: string[] | null) {
  const field = SORT_FIELDS[String(q.sortBy || '')] || 'createdAt';
  const dir = String(q.sortDir || '').toLowerCase() === 'asc' ? 1 : -1;
  const range = dateRangeClause(q);

  const [result] = await Order.aggregate([
    { $match: filter },
    { $addFields: { dueAt: DUE_AT } },
    ...(derivedMatch ? [{ $match: derivedMatch }] : []),
    ...(range ? [{ $match: range }] : []),
    { $addFields: { _sortMissing: { $cond: [{ $in: [{ $ifNull: [`$${field}`, null] }, [null, '']] }, 1, 0] } } },
    // `sequence` (order numbers, e.g. the route plan) replaces the column sort; orders not on it come last, newest first.
    ...(sequence
      ? [{ $addFields: { _seq: { $indexOfArray: [sequence, '$orderNumber'] } } }, { $addFields: { _seq: { $cond: [{ $lt: ['$_seq', 0] }, sequence.length, '$_seq'] } } }]
      : []),
    {
      $facet: {
        rows: [{ $sort: sequence ? { _seq: 1, createdAt: -1, _id: -1 } : { _sortMissing: 1, [field]: dir, createdAt: -1, _id: -1 } }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: 'n' }],
      },
    },
  ]).collation({ locale: 'en', strength: 2, numericOrdering: true });
  return { orders: (result?.rows || []) as any[], total: Number(result?.total?.[0]?.n) || 0 };
}

/**
 * What a field technician may see: orders due up to the end of "today" in the business time zone, and from 9 pm on,
 * tomorrow's too. Past-due open orders stay (finished ones only until the end of the day they were finished). Orders with no calendar date are Unscheduled and never reach a technician,
 * and neither do orders paused (On Hold / Delayed by Weather) until the sign company releases them.
 */
const PAUSED = ['On Hold', 'Delayed by Weather'];
// An install that is "... Down" only waits for its removal order. The removal is the job, so technicians never get both.
const DOWN = /^(pending|scheduled|assigned) down$/i;
const SIGN_UP_TYPES = ['Installation', 'For Sale Directionals', 'Open House Services'];
export const WAITING_FOR_REMOVAL = { type: { $in: SIGN_UP_TYPES }, status: DOWN };
export const isWaitingForRemoval = (o: any) => SIGN_UP_TYPES.includes(o.type) && DOWN.test(String(o.status || ''));
// Finished for the technician: such an order only stays on the list for the rest of the day it was finished.
const FIELD_DONE = '^(installed|removed|completed|cancelled|canceled|refunded)$';
export function fieldLastDay(timezone: string, now = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(now);
  const p = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  // End of the last visible day (a Rush / ASAP order is due at its creation time, so midnight would hide today's).
  return new Date(Date.UTC(p('year'), p('month') - 1, p('day') + (p('hour') >= 21 ? 1 : 0), 23, 59, 59, 999));
}

/** Start of today in the business time zone (to the minute). */
export function fieldDayStart(timezone: string, now = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(now);
  const p = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  return new Date(now.getTime() - ((p('hour') * 60 + p('minute')) * 60 + now.getUTCSeconds()) * 1000 - now.getUTCMilliseconds());
}

export const fieldVisibleClause = (lastDay: Date, dayStart: Date): Record<string, any> => ({
  dueAt: { $lte: lastDay },
  status: { $nin: PAUSED },
  $nor: [WAITING_FOR_REMOVAL],
  $or: [{ status: { $not: { $regex: FIELD_DONE, $options: 'i' } } }, { updatedAt: { $gte: dayStart } }],
});

/** Same rule for an order already in memory (the route plan). */
export function inFieldWindow(o: any, lastDay: Date, dayStart?: Date): boolean {
  const text = String(o.dueDate || '');
  if (PAUSED.includes(o.status) || isWaitingForRemoval(o)) return false;
  if (dayStart && new RegExp(FIELD_DONE, 'i').test(String(o.status || '')) && !(new Date(o.updatedAt) >= dayStart)) return false;
  if (/^(rush|asap)$/i.test(text)) return true;
  const spec = String(o.specifications?.dueDate || '');
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})/) || text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/) || spec.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false; // no calendar date = Unscheduled
  const iso = m[1].length === 4;
  const due = iso ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : Date.UTC(+m[3], +m[1] - 1, +m[2]);
  return due <= lastDay.getTime();
}
