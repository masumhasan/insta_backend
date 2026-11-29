import { findOrderableAddOns } from '../catalog/catalog.addons';
import { AppError } from '../../utils/apiError';

/**
 * "Order Other Service": the services ticked on the form are the "Other Services" add-ons of the catalog
 * (Items & Pricing → Add-Ons). Each id is checked against what this user may order and priced from the catalog;
 * a price of 0 means the sign company quotes it after review.
 */
export async function priceOtherServices(raw: unknown, user: any) {
  const ids = (Array.isArray(raw) ? raw : []).map((s: any) => String(s?.id ?? s?._id ?? s ?? '').trim()).filter(Boolean);
  if (ids.length === 0) throw new AppError('Select at least one service.', 400);
  const rows = await findOrderableAddOns(ids, 'other_services', user);
  const services = rows.map((r: any) => ({ id: String(r._id), name: String(r.name || ''), price: Number(r.price) || 0 }));
  return { services, subtotal: Number(services.reduce((s, x) => s + x.price, 0).toFixed(2)) };
}
