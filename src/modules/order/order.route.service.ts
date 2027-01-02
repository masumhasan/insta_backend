import { Order } from './order.model';
import { SavedRoute } from './order.route.model';
import { Warehouse } from '../catalog/warehouse.model';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { geocodeAddress, mapWithConcurrency } from '../geo/geocode.service';
import { optimizeRouteWaypoints, attachRoadGeometry, RouteWaypoint } from './route.helper';
import { applySaved, groupBySavedRoute, markEnRoute, ROUTE_COLORS, UNASSIGNED_COLOR } from './route.saved';
import { fieldLastDay, fieldDayStart, inFieldWindow, WAITING_FOR_REMOVAL } from './order.query';
import { getReschedulePolicy } from './order.reschedulePolicy';
import { withChecklists } from './order.checklist';
import { needsPullList } from './order.workflow';
import { isOnPaymentHold } from './order.lock';
import { CALLED_OFF, routeStatusOf } from './route.status';

const FIELD_ROLES = ['Installer', 'Photographer'];
const GENERATE_MODES = ['optimize', 'shortest', 'fastest'];
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Orders on a route. Orders finished or cancelled today stay on it so the day's progress is visible (a cancelled one only if it
// had a technician). An older Installed / Removed one is history, and an install that is "... Down" only waits for its removal order (that order is the stop).
async function routeOrderFilter(installer: string, fieldUser?: any) {
  const { timezone } = await getReschedulePolicy();
  const filter: any = {
    $and: [
      {
        $or: [
          { status: { $nin: ['Installed', 'Removed', 'Completed', 'Cancelled'] } },
          { status: { $in: ['Installed', 'Removed', 'Completed'] }, updatedAt: { $gte: fieldDayStart(timezone) } },
          { status: 'Cancelled', installerEmail: { $nin: ['', null] }, updatedAt: { $gte: fieldDayStart(timezone) } },
        ],
      },
      { $nor: [WAITING_FOR_REMOVAL] },
    ],
  };
  if (fieldUser) {
    filter.$and.push({ $or: [{ installerEmail: fieldUser.email?.toLowerCase() }, { installerId: fieldUser._id?.toString() }] });
  } else if (installer && installer !== 'all') {
    filter.$and.push({ $or: [{ installerEmail: installer.toLowerCase() }, { installerName: { $regex: escapeRegex(installer), $options: 'i' } }] });
  }
  return { filter, timezone };
}

/** Pin every stop at its real location: geocode addresses that have no saved coordinates (once, then stored). */
async function pinLocations(orders: any[], warehouses: any[]) {
  const needsGeo = orders.filter((o: any) => {
    const sp = o.specifications || {};
    const hasCoords = typeof sp.lat === 'number' && typeof sp.lng === 'number';
    // geoFor === address means "already looked up" (even when nothing was found), so bad addresses are not retried on every load.
    return o.address && sp.geoFor !== o.address && !(hasCoords && !sp.geoFor);
  });
  await mapWithConcurrency(needsGeo.slice(0, 10), 3, async (o: any) => {
    let g;
    try {
      g = await geocodeAddress(o.address);
    } catch {
      return; // provider down: leave unmarked so the next load retries
    }
    const { lat: _lat, lng: _lng, geoPrecision: _gp, ...rest } = o.specifications || {};
    if (g) {
      o.specifications = { ...rest, lat: g.lat, lng: g.lng, geoPrecision: g.precision, geoFor: o.address };
      await Order.updateOne({ _id: o._id }, { $set: { 'specifications.lat': g.lat, 'specifications.lng': g.lng, 'specifications.geoPrecision': g.precision, 'specifications.geoFor': o.address } });
    } else {
      // Genuine miss: mark it and drop any stale pin so the route falls back to the area estimate.
      o.specifications = { ...rest, geoFor: o.address };
      await Order.updateOne({ _id: o._id }, { $set: { 'specifications.geoFor': o.address }, $unset: { 'specifications.lat': '', 'specifications.lng': '', 'specifications.geoPrecision': '' } });
    }
  });
  await mapWithConcurrency(
    // A warehouse with no pin is retried on every load (the geocoder caches a miss for a day): a wrong address must not stay unmapped.
    warehouses.filter((w: any) => w.location && (w.geoFor !== w.location || typeof w.lat !== 'number' || typeof w.lng !== 'number')).slice(0, 5),
    2,
    async (w: any) => {
      let g;
      try {
        g = await geocodeAddress(w.location);
      } catch {
        return;
      }
      w.lat = g?.lat;
      w.lng = g?.lng;
      w.geoPrecision = g?.precision;
      w.geoFor = w.location;
      await Warehouse.updateOne(
        { _id: w._id },
        g ? { $set: { lat: g.lat, lng: g.lng, geoPrecision: g.precision, geoFor: w.location } } : { $set: { geoFor: w.location }, $unset: { lat: '', lng: '', geoPrecision: '' } }
      );
    }
  );
}

