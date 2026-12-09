import { Request, Response } from 'express';
import { ServiceItem } from './service.model';
import { Package } from './package.model';
import { listAddOns } from './catalog.addons';
import { byDisplayOrder } from './catalog.order';
import { MEDIA_ORDER_KEY, MediaSection, orderSections } from './catalog.mediaSections';
import { priceForSqFt, sqFtTiers, tiersForClient } from './catalog.mediaPricing';
import { AppSetting } from '../ops/ops.model';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';
import { isStaff } from '../../middlewares/roleGuard.middleware';

/**
 * What the Media Services order form offers, built from the catalog:
 * - Photography / Videography: `settings_service` items of the "Media Services", "Photography", "Videography" or "A La Carte Services" category (Items & Pricing → Services),
 *   split by `options.mediaGroup` when set, else by name / icon (video words → videography, photo words → photography).
 * - Media Packages: `Package` rows of the `media` category.
 * - Extras (Additional Services step): every service, from which the form offers only the Linked Services of the chosen
 *   services / package (matched by name), plus the `media_service` add-ons with a linked name. Extras are priced but do not lengthen the onsite appointment.
 * - A service with Variable pricing is priced by the Approx. Sq. Ft of the order (`tiers`; the server applies `sqFt`).
 * Duration of a service is `options.duration` (minutes). A package uses its own `durationMinutes`, else the summed
 * durations of the services named in its features, else the default.
 */
export type MediaGroup = 'photography' | 'videography' | 'package' | 'extra' | 'addon';
export type MediaOffering = {
  id: string;
  kind: 'service' | 'package' | 'addon';
  group: MediaGroup;
  name: string;
  price: number;
  description: string;
  imageUrl: string;
  features: string[];
  durationMinutes: number;
  linked: string[];
  /** Icon chosen in Service Setup (camera, video, drone, ...); '' for packages. */
  iconType: string;
  /** Icon per feature line (the service of the same name), '' when unknown. */
  featureIcons: string[];
  /** Video link of a service with "Add Video" on; the card thumbnail plays it. */
  videoUrl: string;
  /** Square-foot price tiers of a Variable service (`max` null = no upper limit); empty for a fixed price. */
  tiers: { min: number; max: number | null; price: number }[];
};

export const DEFAULT_MEDIA_DURATION = 60;
const VIDEO = /video|film|walk-?through|reel/i;
const PHOTO = /photo|hdr|twilight/i;
/** Service categories that belong to the Media Services form (the catalog has no fixed category list). */
const MEDIA_CATEGORY = /media|photograph|videograph|a la carte/i;
const A_LA_CARTE = /a la carte/i;
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const minutes = (v: unknown) => (Number(v) > 0 ? Math.round(Number(v)) : 0);

function serviceGroup(item: any): MediaGroup {
  const o = item.options || {};
  if (['photography', 'videography', 'extra'].includes(o.mediaGroup)) return o.mediaGroup;
  const cat = String(item.category || o.type || '');
  if (A_LA_CARTE.test(cat)) return 'extra';
  if (/photograph/i.test(cat)) return 'photography';
  if (/videograph/i.test(cat)) return 'videography';
  if (o.iconType === 'video' || VIDEO.test(item.name)) return 'videography';
  if (PHOTO.test(item.name) || o.iconType === 'camera') return 'photography';
  return 'extra';
}

/** Items limited to some agents or offices are only shown to them; staff see everything. An empty list means everyone. */
function canSee(user: any, visibility: unknown, agents: unknown, offices: unknown): boolean {
  if (isStaff(user)) return true;
  const v = norm(visibility || 'all');
  if (v !== 'agent' && v !== 'office') return true;
  const list = ((v === 'agent' ? agents : offices) as string[]) || [];
  if (!Array.isArray(list) || list.length === 0) return true;
  const mine = [user?.name, user?.office, user?.email, user?._id].map(norm).filter(Boolean);
  return list.some((entry) => mine.includes(norm(entry)));
}

