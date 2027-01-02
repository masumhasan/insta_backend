import { googleEnabled, googleRoute, RoadRoute } from '../geo/google.service';
import { routeStatusOf, routeActivityOf } from './route.status';

export interface RouteWaypoint {
  id: string;
  _id?: string;
  orderNumber?: string;
  name: string;
  address: string;
  type: 'warehouse' | 'stop';
  orderType?: string;
  status?: string;
  /** installed, removed or completed */
  isDone?: boolean;
  dueDate?: string;
  installerName?: string;
  installerEmail?: string;
  lat: number;
  lng: number;
  /** true when the pin could not be geocoded and is placed by city/area estimate */
  approximate?: boolean;
  /** how exactly the address was matched: address | street | area */
  geoPrecision?: string;
  legDistanceKm: number;
  details: string;
  /** visiting number: "3" for a stop, "3.2" for a drop around it, empty when not on a route */
  label?: string;
  /** set on a drop (directional sign location): the id of the stop it belongs to */
  parentId?: string;
  /** the technician's colour */
  color?: string;
  enRoute?: boolean;
  /** route.status.ts */
  routeStatus?: string;
  activity?: { at: Date; by: string; to: string; note?: string }[];
  /** added after the route was saved */
  isNew?: boolean;
}

const CITY_ANCHORS: { match: RegExp; lat: number; lng: number }[] = [
  { match: /industrial|riverfront|dallas.*wh|warehouse-1/i, lat: 32.7845, lng: -96.824 },
  { match: /mckinney/i, lat: 32.7966, lng: -96.8012 },
  { match: /oak lawn/i, lat: 32.8045, lng: -96.8141 },
  { match: /commerce st/i, lat: 32.7803, lng: -96.7832 },
  { match: /hillcrest|university park/i, lat: 32.8501, lng: -96.7897 },
  { match: /preston|plano/i, lat: 33.0198, lng: -96.6989 },
  { match: /springfield|evergreen/i, lat: 32.742, lng: -96.835 },
  { match: /austin|tech ridge|warehouse-2/i, lat: 30.4021, lng: -97.6745 },
  { match: /houston|commerce park|warehouse-3/i, lat: 29.7604, lng: -95.3698 },
  { match: /dallas/i, lat: 32.7767, lng: -96.797 },
];

function hashOffset(seed: string): [number, number] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  const latOff = ((h % 100) / 100) * 0.012 - 0.006;
  const lngOff = ((((h >> 8) % 100)) / 100) * 0.012 - 0.006;
  return [latOff, lngOff];
}

export function resolveCoordinates(
  address: string,
  seed: string,
  specs?: any
): { lat: number; lng: number; approximate?: boolean; geoPrecision?: string } {
  if (typeof specs?.lat === 'number' && typeof specs?.lng === 'number') {
    return { lat: specs.lat, lng: specs.lng, geoPrecision: specs.geoPrecision || 'address', approximate: specs.geoPrecision === 'area' };
  }
  const clean = `${address || ''} ${seed || ''}`;
  const anchor = CITY_ANCHORS.find((a) => a.match.test(clean)) || { lat: 32.7767, lng: -96.797 };
  const [dLat, dLng] = hashOffset(seed || clean || 'default');
  return {
    lat: Number((anchor.lat + dLat).toFixed(5)),
    lng: Number((anchor.lng + dLng).toFixed(5)),
    approximate: true,
  };
}

/** Distances are stored in km; the text shown to users is in miles. */
const miText = (km: number) => `${(km * 0.621371).toFixed(1)} mi`;
const stopText = (w: RouteWaypoint, km: number) => `${w.parentId ? `Drop ${w.label}` : `Stop ${w.label} (${w.orderNumber})`} • ${miText(km)}`;

