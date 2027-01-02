/** Route status of a stop (pure rules, no database), checked by scripts/testRouteRules.ts. The order status is separate. */
export const ROUTE_STATUSES = ['Upcoming', 'En Route', 'Arrived', 'In Progress', 'Completed', 'Unable to Complete Service', 'Rescheduled', 'Canceled'] as const;
/** What the technician sets on their own stop. "Completed" comes from completing the order (proof photo rules). */
export const FIELD_ROUTE_STATUSES = ['En Route', 'Arrived', 'In Progress', 'Unable to Complete Service'];
/** Stops with nothing to service: they stay on the route and the technician moves to the next one. */
export const CALLED_OFF = ['Unable to Complete Service', 'Rescheduled', 'Canceled'];
export const ACTIVE_ROUTE_STATUSES = ['En Route', 'Arrived', 'In Progress'];

const DONE = /^(installed|removed|completed)$/i;
const emailOf = (o: any) => String(o.installerEmail || '').toLowerCase();

/** What is saved with a status: a new date or technician is a new visit, so the old status stops applying. */
export const stopStamp = (o: any, status: string) => ({ status, due: String(o.dueDate || ''), installer: emailOf(o) });

export function routeStatusOf(o: any): string {
  if (DONE.test(String(o.status || ''))) return 'Completed';
  if (o.status === 'Cancelled') return 'Canceled';
  const s = o.routeStop;
  return s?.status && s.due === String(o.dueDate || '') && s.installer === emailOf(o) ? s.status : 'Upcoming';
}

/** The stop's timeline; the completion itself is read from the order's own dates. */
export function routeActivityOf(o: any) {
  const log = Array.isArray(o.routeActivity) ? o.routeActivity : [];
  const doneAt = routeStatusOf(o) === 'Completed' ? o.completedAt || o.removedAt || o.installedAt : null;
  return doneAt ? [...log, { at: doneAt, by: o.installerName || '', to: 'Completed', note: '' }] : log;
}
