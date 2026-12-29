import { config } from '../../config/env';
import type { GeocodeResult } from './geocode.service';

/**
 * Google Maps Platform client (Geocoding, Places New, Routes). Server-side only: the key never reaches a browser.
 * Every call throws on failure so callers can handle the outage; a genuine "no match" returns null / [].
 */
export const googleEnabled = () => !!config.googleMapsKey;

const TIMEOUT = 6000;
/** Typeahead needs an answer fast: one shared deadline for the autocomplete call and its place lookups. */
const SUGGEST_TIMEOUT = 3000;

async function gfetch(url: string, init: RequestInit & { fieldMask?: string } = {}): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Goog-Api-Key': config.googleMapsKey };
  if (init.fieldMask) headers['X-Goog-FieldMask'] = init.fieldMask;
  const res = await fetch(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(TIMEOUT) });
  const body: any = await res.json().catch(() => ({}));
  // Never echo the provider message: it can quote request details. Status alone is enough to debug.
  if (!res.ok) throw new Error(`Google responded ${res.status} ${body?.error?.status || ''}`.trim());
  return body;
}

const part = (components: any[], type: string, short = false): string => {
  const c = (components || []).find((x: any) => (x.types || []).includes(type));
  return c ? String((short ? c.short_name ?? c.shortText : c.long_name ?? c.longText) || '') : '';
};