/** Nearest next point first. `rushFirst` visits every Rush order before the others. */
function nearestFirst<T extends { lat: number; lng: number; isRush?: boolean }>(from: { lat: number; lng: number }, points: T[], rushFirst = false): T[] {
  const remaining = [...points];
  const ordered: T[] = [];
  let current = from;
  while (remaining.length) {
    let bestIdx = 0;
    let bestScore = Infinity;
    remaining.forEach((p, i) => {
      const score = haversineKm(current, p) + (rushFirst && !p.isRush ? 100000 : 0);
      if (score < bestScore) [bestScore, bestIdx] = [score, i];
    });
    current = remaining.splice(bestIdx, 1)[0];
    ordered.push(current as T);
  }
  return ordered;
}

// A main stop takes about 12 minutes on site, a directional sign drop about 3.
const onSiteMinutes = (stops: number, drops: number) => stops * 12 + drops * 3;

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const c =
    sinDLat * sinDLat +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * sinDLng * sinDLng;
  return Number((2 * R * Math.atan2(Math.sqrt(c), Math.sqrt(1 - c))).toFixed(1));
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h <= 0) return `${m}m`;
  return `${h}h ${m}m`;
}

export function optimizeRouteWaypoints(params: {
  warehouses: any[];
  orders: any[];
  mode: string;
}) {
  const { warehouses, orders, mode } = params;
  const primaryWh = warehouses[0] || {
    _id: 'default-wh',
    name: 'Primary Warehouse',
    location: '1200 Industrial Blvd, Dallas, TX',
  };
  const endWh = warehouses.length > 1 ? warehouses[0] : primaryWh;

  const startCoord = resolveCoordinates(primaryWh.location || primaryWh.name, `wh-${primaryWh._id}`, primaryWh);
  const endCoord = startCoord;

  const stopCandidates = orders.map((o: any) => {
    const addr = o.address || 'Dallas Dispatch Zone, TX';
    const coord = resolveCoordinates(addr, o.orderNumber || o._id?.toString() || addr, o.specifications);
    const base = {
      id: o.orderNumber || o._id?.toString(),
      _id: o._id?.toString(),
      orderNumber: o.orderNumber || '',
      name: addr,
      address: addr,
      type: 'stop' as const,
      orderType: o.type || 'Installation',
      status: o.status || 'Pending',
      isDone: /^(installed|removed|completed)$/i.test(String(o.status || '')),
      routeStatus: routeStatusOf(o),
      activity: routeActivityOf(o),
      dueDate: o.dueDate || 'Standard',
      installerName: o.installerName || 'Unassigned',
      installerEmail: o.installerEmail || '',
      lat: coord.lat,
      lng: coord.lng,
      approximate: !!coord.approximate,
      geoPrecision: coord.geoPrecision || (coord.approximate ? 'estimated' : ''),
      isRush: String(o.dueDate || '').toLowerCase() === 'rush',
    };
    // Directional orders carry one pin per sign location: those are drops around the address, driven as a small route of their own.
    const drops = (Array.isArray(o.specifications?.directionalPins) ? o.specifications.directionalPins : [])
      .filter((p: any) => Number.isFinite(p?.lat) && Number.isFinite(p?.lng))
      .slice(0, 20)
      .map((p: any, i: number) => ({
        ...base,
        id: `${base.id}-P${i + 1}`,
        parentId: base.id,
        name: `${String(p.label || `Pin ${i + 1}`).slice(0, 120)} (${addr})`,
        lat: p.lat,
        lng: p.lng,
        approximate: false,
        geoPrecision: 'pin',
      }));
    return { ...base, drops };
  });

  // 'manual' keeps the order given (a saved route).
  const orderedStops = mode === 'manual' ? stopCandidates : nearestFirst(startCoord, stopCandidates, mode === 'fastest');
  const visits = orderedStops.flatMap(({ drops, isRush: _rush, ...stop }, i) => [
    { ...stop, label: String(i + 1), parentId: undefined as string | undefined },
    ...nearestFirst(stop, drops).map(({ isRush: _r, ...drop }: any, j: number) => ({ ...drop, label: `${i + 1}.${j + 1}` })),
  ]);
  const dropCount = visits.length - orderedStops.length;

  const waypoints: RouteWaypoint[] = [
    {
      id: `wh-start-${primaryWh._id}`,
      name: primaryWh.name,
      address: primaryWh.location || primaryWh.name,
      type: 'warehouse',
      lat: startCoord.lat,
      lng: startCoord.lng,
      approximate: !!startCoord.approximate,
      geoPrecision: startCoord.geoPrecision || (startCoord.approximate ? 'estimated' : ''),
      legDistanceKm: 0,
      details: 'Departure Point',
    },
  ];

  let prevCoord = startCoord;
  let totalDistanceKm = 0;

  visits.forEach((stop: any) => {
    const leg = haversineKm(prevCoord, stop);
    totalDistanceKm += leg;
    waypoints.push({ ...stop, legDistanceKm: leg, details: stopText(stop, leg) });
    prevCoord = stop;
  });

  if (orderedStops.length > 0) {
    const returnLeg = haversineKm(prevCoord, endCoord);
    totalDistanceKm += returnLeg;
    waypoints.push({
      id: `wh-end-${endWh._id}`,
      name: endWh.name,
      address: endWh.location || endWh.name,
      type: 'warehouse',
      lat: endCoord.lat,
      lng: endCoord.lng,
      approximate: !!endCoord.approximate,
      geoPrecision: endCoord.geoPrecision || (endCoord.approximate ? 'estimated' : ''),
      legDistanceKm: returnLeg,
      details: `Return Point • ${miText(returnLeg)}`,
    });
  }

  const roundedDist = Number(totalDistanceKm.toFixed(1));
  const estMinutes = Math.round((roundedDist / 45) * 60 + onSiteMinutes(orderedStops.length, dropCount));

  return {
    waypoints,
    routePath: waypoints.map((w) => [w.lat, w.lng] as [number, number]),
    summary: {
      stopCount: orderedStops.length,
      dropCount,
      totalDistanceKm: roundedDist,
      estimatedMinutes: estMinutes,
      estimatedTimeLabel: formatDuration(estMinutes),
      isRoadRoute: false,
    },
  };
}

