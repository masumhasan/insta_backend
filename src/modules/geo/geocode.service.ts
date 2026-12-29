import { googleEnabled, googleGeocode } from './google.service';

export type GeocodeResult = {
  lat: number;
  lng: number;
  label: string;
  city: string;
  zip: string;
  /** 2-letter state code and county name (no "County" suffix needed), when the provider gives them. Used for sales tax regions. */
  state?: string;
  county?: string;
  /** address = house number matched, street = street matched only, area = city/ZIP level */
  precision: 'address' | 'street' | 'area';
};

const cache = new Map<string, { at: number; value: GeocodeResult | null }>();
const TTL_MS = 24 * 60 * 60 * 1000;

const normalise = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Looser searches for an address Google cannot match as written: its ZIP code, then its last two comma parts (city, state). */
export function looserQueries(address: string): string[] {
  const zip = (address.match(/\b\d{5}\b/g) || []).pop();
  const parts = address.split(',').map((p) => p.trim()).filter(Boolean);
  const tail = parts.length > 2 ? parts.slice(-2).join(', ') : '';
  return [zip, tail].filter((q): q is string => !!q && q !== address);
}

/**
 * Looks an address up with Google and returns the best match with its precision, or null when nothing was found.
 * Throws when Google is not configured or fails (timeout, quota, rejected key): failures are never cached, real misses are cached for a day.
 */
export async function geocodeAddress(rawAddress: string): Promise<GeocodeResult | null> {
  const address = normalise(String(rawAddress || ''));
  if (address.length < 5) return null;
  if (!googleEnabled()) throw new Error('GOOGLE_MAPS_API_KEY is not set');

  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  let value = await googleGeocode(address);
  if (!value) {
    // No exact match: try the ZIP, then the city/state, and pin the area (flagged precision "area") instead of leaving the address unmapped.
    for (const q of looserQueries(address)) {
      const found = await googleGeocode(q);
      if (found) {
        value = { ...found, precision: 'area' };
        break;
      }
    }
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Runs async work over items with a small concurrency limit (stay inside the Google quota). */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
