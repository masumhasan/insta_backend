import type { RouteWaypoint } from './route.helper';
import { ACTIVE_ROUTE_STATUSES, CALLED_OFF } from './route.status';

/** Pure rules for saved routes (no database), checked by scripts/testRouteRules.ts. */

// No greens or teals: the road map is green and blue, so such a line disappears into it.
export const ROUTE_COLORS = ['#2563eb', '#dc2626', '#9333ea', '#ea580c', '#db2777', '#d946ef', '#1e293b', '#854d0e'];
export const UNASSIGNED_COLOR = '#6b7280';

export interface SavedOrderList {
  installerEmail: string;
  orderNumbers: string[];
}

const emailOf = (o: any) => String(o.installerEmail || '').trim().toLowerCase();

/** Orders in the saved order; ones added since the route was saved go last and are listed in `added`. */
export function applySaved(orders: any[], orderNumbers: string[]) {
  const at = new Map(orderNumbers.map((n, i) => [n, i]));
  const kept = orders.filter((o) => at.has(o.orderNumber)).sort((a, b) => at.get(a.orderNumber)! - at.get(b.orderNumber)!);
  const added = orders.filter((o) => !at.has(o.orderNumber));
  return { sorted: [...kept, ...added], added: new Set<string>(added.map((o) => o.orderNumber)), routed: kept.length > 0 };
}

/** Splits orders into one group per technician who has a saved route, plus everything that has no route yet. */
export function groupBySavedRoute(orders: any[], routes: SavedOrderList[]) {
  const groups: { email: string; sorted: any[]; added: Set<string> }[] = [];
  const taken = new Set<any>();
  for (const route of routes) {
    const own = orders.filter((o) => emailOf(o) === route.installerEmail);
    const { sorted, added, routed } = applySaved(own, route.orderNumbers);
    if (!routed) continue;
    own.forEach((o) => taken.add(o));
    groups.push({ email: route.installerEmail, sorted, added });
  }
  return { groups, rest: orders.filter((o) => !taken.has(o)) };
}

/** The stop the technician is on: the one they marked, else the first that is not finished, called off or held. */
export function markEnRoute(waypoints: RouteWaypoint[]) {
  const open = waypoints.filter((w) => w.type === 'stop' && !w.parentId && !w.isDone && !CALLED_OFF.includes(w.routeStatus || '') && !/^(on hold|delayed|waiting on payment)/i.test(String(w.status || '')));
  const next = open.find((w) => ACTIVE_ROUTE_STATUSES.includes(w.routeStatus || '')) || open[0];
  if (next) next.enRoute = true;
  return waypoints;
}