/** Geocoding API. Precision: address = house/premise matched, street = street or intersection only, area = anything coarser. */
export async function googleGeocode(address: string): Promise<GeocodeResult | null> {
  // The Geocoding API only takes the key as a query parameter. The URL is never logged or put in an error message.
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&components=country:US&key=${encodeURIComponent(config.googleMapsKey)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
  const body: any = await res.json();
  if (body.status === 'ZERO_RESULTS') return null;
  if (body.status !== 'OK') throw new Error(`Google geocode ${body.status}`);
  const r = body.results[0];
  const types: string[] = r.types || [];
  if (types.includes('country')) return null; // unparseable input: Google answers with the middle of the US
  const precision: GeocodeResult['precision'] = types.some((t) => ['street_address', 'premise', 'subpremise'].includes(t))
    ? 'address'
    : types.some((t) => ['route', 'intersection'].includes(t))
    ? 'street'
    : 'area';
  const c = r.address_components || [];
  return {
    lat: r.geometry.location.lat,
    lng: r.geometry.location.lng,
    label: r.formatted_address || address,
    city: part(c, 'locality') || part(c, 'sublocality') || part(c, 'administrative_area_level_2'),
    zip: part(c, 'postal_code'),
    state: part(c, 'administrative_area_level_1', true),
    county: part(c, 'administrative_area_level_2'),
    precision,
  };
}

export type AreaFit = { label: string; lat: number; lng: number; radiusMiles: number; bounds: { north: number; south: number; east: number; west: number } | null };

const toRad = (d: number) => (d * Math.PI) / 180;
const miles = (aLat: number, aLng: number, bLat: number, bLng: number) => {
  const h = Math.sin(toRad(bLat - aLat) / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(toRad(bLng - aLng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
};

/** City / ZIP lookup for service areas: Google gives the place centre and its bounding box; the radius is the centre-to-corner distance (a circle that covers the box). shortcut: Google returns a box, not the real outline polygon. */
export async function googleAreaFit(q: string): Promise<AreaFit | null> {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(q)}&components=country:US&key=${encodeURIComponent(config.googleMapsKey)}`;
  const body: any = await (await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) })).json();
  if (body.status === 'ZERO_RESULTS') return null;
  if (body.status !== 'OK') throw new Error(`Google geocode ${body.status}`);
  const r = body.results[0];
  if ((r.types || []).includes('country')) return null;
  const { lat, lng } = r.geometry.location;
  const vp = r.geometry.bounds || r.geometry.viewport;
  const bounds = vp ? { north: vp.northeast.lat, south: vp.southwest.lat, east: vp.northeast.lng, west: vp.southwest.lng } : null;
  const radius = bounds ? Math.max(miles(lat, lng, bounds.north, bounds.east), miles(lat, lng, bounds.south, bounds.west)) : 5;
  return { label: r.formatted_address || q, lat, lng, radiusMiles: Math.max(1, Math.round(radius)), bounds };
}

export type Suggestion = {
  label: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  lat: number;
  lng: number;
};

const details = new Map<string, Suggestion | null>();

/** Place Details (New) for one prediction: structured address plus coordinates. Cached per place id. */
async function placeToSuggestion(placeId: string, signal: AbortSignal): Promise<Suggestion | null> {
  if (details.has(placeId)) return details.get(placeId)!;
  const p = await gfetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    fieldMask: 'formattedAddress,location,addressComponents',
    signal,
  });
  const c = (p.addressComponents || []) as any[];
  const street = [part(c, 'street_number'), part(c, 'route')].filter(Boolean).join(' ');
  const out: Suggestion | null =
    p.location && p.formattedAddress
      ? {
          label: String(p.formattedAddress),
          street: street || String(p.formattedAddress).split(',')[0],
          city: part(c, 'locality') || part(c, 'sublocality') || part(c, 'administrative_area_level_2'),
          state: part(c, 'administrative_area_level_1', true),
          zip: part(c, 'postal_code'),
          country: 'United States',
          lat: p.location.latitude,
          lng: p.location.longitude,
        }
      : null;
  if (details.size > 2000) details.clear();
  details.set(placeId, out);
  return out;
}

/** Places Autocomplete (New), US only, biased to Dallas like the old provider. shortcut: no session token, so each pick bills as separate calls; add one if volume grows. */
export async function googleSuggest(q: string): Promise<Suggestion[]> {
  const signal = AbortSignal.timeout(SUGGEST_TIMEOUT);
  const body = await gfetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      input: q,
      includedRegionCodes: ['us'],
      locationBias: { circle: { center: { latitude: 32.78, longitude: -96.8 }, radius: 50000 } },
    }),
  });
  const ids: string[] = (body.suggestions || []).map((s: any) => s.placePrediction?.placeId).filter(Boolean).slice(0, 6);
  const rows = await Promise.all(ids.map((id) => placeToSuggestion(id, signal).catch(() => null)));
  return rows.filter((s): s is Suggestion => !!s);
}

export type RoadRoute = { routePath: [number, number][]; legsKm: number[]; totalDistanceKm: number; driveMinutes: number };

const MAX_POINTS = 27; // origin + 25 stops in between + destination, the Routes API limit for one request
const MAX_CHUNKS = 4; // bounds the Routes calls (and cost) per plan

/** Splits a long plan into drives of at most MAX_POINTS; each drive starts where the previous one ended. */
export function chunkPoints<T>(points: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < points.length - 1; i += MAX_POINTS - 1) out.push(points.slice(i, i + MAX_POINTS));
  return out;
}

/** Road route through all points in order. Long plans are driven in chunks and stitched; null when any chunk fails. */
export async function googleRoute(points: { lat: number; lng: number }[]): Promise<RoadRoute | null> {
  const chunks = chunkPoints(points);
  if (!chunks.length || chunks.length > MAX_CHUNKS) return null;
  const parts = await Promise.all(chunks.map(routeChunk));
  if (parts.some((r) => !r)) return null;
  const [first, ...rest] = parts as RoadRoute[];
  return rest.reduce<RoadRoute>(
    (acc, r) => ({
      routePath: [...acc.routePath, ...r.routePath.slice(1)], // the first point repeats the previous chunk's last
      legsKm: [...acc.legsKm, ...r.legsKm],
      totalDistanceKm: Number((acc.totalDistanceKm + r.totalDistanceKm).toFixed(1)),
      driveMinutes: acc.driveMinutes + r.driveMinutes,
    }),
    first
  );
}

/** Routes API: one drive from the first to the last point through the ones between. */
async function routeChunk(points: { lat: number; lng: number }[]): Promise<RoadRoute | null> {
  const wp = (p: { lat: number; lng: number }) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const body = await gfetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    fieldMask: 'routes.distanceMeters,routes.duration,routes.polyline.geoJsonLinestring,routes.legs.distanceMeters',
    body: JSON.stringify({
      origin: wp(points[0]),
      destination: wp(points[points.length - 1]),
      intermediates: points.slice(1, -1).map(wp),
      travelMode: 'DRIVE',
      polylineEncoding: 'GEO_JSON_LINESTRING',
    }),
  });
  const best = body.routes?.[0];
  const coords: [number, number][] | undefined = best?.polyline?.geoJsonLinestring?.coordinates;
  if (!coords?.length) return null;
  return {
    routePath: coords.map(([lng, lat]) => [lat, lng] as [number, number]),
    legsKm: (best.legs || []).map((l: any) => Number(((l.distanceMeters || 0) / 1000).toFixed(1))),
    totalDistanceKm: Number(((best.distanceMeters || 0) / 1000).toFixed(1)),
    driveMinutes: Math.round(parseInt(String(best.duration || '0'), 10) / 60),
  };
}