/** Pins only: no visiting numbers and no line, for orders nobody has put on a route. */
const pinsOnly = (waypoints: RouteWaypoint[]) =>
  waypoints.filter((w, i) => w.type === 'stop' || i === 0).map((w) => (w.type === 'stop' ? { ...w, label: '', legDistanceKm: 0, details: w.parentId ? 'Drop' : String(w.orderNumber || '') } : w));

export class OrderRouteService {
  /**
   * Order numbers in route order, so the Dispatch Board can be paged in the database: saved routes first, then the rest by distance.
   * shortcut: no geocoding or road lookups here; an order without saved coordinates is placed by area until the Routing page has pinned it.
   */
  static async savedSequence(installerEmail: unknown): Promise<string[] | null> {
    const saved = await SavedRoute.findOne({ installerEmail: String(installerEmail || '').toLowerCase() }).select('orderNumbers').lean();
    return saved?.orderNumbers?.length ? saved.orderNumbers : null;
  }

  static async routeSequence(installer = 'all'): Promise<string[]> {
    const { filter } = await routeOrderFilter(installer.trim());
    const [orders, warehouses, routes] = await Promise.all([
      Order.find(filter).sort({ createdAt: 1 }).select('orderNumber address dueDate installerEmail specifications status paymentStatus paymentMethod').lean(),
      Warehouse.find().sort({ createdAt: 1 }).lean(),
      SavedRoute.find().sort({ installerEmail: 1 }).lean(),
    ]);
    const { groups, rest } = groupBySavedRoute(orders.filter((o) => !isOnPaymentHold(o)), routes);
    const byDistance = optimizeRouteWaypoints({ warehouses, orders: rest, mode: 'optimize' }).waypoints.filter((w) => w.type === 'stop' && !w.parentId);
    return [...groups.flatMap((g) => g.sorted.map((o: any) => String(o.orderNumber))), ...byDistance.map((w) => String(w.orderNumber))];
  }