export async function loadMediaOfferings(user: any, sqFt = 0) {
  const [services, packages, addOns, categories, orderSetting] = await Promise.all([
    ServiceItem.find({ type: 'settings_service', 'options.active': { $ne: false }, 'options.addOn': { $ne: true } }).sort({ price: 1 }).lean(),
    Package.find({ $or: [{ category: 'media' }, { category: { $exists: false } }] }).sort({ price: 1 }).lean(),
    listAddOns('media_service', user),
    ServiceItem.find({ type: 'service_category' }).sort({ createdAt: 1 }).lean(),
    AppSetting.findOne({ key: MEDIA_ORDER_KEY }).lean(),
  ]);
  // Lowest price first, unless a service/package has a Display Order (lower first, before the rest).
  services.sort(byDisplayOrder((s: any) => s.options?.displayOrder));
  packages.sort(byDisplayOrder((p: any) => p.displayOrder));
  // Every Service Category belongs to the form (the older "Media Services" style names still match by word).
  const categoryNames = new Set(categories.map((c: any) => norm(c.name)));
  const media = services.filter((s: any) => {
    const cat = String(s.category || s.options?.type || '');
    return categoryNames.has(norm(cat)) || MEDIA_CATEGORY.test(cat) || s.options?.mediaGroup;
  });
  const iconByName = new Map(media.map((s: any) => [norm(s.name), String(s.options?.iconType || '')]));
  const durationByName = new Map(media.map((s: any) => [norm(s.name), minutes(s.options?.duration) || DEFAULT_MEDIA_DURATION]));

  const fromService = (s: any): MediaOffering => {
    const tiers = s.options?.priceType === 'Variable' ? sqFtTiers(s.options, 'serviceRules') : [];
    return {
    id: String(s._id),
    kind: 'service',
    group: serviceGroup(s),
    name: s.name,
    price: priceForSqFt(tiers, sqFt, Number(s.price) || 0),
    description: s.description || s.options?.note || '',
    imageUrl: s.imageUrl || '',
    features: Array.isArray(s.options?.features) ? s.options.features.map(String).filter(Boolean) : [],
    durationMinutes: minutes(s.options?.duration) || DEFAULT_MEDIA_DURATION,
    linked: Array.isArray(s.options?.linkedServices) ? s.options.linkedServices.map((l: any) => String(l?.name || '')).filter(Boolean) : [],
    iconType: String(s.options?.iconType || ''),
    featureIcons: [],
    videoUrl: s.options?.addVideo ? String(s.options?.videoLink || '').trim() : '',
    tiers: tiersForClient(tiers),
    };
  };
  const fromPackage = (p: any): MediaOffering => {
    const features: string[] = (p.features || []).map((f: any) => String(typeof f === 'string' ? f : f?.name || '')).filter(Boolean);
    const summed = features.reduce((sum, f) => sum + (durationByName.get(norm(f)) || 0), 0);
    return {
      id: String(p._id),
      kind: 'package',
      group: 'package',
      name: p.title,
      price: Number(p.price) || 0,
      description: p.description || '',
      imageUrl: p.imageUrl || p.image || '',
      features,
      durationMinutes: minutes(p.durationMinutes) || summed || DEFAULT_MEDIA_DURATION,
      linked: (p.linkedServices || []).filter((l: any) => l?.active !== false).map((l: any) => String(l?.name || '')).filter(Boolean),
      iconType: '',
      featureIcons: features.map((f) => iconByName.get(norm(f)) || ''),
      videoUrl: '',
      tiers: [],
    };
  };

  const visible = media.filter((s: any) => canSee(user, s.options?.visibility, s.options?.agents, s.options?.offices));
  const visibleServices = visible.map(fromService);
  const packageOffers = packages
    .filter((p: any) => (p.category ? p.category === 'media' : !/open house|for sale|directional/i.test(String(p.title || ''))))
    .filter((p: any) => canSee(user, p.visibility, p.agents, p.offices))
    .map(fromPackage);
  // Form sections (Select Media step): one per Service Category, "A La Carte Services" included, plus the packages.
  const sectionMap = new Map<string, MediaSection>(
    categories.map((c: any) => [norm(c.name), { key: norm(c.name), title: c.name, imageUrl: c.imageUrl || '', items: [] }]),
  );
  visible.forEach((s: any, i: number) => {
    const name = String(s.category || s.options?.type || 'Media Services').trim();
    if (!sectionMap.has(norm(name))) sectionMap.set(norm(name), { key: norm(name), title: name, imageUrl: '', items: [] });
    sectionMap.get(norm(name))!.items.push(visibleServices[i]);
  });
  const sections = orderSections(
    [...sectionMap.values(), { key: 'packages', title: 'Media Packages', imageUrl: '', items: packageOffers }],
    orderSetting?.value,
  );
  return {
    sections,
    photography: visibleServices.filter((s) => s.group === 'photography'),
    videography: visibleServices.filter((s) => s.group === 'videography'),
    packages: packageOffers,
    // Every service; the Additional Services step offers only the Linked Services of the chosen ones (by name).
    extras: visibleServices,
    addOns: addOns.map(
      (a): MediaOffering => ({
        id: a.id,
        kind: 'addon',
        group: 'addon',
        name: a.name,
        price: a.price,
        description: a.description,
        imageUrl: a.imageUrl,
        features: [],
        durationMinutes: 0,
        linked: [],
        iconType: '',
        featureIcons: [],
        videoUrl: '',
        tiers: [],
      })
    ),
  };
}

