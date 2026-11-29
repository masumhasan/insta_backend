import { ServiceItem } from '../catalog/service.model';
import { Package } from '../catalog/package.model';
import { User } from '../auth/user.model';

/**
 * Sign Company revenue reports built from the same orders as `GET /orders/revenue`:
 * - byService: every service type (fixed list, plus any other type found on an order), then every catalog service,
 *   package and add-on of Items & Pricing, zero rows included, so a service added later shows up by itself;
 * - byAgent / byOffice: every agent that has orders, grouped under the office on the agent's profile.
 * `billed` is the order total net of refunds; `received` is the part of it that has been paid.
 */
export const SERVICE_TYPES = [
  'Installation',
  'Removal',
  'Sign Change',
  'For Sale Directionals',
  'Open House Services',
  'Media Services',
  'Sign Printing',
  'Other Services',
];

export type RevenueFact = { type: string; agent: string; agentId: string; billed: number; received: boolean; order: any };
type Row = { name: string; group: string; orders: number; billed: number; received: number };

const idOf = (v: any) => String(v?.id ?? v?._id ?? v ?? '').trim();
const money = (n: number) => Number(n.toFixed(2));
const isReceived = (status: unknown) => /^(paid|refunded|partially refunded)$/i.test(String(status || ''));

const bump = (map: Map<string, Row>, key: string, init: Omit<Row, 'orders' | 'billed' | 'received'>, billed: number, received: boolean) => {
  const row = map.get(key) || { ...init, orders: 0, billed: 0, received: 0 };
  row.orders += 1;
  row.billed += billed;
  if (received) row.received += billed;
  map.set(key, row);
};

const finish = (rows: Iterable<Row>) => Array.from(rows).map((r) => ({ ...r, billed: money(r.billed), received: money(r.received) }));

export async function buildRevenueBreakdown(facts: RevenueFact[]) {
  const [services, packages, addOns, agents] = await Promise.all([
    ServiceItem.find({ type: 'settings_service' }).select('name category options.type').lean(),
    Package.find({}).select('title category').lean(),
    ServiceItem.find({ type: 'service' }).select('name category').lean(),
    User.find({ role: 'Agent' }).select('name office').lean(),
  ]);

  // ---- by service: types first, then catalog entries (id keyed so duplicate names stay separate)
  const byService = new Map<string, Row>();
  for (const t of SERVICE_TYPES) byService.set(`type:${t}`, { name: t, group: 'Service type', orders: 0, billed: 0, received: 0 });
  const catalog = new Map<string, Row>();
  for (const s of services as any[]) catalog.set(`svc:${s._id}`, { name: s.name, group: `Service - ${s.category || s.options?.type || 'Media Services'}`, orders: 0, billed: 0, received: 0 });
  for (const p of packages as any[]) catalog.set(`svc:${p._id}`, { name: p.title, group: `Package - ${String(p.category || 'media').replace('_', ' ')}`, orders: 0, billed: 0, received: 0 });
  for (const a of addOns as any[]) catalog.set(`svc:${a._id}`, { name: a.name, group: `Add-on - ${a.category || 'Service'}`, orders: 0, billed: 0, received: 0 });

  for (const f of facts) {
    bump(byService, `type:${f.type}`, { name: f.type, group: 'Service type' }, f.billed, f.received);
    const specs = f.order.specifications || {};
    // Media orders keep the exact lines they were priced from; installs keep the add-on ids (counted at the catalog price).
    for (const line of Array.isArray(specs.media?.lines) ? specs.media.lines : []) {
      const row = catalog.get(`svc:${idOf(line)}`);
      if (!row) continue;
      row.orders += 1;
      row.billed += Number(line.price) || 0;
      if (f.received) row.received += Number(line.price) || 0;
    }
    for (const a of Array.isArray(specs.addons) ? specs.addons : []) {
      const row = catalog.get(`svc:${idOf(a)}`);
      const price = Number(a?.price) || 0;
      if (!row || (specs.media?.lines || []).some((l: any) => idOf(l) === idOf(a))) continue;
      row.orders += 1;
      row.billed += price;
      if (f.received) row.received += price;
    }
  }

  // ---- by agent and office
  const officeOfId = new Map<string, string>(agents.map((a: any) => [String(a._id), String(a.office || '').trim()]));
  const officeOfName = new Map<string, string>(agents.map((a: any) => [String(a.name || '').toLowerCase(), String(a.office || '').trim()]));
  const NO_OFFICE = '(No office)';
  const byAgent = new Map<string, Row & { office: string }>();
  const byOffice = new Map<string, Row & { agents: Set<string> }>();
  for (const f of facts) {
    const office = (f.agentId && officeOfId.get(f.agentId)) || officeOfName.get(f.agent.toLowerCase()) || NO_OFFICE;
    const aKey = f.agentId || f.agent.toLowerCase();
    const a = byAgent.get(aKey) || { name: f.agent, group: 'Agent', office, orders: 0, billed: 0, received: 0 };
    a.orders += 1;
    a.billed += f.billed;
    if (f.received) a.received += f.billed;
    byAgent.set(aKey, a);
    const o = byOffice.get(office) || { name: office, group: 'Office', orders: 0, billed: 0, received: 0, agents: new Set<string>() };
    o.orders += 1;
    o.billed += f.billed;
    if (f.received) o.received += f.billed;
    o.agents.add(aKey);
    byOffice.set(office, o);
  }

  return {
    byService: finish([...byService.values(), ...catalog.values()]),
    byAgent: finish(byAgent.values()),
    byOffice: Array.from(byOffice.values()).map(({ agents: set, ...r }) => ({ ...finish([r])[0], agents: set.size })),
  };
}

export { isReceived };
