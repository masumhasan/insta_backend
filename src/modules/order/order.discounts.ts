import { DiscountRule } from '../catalog/discount.model';
import { Package } from '../catalog/package.model';
import { User } from '../auth/user.model';
import { round2 } from './order.postMath';

/**
 * Standing agent / office discounts (Items & Pricing > Discounts), applied by the server when a customer places an
 * order. The discount base is the part of the order the rule's service covers; when several rules fit, the single
 * best one applies (they do not stack). Pure maths live in `bestDiscount` so `scripts/testPricing.ts` can check them.
 */
export type DiscountRuleLike = {
  id?: string;
  name?: string;
  targetType: 'agent' | 'office' | 'all';
  targets: string[];
  serviceKey: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  validUntil?: Date | string | null;
  status?: string;
};
export type OrderParts = {
  orderType: string;
  subtotal: number;
  /** Install posts: name and what the post (install fee + its items) costs. */
  posts?: { name: string; total: number }[];
  /** Packages and services on the order with their price (media lines, the directionals package). */
  items?: { kind: 'package' | 'service'; id: string; price: number }[];
};
export type Customer = { id: string; office: string };

const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function ruleAppliesTo(rule: DiscountRuleLike, who: Customer, now = new Date()): boolean {
  if (rule.status && rule.status !== 'active') return false;
  if (rule.validUntil && new Date(rule.validUntil).getTime() < now.getTime()) return false;
  if (rule.targetType === 'all') return true;
  if (rule.targetType === 'agent') return rule.targets.some((t) => same(t, who.id));
  return !!who.office && rule.targets.some((t) => same(t, who.office));
}

/** What part of the order this service key covers. */
export function baseFor(serviceKey: string, order: OrderParts): number {
  const [kind, ...rest] = String(serviceKey).split(':');
  const value = rest.join(':');
  if (kind === 'all') return order.subtotal;
  if (kind === 'type') return same(value, order.orderType) ? order.subtotal : 0;
  if (kind === 'post') return round2((order.posts || []).filter((p) => same(p.name, value)).reduce((s, p) => s + p.total, 0));
  if (kind === 'package' || kind === 'service') {
    return round2((order.items || []).filter((i) => i.kind === kind && same(i.id, value)).reduce((s, i) => s + i.price, 0));
  }
  return 0;
}

export function bestDiscount(rules: DiscountRuleLike[], who: Customer, order: OrderParts, now = new Date()) {
  let best: { ruleId: string; name: string; amount: number } | null = null;
  for (const rule of rules) {
    if (!ruleAppliesTo(rule, who, now)) continue;
    const base = baseFor(rule.serviceKey, order);
    if (base <= 0) continue;
    const value = Number(rule.discountValue) || 0;
    const amount = round2(Math.min(base, rule.discountType === 'percentage' ? (base * value) / 100 : value));
    if (amount > 0 && (!best || amount > best.amount)) best = { ruleId: String(rule.id || ''), name: rule.name || rule.serviceKey, amount };
  }
  return best;
}

/** Collects what the order contains from its (already server-validated) specifications. */
async function partsOf(orderType: string, subtotal: number, specs: any): Promise<OrderParts> {
  const posts = (Array.isArray(specs?.postSetups) ? specs.postSetups : []).map((s: any) => ({ name: String(s?.postName || ''), total: Number(s?.total) || 0 }));
  const items: NonNullable<OrderParts['items']> = (Array.isArray(specs?.media?.lines) ? specs.media.lines : [])
    .filter((l: any) => l?.id)
    .map((l: any) => ({ kind: l.kind === 'package' ? 'package' : 'service', id: String(l.id), price: Number(l.price) || 0 }));
  // Directionals / Open House: the chosen package is read from the catalog, never from the price the browser sent.
  const pkgId = String(specs?.package?.id || '');
  if (pkgId && /^[0-9a-fA-F]{24}$/.test(pkgId)) {
    const pkg: any = await Package.findById(pkgId).select('price').lean();
    if (pkg) items.push({ kind: 'package', id: pkgId, price: Number(pkg.price) || 0 });
  }
  return { orderType, subtotal, posts, items };
}

/** The standing discount this customer gets on this order, or null. */
export async function autoDiscountFor(user: any, orderType: string, subtotal: number, specs: any) {
  if (!user?._id || !(subtotal > 0)) return null;
  const rules = (await DiscountRule.find({ status: 'active' }).lean()) as any[];
  if (!rules.length) return null;
  let office = String(user.office || '').trim();
  if (!office && user.parentAgentId && rules.some((r) => r.targetType === 'office')) {
    office = String(((await User.findById(user.parentAgentId).select('office').lean()) as any)?.office || '').trim();
  }
  const normal = rules.map((r) => ({ ...r, id: String(r._id) }));
  return bestDiscount(normal, { id: String(user._id), office }, await partsOf(orderType, subtotal, specs));
}