const ids = (raw: unknown): string[] =>
  Array.from(new Set((Array.isArray(raw) ? raw : raw ? [raw] : []).map((v) => String(v ?? '').trim()).filter(Boolean)));

/**
 * Prices a media selection on the server: `{ packageId?, serviceIds[], extraServiceIds[], addOnIds[] }`.
 * Every id must be an offering this user can order; the onsite duration is the package plus the chosen services.
 */
export async function resolveMediaSelection(raw: any, user: any, sqFt = 0) {
  const sel = raw && typeof raw === 'object' ? raw : {};
  const offers = await loadMediaOfferings(user, sqFt);
  const pick = (list: MediaOffering[], wanted: string[]) =>
    wanted.map((id) => {
      const hit = list.find((o) => o.id === id);
      if (!hit) throw new AppError('One of the selected media services is not available.', 400);
      return hit;
    });
  const pkg = pick(offers.packages, ids(sel.packageId).slice(0, 1));
  const services = pick(offers.sections.flatMap((s) => s.items).filter((o) => o.kind === 'service'), ids(sel.serviceIds));
  // A service already chosen as the main service is not charged twice as an a la carte item.
  const extras = pick(offers.extras, ids(sel.extraServiceIds).filter((id) => !services.some((s) => s.id === id)));
  const addOns = pick(offers.addOns, ids(sel.addOnIds));
  if (pkg.length + services.length === 0) {
    throw new AppError('Choose a photography or videography service, or a media package.', 400);
  }
  const line = (o: MediaOffering, timed: boolean) => ({
    id: o.id,
    kind: o.kind,
    group: o.group,
    name: o.name,
    price: o.price,
    durationMinutes: timed ? o.durationMinutes : 0,
  });
  // Only the package and the main services take onsite time; a la carte items and add-ons are priced only.
  const lines = [...pkg.map((o) => line(o, true)), ...services.map((o) => line(o, true)), ...extras.map((o) => line(o, false)), ...addOns.map((o) => line(o, false))];
  return {
    packageId: pkg[0]?.id || '',
    serviceIds: services.map((s) => s.id),
    extraServiceIds: extras.map((s) => s.id),
    addOnIds: addOns.map((s) => s.id),
    lines,
    subtotal: Number(lines.reduce((sum, l) => sum + l.price, 0).toFixed(2)),
    durationMinutes: lines.reduce((sum, l) => sum + l.durationMinutes, 0) || DEFAULT_MEDIA_DURATION,
  };
}

export const getMediaOfferings = asyncHandler(async (req: Request, res: Response) => {
  const data = await loadMediaOfferings((req as any).user);
  return ApiResponse.success(res, 200, 'Media offerings retrieved', data);
});