type CachedRoadResult = RoadRoute & { expires: number };

const roadCache = new Map<string, CachedRoadResult>();

export async function attachRoadGeometry(plan: ReturnType<typeof optimizeRouteWaypoints>) {
  const { waypoints } = plan;
  if (waypoints.length < 2) return plan;

  const coordKey = waypoints.map((w) => `${w.lng},${w.lat}`).join(';');
  const now = Date.now();
  let road = roadCache.get(coordKey);
  if (!road || road.expires < now) {
    road = undefined;
    // Google Routes (traffic-aware road network). Long plans are driven in chunks; without the key, on an error or past 100 points the plan keeps straight lines.
    const found = googleEnabled() ? await googleRoute(waypoints).catch(() => null) : null;
    if (found) {
      road = { ...found, expires: now + 5 * 60 * 1000 };
      roadCache.set(coordKey, road);
    }
  }

  if (!road) return plan;

  const updatedWaypoints = waypoints.map((w, idx) => {
    const legKm = idx === 0 ? 0 : road!.legsKm[idx - 1] ?? w.legDistanceKm;
    const details = w.type === 'stop' ? stopText(w, legKm) : idx === 0 ? 'Departure Point' : `Return Point • ${miText(legKm)}`;
    return { ...w, legDistanceKm: legKm, details };
  });

  const estMinutes = road.driveMinutes + onSiteMinutes(plan.summary.stopCount, plan.summary.dropCount);
  return {
    waypoints: updatedWaypoints,
    routePath: road.routePath,
    summary: {
      stopCount: plan.summary.stopCount,
      dropCount: plan.summary.dropCount,
      totalDistanceKm: road.totalDistanceKm,
      estimatedMinutes: estMinutes,
      estimatedTimeLabel: formatDuration(estMinutes),
      isRoadRoute: true,
    },
  };
}