  /**
   * installer = 'none' (nothing picked yet), 'all' (every pin, saved routes drawn per technician, nothing generated) or one email.
   * mode = 'saved' shows the saved route; 'optimize' / 'shortest' / 'fastest' previews a generated one (staff, one technician).
   * Technicians only ever see the route saved for them.
   */
  static async getRoutePlan(query: { installer?: string; mode?: string; warehouseId?: string }, currentUser?: any) {
    const isField = FIELD_ROLES.includes(currentUser?.role);
    const installer = String(query.installer || 'all').trim();
    const mode = String(query.mode || 'saved');

    const [installerUsers, warehouses] = await Promise.all([
      User.find({ role: /installer|photographer/i, status: { $ne: 'inactive' } }).select('name email').sort({ name: 1 }).lean(),
      Warehouse.find().sort({ createdAt: 1 }).lean(),
    ]);
    const colors = new Map(installerUsers.map((u: any, i) => [String(u.email).toLowerCase(), ROUTE_COLORS[i % ROUTE_COLORS.length]]));
    const colorOf = (email?: string) => colors.get(String(email || '').toLowerCase()) || UNASSIGNED_COLOR;
    const base = () => ({
      installers: installerUsers
        .filter((i: any) => !isField || i._id.toString() === currentUser._id?.toString())
        .map((i: any) => ({ id: i._id.toString(), name: i.name, email: i.email, color: colorOf(i.email) })),
      warehouses: warehouses.map((w: any) => ({ id: w._id.toString(), name: w.name, location: w.location })),
    });
    const empty = { stopCount: 0, dropCount: 0, totalDistanceKm: 0, estimatedMinutes: 0, estimatedTimeLabel: '0m', isRoadRoute: false };
    if (!isField && installer === 'none') return { ...base(), waypoints: [], routePath: [], routes: [], summary: empty, saved: false };

    const { filter, timezone } = await routeOrderFilter(installer, isField ? currentUser : undefined);
    // Waiting on payment: off the route until paid (or set to Invoice Later). A saved route keeps its place.
    let orders: any[] = (await Order.find(filter).sort({ createdAt: 1 }).lean()).filter((o) => !isOnPaymentHold(o));
    if (isField) {
      const lastDay = fieldLastDay(timezone);
      const dayStart = fieldDayStart(timezone);
      orders = orders.filter((o: any) => inFieldWindow(o, lastDay, dayStart));
      // The day starts with the pull list: every order still to do has to be Ready for Transit before the route opens.
      const open = (await withChecklists(orders)).filter((o: any) => needsPullList(o) && o.pullList?.length && !o.pullReadyAt && !['Installed', 'Removed', 'Completed', 'Cancelled', 'On Hold', 'Delayed by Weather'].includes(o.status) && !CALLED_OFF.includes(routeStatusOf(o)));
      if (open.length) throw new AppError(`Finish the pull list and mark it Ready for Transit before viewing your route (${open.map((o: any) => o.orderNumber).join(', ')}).`, 409);
    }
    const chosen = (w: any) => w._id.toString() === query.warehouseId;
    const orderedWarehouses = query.warehouseId ? [...warehouses.filter(chosen), ...warehouses.filter((w: any) => !chosen(w))] : warehouses;
    await pinLocations(orders, warehouses);

    const plan = (list: any[], planMode: string) => optimizeRouteWaypoints({ warehouses: orderedWarehouses, orders: list, mode: planMode });
    const paint = (waypoints: RouteWaypoint[], added?: Set<string>) =>
      waypoints.map((w) => (w.type === 'stop' ? { ...w, color: colorOf(w.installerEmail), isNew: !!added?.has(String(w.orderNumber)) && !w.parentId } : w));
    /** A saved route as driven: numbered, with road geometry and the next stop marked En Route. */
    const driven = async (sorted: any[], added: Set<string>) => {
      const road = await attachRoadGeometry(plan(sorted, 'manual'));
      return { ...road, waypoints: markEnRoute(paint(road.waypoints, added)) };
    };

    if (!isField && installer === 'all') {
      const { groups, rest } = groupBySavedRoute(orders, await SavedRoute.find().sort({ installerEmail: 1 }).lean());
      const drivenGroups = await Promise.all(groups.map(async (g) => ({ email: g.email, ...(await driven(g.sorted, g.added)) })));
      const loose = plan(rest, 'optimize');
      const stops = [...drivenGroups.flatMap((g) => g.waypoints.filter((w) => w.type === 'stop')), ...paint(pinsOnly(loose.waypoints)).filter((w) => w.type === 'stop')];
      const start = (drivenGroups[0] || loose).waypoints[0];
      const km = Number(drivenGroups.reduce((n, g) => n + g.summary.totalDistanceKm, 0).toFixed(1));
      return {
        ...base(),
        waypoints: stops.length ? [start, ...stops] : [],
        routePath: [],
        routes: drivenGroups.map((g) => ({ installerEmail: g.email, color: colorOf(g.email), path: g.routePath })),
        summary: { ...empty, stopCount: stops.filter((w) => !w.parentId).length, dropCount: stops.filter((w) => w.parentId).length, totalDistanceKm: km },
        saved: false,
      };
    }

    const email = String(isField ? currentUser.email : installer).toLowerCase();
    let result: ReturnType<typeof plan>;
    let saved = false;
    if (!isField && GENERATE_MODES.includes(mode)) {
      const preview = await attachRoadGeometry(plan(orders, mode));
      result = { ...preview, waypoints: paint(preview.waypoints) };
    } else {
      const route = await SavedRoute.findOne({ installerEmail: email }).lean();
      const applied = applySaved(orders, route?.orderNumbers || []);
      if (applied.routed) {
        result = await driven(applied.sorted, applied.added);
        saved = true;
      } else {
        const loose = plan(orders, 'optimize');
        result = { waypoints: paint(pinsOnly(loose.waypoints)), routePath: [], summary: { ...loose.summary, totalDistanceKm: 0, estimatedMinutes: 0, estimatedTimeLabel: '0m' } };
      }
    }
    return {
      ...base(),
      ...result,
      routes: result.routePath.length ? [{ installerEmail: email, color: colorOf(email), path: result.routePath }] : [],
      saved,
    };
  }

  /** Staff set a technician's route; an empty list clears it. */
  static async saveRoute(body: { installer?: unknown; orderNumbers?: unknown }, currentUser?: any) {
    const email = String(body?.installer || '').trim().toLowerCase();
    const list = body?.orderNumbers;
    if (!Array.isArray(list) || list.length > 300 || list.some((n) => typeof n !== 'string' || !n || n.length > 40)) {
      throw new AppError('orderNumbers must be a list of order numbers.', 400);
    }
    const technician = email && (await User.exists({ email, role: /installer|photographer/i, status: { $ne: 'inactive' } }));
    if (!technician) throw new AppError('Select an active installer before saving a route.', 400);
    if (!list.length) await SavedRoute.deleteOne({ installerEmail: email });
    else await SavedRoute.updateOne({ installerEmail: email }, { $set: { orderNumbers: [...new Set(list)], savedBy: currentUser?.name || '' } }, { upsert: true });
    return { installer: email, orderNumbers: list };
  }
}
