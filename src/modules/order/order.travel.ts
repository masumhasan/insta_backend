import { ServiceItem } from '../catalog/service.model';
import { geocodeAddress } from '../geo/geocode.service';
import { realAddress } from './order.tax';

export type TravelArea = { name: string; lat: number; lng: number; radiusMiles: number; charges: { toMiles: number; fee: number }[] };
export type TravelFee = { fee: number; miles: number; areaName: string };
export const NO_TRAVEL_FEE: TravelFee = { fee: 0, miles: 0, areaName: '' };

const toRad = (d: number) => (d * Math.PI) / 180;

/** Straight-line distance in miles (great circle). */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(toRad(b.lat - a.lat) / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The fee for a property `miles` from each area's centre: the first distance band that reaches it (a band with "to 0" is a flat fee).
 * Outside an area's radius, or past its last band, that area does not apply. Of the areas that do, the nearest centre wins.
 * shortcut: straight-line miles and radius zones only (Polygon / Zip Code fences are priced as radius), upgrade to road distance if asked.
 */
export function travelFeeFromAreas(point: { lat: number; lng: number }, areas: TravelArea[]): TravelFee {
  let best: (TravelFee & { d: number }) | null = null;
  for (const a of areas) {
    const d = milesBetween(point, a);
    if (a.radiusMiles > 0 && d > a.radiusMiles) continue;
    const band = [...a.charges].sort((x, y) => (x.toMiles || Infinity) - (y.toMiles || Infinity)).find((c) => !c.toMiles || d <= c.toMiles);
    if (band && (!best || d < best.d)) best = { fee: band.fee, miles: Math.round(d * 10) / 10, areaName: a.name, d };
  }
  return best ? { fee: best.fee, miles: best.miles, areaName: best.areaName } : NO_TRAVEL_FEE;
}

/** Active Service Areas that have a centre pin and distance bands (the Service Areas screen under Items & Pricing). */
async function loadAreas(): Promise<TravelArea[]> {
  const rows = await ServiceItem.find({ type: 'trip_charge', 'options.coordinates.lat': { $exists: true } }).lean();
  return rows
    .map((r: any) => ({ r, o: r.options || {} }))
    .filter(({ o }) => o.status !== 'inactive' && Number(o.coordinates?.lat) && Number(o.coordinates?.lng) && Array.isArray(o.charges))
    .map(({ r, o }) => ({
      name: r.name,
      lat: Number(o.coordinates.lat),
      lng: Number(o.coordinates.lng),
      radiusMiles: Number(o.radiusMiles) || 0,
      charges: o.charges.map((c: any) => ({ toMiles: Number(c.toMiles) || 0, fee: Number(c.fee) || 0 })),
    }));
}

/** Travel fee for a property address. Zero (never an error) when there is no area, no pin for the address, or the geocoder is slow. */
export async function travelFeeForAddress(address: unknown): Promise<TravelFee> {
  const text = String(address || '').trim();
  if (!realAddress(text)) return NO_TRAVEL_FEE;
  const areas = await loadAreas();
  if (!areas.length) return NO_TRAVEL_FEE;
  const g = await Promise.race([geocodeAddress(text), new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500))]).catch(() => null);
  return g ? travelFeeFromAreas(g, areas) : NO_TRAVEL_FEE;
}
