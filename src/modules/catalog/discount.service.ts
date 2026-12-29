import mongoose from 'mongoose';
import { DiscountRule, DISCOUNT_TARGET_TYPES } from './discount.model';
import { Package } from './package.model';
import { loadMediaOfferings } from './catalog.media';
import { Inventory } from '../inventory/inventory.model';
import { User } from '../auth/user.model';
import { SERVICE_TYPES } from '../order/order.revenueBreakdown';
import { AppError } from '../../utils/apiError';
import { pageMeta, pageParams } from '../../utils/paginate';

export type ServiceOption = { group: string; label: string; value: string };

/** The "service" drop-down of a discount, built from live data (a new package, service or post type appears by itself). */
export async function listServiceOptions(): Promise<ServiceOption[]> {
  const staff = { role: 'Admin' };
  const [media, packages, posts] = await Promise.all([
    loadMediaOfferings(staff),
    Package.find({ category: { $in: ['for_sale', 'open_house'] } }).sort({ title: 1 }).select('title category').lean(),
    Inventory.distinct('product', { itemType: /^sign post$/i }),
  ]);
  const opt = (group: string, label: string, value: string): ServiceOption => ({ group, label, value });
  const pkgs = (cat: string) => (packages as any[]).filter((p) => p.category === cat).map((p) => opt(cat === 'for_sale' ? 'For Sale Directionals - Packages' : 'Open House Services - Packages', p.title, `package:${p._id}`));
  return [
    opt('All services', 'Every service', 'all'),
    ...SERVICE_TYPES.map((t) => opt('Service types (whole order)', t, `type:${t}`)),
    ...(posts as string[]).filter(Boolean).sort((a, b) => a.localeCompare(b)).map((p) => opt('Sign Installation - Post Types', p, `post:${p}`)),
    ...pkgs('for_sale'),
    ...pkgs('open_house'),
    ...media.photography.map((o) => opt('Media Services - Photography Services', o.name, `service:${o.id}`)),
    ...media.videography.map((o) => opt('Media Services - Videographer Services', o.name, `service:${o.id}`)),
    ...media.packages.map((o) => opt('Media Services - Media Packages', o.name, `package:${o.id}`)),
    ...[...media.extras, ...media.addOns].map((o) => opt('Media Services - A La Carte Services', o.name, `service:${o.id}`)),
  ];
}

/** Agents and offices a discount can be given to. */
export async function listDiscountTargets() {
  const [agents, offices] = await Promise.all([
    User.find({ role: 'Agent', status: { $nin: ['blocked', 'rejected', 'pending_approval'] } }).select('name email').sort({ name: 1 }).lean(),
    User.distinct('office', { office: { $nin: ['', null] } }),
  ]);
  return {
    agents: (agents as any[]).map((a) => ({ id: String(a._id), label: a.name, email: a.email || '' })),
    offices: (offices as string[]).sort((a, b) => a.localeCompare(b)),
  };
}

const view = (d: any) => ({
  id: String(d._id),
  name: d.name,
  targetType: d.targetType,
  targets: d.targets || [],
  targetLabels: d.targetLabels || [],
  serviceKey: d.serviceKey,
  serviceLabel: d.serviceLabel,
  discountType: d.discountType,
  discountValue: d.discountValue,
  validUntil: d.validUntil || null,
  status: d.status,
  createdAt: d.createdAt,
});

async function clean(payload: any) {
  const targetType = String(payload.targetType || '');
  if (!(DISCOUNT_TARGET_TYPES as readonly string[]).includes(targetType)) throw new AppError('Choose Agent, Office or All customers.', 400);
  const value = Number(payload.discountValue);
  const discountType = payload.discountType === 'fixed' ? 'fixed' : 'percentage';
  if (!Number.isFinite(value) || value <= 0) throw new AppError('Enter a discount greater than zero.', 400);
  if (discountType === 'percentage' && value > 100) throw new AppError('A percentage discount cannot be more than 100.', 400);

  const options = await listServiceOptions();
  const service = options.find((o) => o.value === String(payload.serviceKey || ''));
  if (!service) throw new AppError('Choose a service from the list.', 400);

  let targets: string[] = [];
  let targetLabels: string[] = [];
  if (targetType !== 'all') {
    const wanted: string[] = Array.from(new Set((Array.isArray(payload.targets) ? payload.targets : []).map((t: unknown) => String(t || '').trim()).filter(Boolean)));
    if (!wanted.length) throw new AppError(`Choose at least one ${targetType}.`, 400);
    const known = await listDiscountTargets();
    if (targetType === 'agent') {
      const agents = known.agents.filter((a) => wanted.includes(a.id));
      if (agents.length !== wanted.length || wanted.some((w) => !mongoose.isValidObjectId(w))) throw new AppError('One of the chosen agents was not found.', 400);
      targets = agents.map((a) => a.id);
      targetLabels = agents.map((a) => a.label);
    } else {
      const offices = known.offices.filter((o) => wanted.some((w) => w.toLowerCase() === o.toLowerCase()));
      if (offices.length !== wanted.length) throw new AppError('One of the chosen offices was not found.', 400);
      targets = offices;
      targetLabels = offices;
    }
  }
  const validUntil = payload.validUntil ? new Date(payload.validUntil) : undefined;
  if (validUntil && Number.isNaN(validUntil.getTime())) throw new AppError('The end date is not valid.', 400);
  return {
    name: String(payload.name || '').trim().slice(0, 120) || `${targetType === 'all' ? 'All customers' : targetLabels.join(', ')} - ${service.label}`,
    targetType,
    targets,
    targetLabels,
    serviceKey: service.value,
    serviceLabel: service.label,
    discountType,
    discountValue: value,
    validUntil: validUntil || null,
    status: payload.status === 'inactive' ? 'inactive' : 'active',
  };
}

export class DiscountService {
  static async list(query: any = {}) {
    const paging = pageParams(query);
    const term = String(query.search || '').trim();
    const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const filter = term ? { $or: [{ name: rx }, { serviceLabel: rx }, { targetLabels: rx }] } : {};
    const find = DiscountRule.find(filter).sort({ createdAt: -1, _id: -1 });
    if (paging) find.skip(paging.skip).limit(paging.limit);
    const [rules, total] = await Promise.all([find.lean(), paging ? DiscountRule.countDocuments(filter) : 0]);
    return { data: rules.map(view), meta: paging ? pageMeta(total, paging) : undefined };
  }
  static async create(payload: any) {
    return view(await DiscountRule.create(await clean(payload)));
  }
  static async update(id: string, payload: any) {
    const existing: any = await DiscountRule.findById(id).lean();
    if (!existing) throw new AppError('Discount not found.', 404);
    // A bare { status } toggles the rule; anything else is validated as a whole.
    const data = Object.keys(payload || {}).every((k) => k === 'status') ? { status: payload.status === 'inactive' ? 'inactive' : 'active' } : await clean({ ...existing, targets: existing.targets, ...payload });
    return view(await DiscountRule.findByIdAndUpdate(id, { $set: data }, { new: true }).lean());
  }
  static async remove(id: string) {
    const gone = await DiscountRule.findByIdAndDelete(id);
    if (!gone) throw new AppError('Discount not found.', 404);
  }
}
