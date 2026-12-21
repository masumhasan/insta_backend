import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../../middlewares/auth.middleware';
import { ApiResponse } from '../../utils/apiResponse';
import { AppError } from '../../utils/apiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { photonSearch } from './geocode.service';
import { googleAreaFit, googleEnabled, googleSuggest, Suggestion } from './google.service';

const router = Router();
router.use(authenticate);
router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));

const cache = new Map<string, { at: number; data: Suggestion[] }>();
// Addresses barely change, and each serverless instance has its own cache, so keep entries a long time.
const TTL = 24 * 60 * 60_000;
const PHOTON_TIMEOUT = 3000;
const BIAS = '&lat=32.78&lon=-96.8';

const toSuggestion = (f: any): Suggestion | null => {
  const p = f?.properties || {};
  const [lng, lat] = f?.geometry?.coordinates || [];
  const street = [p.housenumber, p.street || p.name].filter(Boolean).join(' ').trim();
  if (!street || typeof lat !== 'number') return null;
  const city = p.city || p.town || p.village || p.county || '';
  const state = p.state || '';
  const zip = p.postcode || '';
  const label = [street, city, [state, zip].filter(Boolean).join(' ').trim(), p.country].filter(Boolean).join(', ');
  return { label, street, city, state, zip, country: p.country || '', lat, lng };
};

/** Address lookup/autocomplete: Google Places when the key is set (Photon / OpenStreetMap when it errors or is not configured). */
router.get(
  '/autocomplete',
  asyncHandler(async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 120);
    if (q.length < 3) return ApiResponse.success(res, 200, 'Suggestions', []);

    const key = q.toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return ApiResponse.success(res, 200, 'Suggestions', hit.data);

    let data: Suggestion[] = googleEnabled() ? await googleSuggest(q).catch(() => []) : [];
    if (!data.length) {
      try {
        const usOnly = (s: Suggestion | null): s is Suggestion => !!s && /united states|^usa?$/i.test(s.country);
        // OpenStreetMap often lacks house numbers, so "5800 Legacy Dr Plano" may only match the street. Look the street
        // up without the number (in parallel, so the wait is one request, not two) and put the typed number back in
        // front. A street must contain the typed street name (the provider's fuzzy matching otherwise offers unrelated streets).
        const numbered = q.match(/^(\d+[a-z]?)\s+(.{3,})$/i);
        const [found, streetRows] = await Promise.all([
          photonSearch(q, 6, BIAS, PHOTON_TIMEOUT),
          numbered ? photonSearch(numbered[2], 6, `${BIAS}&osm_tag=highway`, PHOTON_TIMEOUT).catch(() => []) : Promise.resolve([]),
        ]);
        data = found.map(toSuggestion).filter(usOnly);
        if (numbered) {
          const [, num, rest] = numbered;
          const nameWord = (rest.match(/[a-z]{3,}/i)?.[0] || '').toLowerCase();
          const exact = data.filter((s) => s.street.startsWith(`${num} `));
          // Only when no house-level match exists; a failed street lookup must not drop the exact matches.
          const streets = exact.length
            ? []
            : streetRows
                .map(toSuggestion)
                .filter(usOnly)
                .filter((s) => !/^\d/.test(s.street) && s.street.toLowerCase().includes(nameWord))
                .map((s) => {
                  const street = `${num} ${s.street}`;
                  return { ...s, street, label: s.label.replace(s.street, street) };
                });
          data = [...exact, ...streets];
        }
        data = data.filter((s, i, all) => all.findIndex((x) => x.label === s.label) === i).slice(0, 8);
      } catch {
        // Provider hiccup: answer empty but do not cache it.
        return ApiResponse.success(res, 200, 'Suggestions', []);
      }
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), data });
    return ApiResponse.success(res, 200, 'Suggestions', data);
  })
);

/** Service-area helper: a city or ZIP code -> centre, bounding box and a radius that covers it (Google only, 503 without the key). */
router.get(
  '/area',
  asyncHandler(async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q.length < 3) throw new AppError('Enter a city or ZIP code.', 400);
    if (!googleEnabled()) throw new AppError('Google lookup is not configured.', 503);
    const area = await googleAreaFit(q).catch(() => { throw new AppError('Google could not look that up. Try again.', 502); });
    if (!area) throw new AppError('No match found for that city or ZIP code.', 404);
    return ApiResponse.success(res, 200, 'Service area', area);
  })
);

export const geoRoutes = router;
