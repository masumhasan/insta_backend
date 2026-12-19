import { AppError } from '../../utils/apiError';

/**
 * The Service Areas screen saves its zone details (centre pin, radius, distance bands) on a `trip_charge` item.
 * The schema has no such columns, so they are kept in `options` and flattened again when the list is read.
 */
const AREA_KEYS = [
  'coordinates', 'geofenceType', 'radiusMiles', 'differentTimezone', 'timezone', 'tripFeeChargeType', 'charges',
  'photographerFeeType', 'photographerFees', 'perServicePhotographerFees', 'linkedTechnicians', 'hasAdvancedPricing',
  'advancedPricing', 'serviceTypeNote', 'status',
];

const cleanCharges = (charges: any) => {
  if (!Array.isArray(charges)) throw new AppError('Distance charges must be a list.', 400);
  return charges.map((c: any) => {
    const [fromMiles, toMiles, fee] = [c?.fromMiles, c?.toMiles, c?.fee].map((n) => Number(n) || 0);
    if (fromMiles < 0 || toMiles < 0 || fee < 0) throw new AppError('Distance charges cannot be negative.', 400);
    return { id: String(c?.id || ''), fromMiles, toMiles, fee };
  });
};

/** Moves the zone fields out of a create/update body into `options` (merged over the item's current options). */
export function packServiceArea(data: Record<string, any>, current: Record<string, any> = {}) {
  const picked = Object.fromEntries(AREA_KEYS.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));
  AREA_KEYS.forEach((k) => delete data[k]);
  if (!Object.keys(picked).length) return;
  if (picked.charges !== undefined) picked.charges = cleanCharges(picked.charges);
  data.options = { ...current, ...(data.options || {}), ...picked };
}

export const serviceAreaFields = (options: any) =>
  Object.fromEntries(AREA_KEYS.filter((k) => options?.[k] !== undefined).map((k) => [k, options[k]]));
