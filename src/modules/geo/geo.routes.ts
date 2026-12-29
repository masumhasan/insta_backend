import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../../middlewares/auth.middleware';
import { ApiResponse } from '../../utils/apiResponse';
import { AppError } from '../../utils/apiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { geocodeAddress } from './geocode.service';
import { googleAreaFit, googleEnabled, googleSuggest, Suggestion } from './google.service';

const router = Router();
router.use(authenticate);
router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));

const cache = new Map<string, { at: number; data: Suggestion[] }>();
// Addresses barely change, and each serverless instance has its own cache, so keep entries a long time.
const TTL = 24 * 60 * 60_000;
/** Address lookup/autocomplete: Google Places only (503 without the key). */
router.get(
  '/autocomplete',
  asyncHandler(async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 120);
    if (q.length < 3) return ApiResponse.success(res, 200, 'Suggestions', []);

    const key = q.toLowerCase();
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return ApiResponse.success(res, 200, 'Suggestions', hit.data);

    if (!googleEnabled()) throw new AppError('Google lookup is not configured.', 503);
    // A Google hiccup answers empty and is not cached.
    const data = await googleSuggest(q).catch(() => null);
    if (!data) return ApiResponse.success(res, 200, 'Suggestions', []);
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

/** One typed address -> map point, so a form's map can move to it. null when it cannot be found. */
router.get(
  '/geocode',
  asyncHandler(async (req: Request, res: Response) => {
    const hit = await geocodeAddress(String(req.query.address || '').slice(0, 200)).catch(() => null);
    return ApiResponse.success(res, 200, 'Location', hit && { lat: hit.lat, lng: hit.lng });
  })
);

export const geoRoutes = router;
