/**
 * Server-side enforcement of the "User Access" toggles (Edit Admin / Staff). This file is the ONE place that says which
 * toggle guards which route. It applies to Admin accounts with at least one toggle off, and to such an Admin acting as a
 * Sign Company. Everyone else is untouched. Toggle keys are the ones in the portals' data/permissions.data.ts.
 *
 * A rule: `need` = any of these toggles gives the whole answer. Without one, a read with `trim` answers with that trimmed
 * copy (only when one of `borrowers`, if listed, is on) and everything else is 403. A rule without `need` only trims.
 * Routes with no rule are open as before. First matching rule wins.
 */
import { Request, Response } from 'express';
import { hasPermission } from './permission.middleware';
import { AppError } from '../utils/apiError';

type Can = (...keys: string[]) => boolean;
type Trim = (data: any, can: Can) => any;
interface Rule {
  on: 'read' | 'write' | 'any' | 'DELETE';
  path: RegExp;
  need?: string[] | ((req: Request) => string[] | undefined);
  trim?: Trim;
  borrowers?: string[];
  /** Applied to the answer even when `need` is met. */
  also?: Trim;
}

const REFUSED = 'You do not have access to this section. Ask a main admin to switch it on for your account.';
const ORDER = 'orders.create-order';
const ORDERS = 'orders.all-orders';
const STOCK = ['inventory', 'manage-warehouse'];

/* ---------- trimming ---------- */

const pick = (row: any, fields: string[]) => Object.fromEntries(fields.filter((f) => row[f] !== undefined).map((f) => [f, row[f]]));
const eachRow = (data: any, fn: (row: any) => any): any => (Array.isArray(data) ? data.map(fn) : data && typeof data === 'object' ? fn(data) : data);
const only = (...fields: string[]): Trim => (data) => eachRow(data, (r) => pick(r, ['id', '_id', 'name', ...fields]));

const MONEY = /price|amount|subtotal|fee|refund|charge|cost|balance|discount|tax|revenue|payout|^avg|^payment$|breakdown/i;
/** Drops every money field at any depth (payment status / method stay: they are states, not amounts). */
const noMoney = (data: any): any =>
  Array.isArray(data)
    ? data.map(noMoney)
    : data && typeof data === 'object'
      ? Object.fromEntries(Object.entries(data).filter(([k]) => !MONEY.test(k)).map(([k, v]) => [k, noMoney(v)]))
      : data;
const noMoneyWithout = (key: string): Trim => (data, can) => (can(key) ? data : noMoney(data));

/* ---------- people: a row is whole only when the section for its role is on ---------- */

const ROLE_SECTIONS: Record<string, string[]> = {
  Agent: ['users.agents', 'users.offices'],
  Assistant: ['users.assistants', 'users.agents', 'users.offices'],
  'Team Lead': ['users.offices'],
  'Office Manager': ['users.offices'],
  Installer: ['users.installers'],
  Photographer: ['users.installers'],
  'Warehouse manager': ['users.warehouse-managers'],
  'Sign company': ['clients', 'settings.make-admin'],
  Admin: ['settings.make-admin'],
};
/** Accounts that open the business itself: creating, editing or resetting one needs "Make Admin". */
const STAFF_ACCOUNTS = ['Admin', 'Sign company', 'Office Manager'];
const PERSON = ['id', '_id', 'name', 'fullName', 'role', 'staffRole', 'imageUrl', 'image', 'status', 'office', 'officeId', 'brokerage', 'parentAgentId', 'agentIds', 'doesAllServices', 'allowSameDayMedia'];

const people: Trim = (data, can) =>
  eachRow(data, (u) => {
    if (can(...(ROLE_SECTIONS[u.role] || [])) || (/pending/i.test(u.status) && can('users.approvals'))) return u;
    // Assigning a job sends the technician's email with it, so the picker keeps it for the field team only.
    return pick(u, ['Installer', 'Photographer'].includes(u.role) ? [...PERSON, 'email'] : PERSON);
  });

/* ---------- catalog items, by type ---------- */

const ITEM_SECTIONS: Record<string, string[]> = {
  service: ['items-pricing.services', ORDER],
  sign_type: ['printing.sign-type', ORDER],
  size: ['printing.size', ORDER],
  option: ['printing.options', ORDER],
  delivery_method: ['printing.delivery-methods', ORDER],
  installer_charge: ['settings.technician-charge'],
  trip_charge: ['items-pricing.trip-charge', 'items-pricing.service-areas', ORDER],
  service_area: ['items-pricing.service-areas', ORDER],
  variant: ['items-pricing.variants', ORDER],
  category: ['items-pricing.categories', 'inventory'],
  service_category: ['items-pricing.service-categories', 'items-pricing.services'],
  settings_service: ['items-pricing.services', 'items-pricing.add-on-services', ORDER],
  brokerage: ['settings.brokerage'],
  announcement: ['settings.announcements'],
  subscriber: ['users.subscribers'],
  task_builder: ['settings.task-builder', 'media.task-manager'],
  auto_renew: ['inventory', 'settings.invoicing'],
  academy: ['settings.academy'],
  academy_category: ['settings.academy'],
  entry_method: ['settings.entry-method', ORDER],
  info_popup: ['settings.info-popups', ORDER],
  print_template: ['printing.sign-type', ORDER],
  post_type: ['inventory', ORDER],
  faq: ['settings.faqs'],
  terms_pricing: ['settings.terms-condition'],
};
/** Payouts and contact lists: refused outright, not trimmed to names. */
const HIDDEN_ITEMS = ['installer_charge', 'subscriber'];
const ITEM_LOOKUP = ['id', '_id', 'type', 'name', 'category', 'signTypes', 'image', 'imageUrl'];
const PURCHASING = ['vendorName', 'purchaseDate', 'receivedDate', 'unitCost'];

const items: Trim = (data, can) =>
  eachRow(data, (r) => {
    const need = ITEM_SECTIONS[r.type];
    if (need && !can(...need)) return pick(r, ITEM_LOOKUP);
    if (can('procurement')) return r;
    const { cost: _cost, unitCost: _unit, vendorName: _vendor, ...options } = r.options || {};
    return { ...Object.fromEntries(Object.entries(r).filter(([k]) => !PURCHASING.includes(k))), options };
  });

/** The type the controller will read (?type= wins over the path). Anything but one plain value is refused. */
const itemType = (req: Request) => {
  const raw = req.query.type ?? /\/catalog\/items\/([^/?]+)/i.exec(req.originalUrl)?.[1] ?? 'service';
  if (typeof raw !== 'string') throw new AppError(REFUSED, 403);
  return raw;
};

/* ---------- settings saved under Settings pages ---------- */

const SETTING_SECTIONS: Record<string, string[]> = {
  about_us: ['settings.about-us'],
  contact_us: ['settings.contact-us'],
  privacy_policy: ['settings.privacy-policy'],
  terms_condition: ['settings.terms-condition'],
  terms_condition_sign_company: ['settings.terms-condition'],
  terms_pricing: ['settings.terms-condition'],
  company_info: ['settings.company-profile'],
  invoicing_settings: ['settings.invoicing'],
  pricing: ['settings.invoicing'],
  change_request_price: ['settings.invoicing'],
  removal_billing: ['settings.invoicing'],
  technician_invoicing: ['invoice.technician', 'settings.invoicing'],
  photographer_settings: ['settings.photographer'],
  schedules_setting: ['settings.schedules'],
  schedules_method: ['settings.schedules'],
  schedules_agent_invite: ['settings.schedules'],
  schedules_cancellation_reasons: ['settings.schedules'],
  schedules_reschedule_reasons: ['settings.schedules'],
  reschedule_policy: ['settings.schedules'],
  business_days: ['settings.schedules'],
  print_lead_time: ['settings.schedules'],
  working_hours: ['media.times', 'settings.schedules'],
  task_builder_refresh_policy: ['settings.task-builder'],
  ply_rules: ['items-pricing.categories', 'inventory'],
  media_section_order: ['items-pricing.service-categories'],
  service_area_settings: ['items-pricing.service-areas'],
};
const settingKey = (req: Request) => req.originalUrl.split('?')[0].split('/').filter(Boolean).pop() || '';

/* ---------- dashboard: each figure belongs to a section ---------- */

const dashboard: Trim = (d, can) => {
  const m = d.metrics || {};
  const hide = (obj: any, ...keys: string[]) => keys.forEach((k) => { obj[k] = null; });
  if (!can('revenue')) {
    hide(m, 'monthlyNetIncome', 'todaysDeposit');
    hide(d, 'monthlyRevenue', 'todayDeposit');
    (m.trends?.points || []).forEach((p: any) => hide(p, 'revenue'));
  }
  if (!can('invoice.client')) hide(m, 'unpaidInvoices');
  if (!can(...STOCK)) { hide(m, 'lowStockInventory'); hide(d, 'inventoryItems'); }
  if (!can(ORDERS, 'dispatch-board')) {
    hide(m, 'pendingOrders', 'toComplete', 'today', 'tomorrow');
    hide(d, 'totalOrders');
    (m.trends?.points || []).forEach((p: any) => hide(p, 'orders'));
    d.activities = [];
  }
  if (!can('users.approvals')) hide(d, 'pendingApprovals');
  if (!can(...new Set(Object.values(ROLE_SECTIONS).flat().filter((k) => k.startsWith('users.'))))) hide(d, 'totalUsers');
  return d;
};

/* ---------- THE TABLE ---------- */

const RULES: Rule[] = [
  // Admin
  { on: 'read', path: /^\/admin\/dashboard-stats$/, trim: dashboard },
  { on: 'any', path: /^\/admin\/(get-admins|create-admin|update-admin|send-reset|delete-admin)(\/|$)/, need: ['settings.make-admin'] },
  { on: 'read', path: /^\/admin\/companies\/[^/]+\/fees$/, need: ['revenue'] },
  { on: 'any', path: /^\/admin\/(companies|impersonate|impersonation-log)(\/|$)/, need: ['clients'] },

  // People (who may create / edit / delete / reset which role is checked in user.policy.ts)
  { on: 'read', path: /^\/users$/, trim: people },
  { on: 'read', path: /^\/users\/[^/]+\/stats$/, need: ['users.agents', 'users.offices'], also: noMoneyWithout('revenue') },
  { on: 'write', path: /^\/users\/[^/]+\/crm-notes$/, need: ['users.agents', 'users.offices'] },
  { on: 'write', path: /^\/users\/[^/]+\/team-lead-(request|decision)$/, need: ['users.approvals', 'users.agents'] },

  // Orders
  { on: 'read', path: /^\/orders\/revenue$/, need: ['revenue'] },
  { on: 'read', path: /^\/orders\/replacement-fees$/, need: [ORDERS, 'invoice.client'] },
  { on: 'read', path: /^\/orders\/route-plan$/, need: ['routing', 'dispatch-board'], also: noMoneyWithout(ORDERS) },
  { on: 'write', path: /^\/orders\/route-plan$/, need: ['routing'] },
  { on: 'any', path: /^\/orders\/(pricing|coupon-preview|travel-fee|address-check|photo-tags)$/ },
  { on: 'read', path: /^\/orders\/[^/]+\/notes$/, need: [ORDERS, 'dispatch-board'] },
  {
    on: 'read',
    path: /^\/orders(\/[^/]+)?$/,
    need: [ORDERS, ORDER],
    trim: noMoney,
    borrowers: ['dispatch-board', 'routing', 'media.task-manager', 'media.media-delivery', 'media.calendars', 'media.times', ...STOCK, 'users.agents', 'users.offices', 'users.installers', 'invoice.client', 'invoice.technician', 'revenue'],
  },
  { on: 'write', path: /^\/orders$/, need: [ORDER] },
  { on: 'DELETE', path: /^\/orders\/[^/]+$/, need: [ORDERS] },
  { on: 'write', path: /^\/orders\/transfer-ownership$/, need: [ORDERS, 'users.agents', 'users.offices'] },
  { on: 'write', path: /^\/orders\/import-csv$/, need: [ORDERS] },
  { on: 'write', path: /^\/orders\/[^/]+\/(refund|process-payment|extra-charges|replacement-fee)$/, need: [ORDERS, 'invoice.client'] },
  { on: 'write', path: /^\/orders\/[^/]+(\/(assign|due-date-request|pull-list|pull-list\/scan|photo|notes|route-status|print-progress))?$/, need: [ORDERS, 'dispatch-board', 'routing', 'media.task-manager', 'media.calendars'], also: noMoneyWithout(ORDERS) },
  { on: 'write', path: /^\/orders\//, need: [ORDERS] },

  // Invoices and money on customer accounts
  { on: 'any', path: /^\/invoices\/client(\/|$)/, need: ['invoice.client'] },
  { on: 'any', path: /^\/invoices\/technicians(\/|$)/, need: ['invoice.technician'] },
  { on: 'any', path: /^\/payments\/accounts(\/|$)/, need: ['invoice.client'] },
  { on: 'any', path: /^\/payments\/(billing|cards|orders)(\/|$)/, need: [ORDER, ORDERS, 'invoice.client'] },

  // Catalog (writes to /catalog/items are checked per item type in catalog.typeGuard.ts)
  { on: 'read', path: /^\/catalog\/procurement(\/|$)/, need: ['procurement'] },
  { on: 'any', path: /^\/catalog\/discounts(\/|$)/, need: ['items-pricing.discounts'] },
  { on: 'any', path: /^\/catalog\/coupons(\/|$)/, need: ['items-pricing.coupons', 'items-pricing.discounts'] },
  { on: 'read', path: /^\/catalog\/warehouses$/, need: ['manage-warehouse'], trim: only('status', 'active', 'isActive') },
  { on: 'write', path: /^\/catalog\/warehouses(\/|$)/, need: ['manage-warehouse'] },
  { on: 'read', path: /^\/catalog\/materials$/, need: ['printing.materials', ORDER], trim: only('category', 'status', 'active') },
  { on: 'write', path: /^\/catalog\/materials(\/|$)/, need: ['printing.materials'] },
  { on: 'read', path: /^\/catalog\/packages$/, need: ['items-pricing.packages', ORDER], trim: only('category', 'status', 'active') },
  { on: 'write', path: /^\/catalog\/packages(\/|$)/, need: ['items-pricing.packages'] },
  { on: 'read', path: /^\/catalog\/(add-ons|print-options|print-templates|media-offerings)$/, need: [ORDER, 'items-pricing.add-on-services', 'items-pricing.services', 'printing.options'], trim: only('category') },
  { on: 'write', path: /^\/catalog\/items\/reorder$/, need: (req) => ITEM_SECTIONS[String(req.body?.type)] },
  { on: 'read', path: /^\/catalog\/items(\/[^/]+)?$/, need: (req) => (HIDDEN_ITEMS.includes(itemType(req)) ? ITEM_SECTIONS[itemType(req)] : undefined), trim: items },

  // Inventory
  { on: 'read', path: /^\/inventory\/bins(\/|$)/ },
  { on: 'read', path: /^\/inventory\/(groups|returns)(\/|$)/, need: STOCK },
  {
    on: 'read',
    path: /^\/inventory(\/[^/]+)?$/,
    need: [...STOCK, ORDER],
    trim: only('product', 'itemType', 'size', 'color', 'status', 'active', 'available', 'availableToOrder', 'barcode', 'image', 'imageUrl', 'owner', 'ownerName', 'ownerType', 'ownerId', 'assignedAgentId'),
  },
  { on: 'any', path: /^\/inventory(\/|$)/, need: STOCK },

  // Operations
  { on: 'any', path: /^\/ops\/reviews(\/(?!mine$|public$)[^/]+)?$/, need: ['settings.reviews'] },
  { on: 'read', path: /^\/ops\/settings\/(technician_invoicing|photographer_settings)$/, need: (req) => SETTING_SECTIONS[settingKey(req).toLowerCase()] },
  { on: 'write', path: /^\/ops\/settings\/[^/]+$/, need: (req) => SETTING_SECTIONS[settingKey(req)] || ['settings'] },
  { on: 'any', path: /^\/ops\/media-tasks(\/|$)/, need: ['media.task-manager', 'media.calendars'] },
  { on: 'any', path: /^\/ops\/calendars(\/|$)/, need: ['media.calendars', 'media.times', 'media.task-manager', 'dispatch-board'] },
  { on: 'any', path: /^\/ops\/media-delivery(\/|$)/, need: ['media.media-delivery'] },
];

/* ---------- enforcement ---------- */

/** The saved toggles that limit this account, or undefined when nothing is switched off. Set by `authenticate`. */
const limitsOf = (user: any): unknown => {
  const saved = user?.$locals?.limits;
  return saved && Object.values(saved).includes(false) ? saved : undefined;
};
const canFor = (limits: unknown): Can => (...keys) => keys.some((k) => hasPermission(limits, k));

/** Throws 403, or arranges for the answer to be trimmed. Called by `authenticate` for every signed-in request. */
export function enforceSections(req: Request & { user?: any; sectionsChecked?: boolean }, res: Response): void {
  const limits = limitsOf(req.user);
  if (!limits || req.sectionsChecked) return;
  req.sectionsChecked = true;
  // The same route is mounted under several prefixes, and Express ignores case and a trailing slash.
  const path = req.originalUrl.split('?')[0].toLowerCase().replace(/^\/api\/v1/, '').replace(/^\/admin\/users(?=\/|$)/, '/users').replace(/(.)\/+$/, '$1');
  const read = req.method === 'GET' || req.method === 'HEAD';
  const rule = RULES.find((r) => (r.on === 'any' || r.on === req.method || r.on === (read ? 'read' : 'write')) && r.path.test(path));
  if (!rule) return;

  const can = canFor(limits);
  const need = typeof rule.need === 'function' ? rule.need(req) : rule.need;
  // No `need` (or none for this request) = a rule that only trims.
  let trim = need ? rule.also : rule.trim;
  if (need && !can(...need)) {
    // A computed `need` (hidden item types, settings) is a hard refusal: only a fixed one may fall back to the trimmed copy.
    if (!rule.trim || typeof rule.need === 'function' || !read || (rule.borrowers && !can(...rule.borrowers))) throw new AppError(REFUSED, 403);
    trim = rule.trim;
  }
  if (!trim) return;

  const apply = trim;
  const json = res.json.bind(res);
  res.json = (body: any) => json(body?.success && body.data ? { ...body, data: apply(JSON.parse(JSON.stringify(body.data)), can) } : body);
}

/** Creating, editing, approving, deleting or resetting an account needs the section for its role (user.policy.ts). */
export function assertSectionForRole(actor: any, role: string, action: string): void {
  const limits = limitsOf(actor);
  if (!limits) return;
  const known = Object.keys(ROLE_SECTIONS).find((r) => r.toLowerCase() === String(role).trim().toLowerCase()) || '';
  const keys = STAFF_ACCOUNTS.includes(known) ? ['settings.make-admin'] : [...(ROLE_SECTIONS[known] || []), ...(action === 'approve' ? ['users.approvals'] : [])];
  if (!canFor(limits)(...keys)) throw new AppError(REFUSED, 403);
}

/** Adding, changing or deleting a catalog item needs the section that owns its type (catalog.typeGuard.ts). */
export function assertSectionForItems(actor: any, types: string[]): void {
  const limits = limitsOf(actor);
  if (!limits) return;
  // An order form may read a type, but only its own section may change it.
  for (const type of types) {
    if (!canFor(limits)(...(ITEM_SECTIONS[type] || []).filter((k) => k !== ORDER))) throw new AppError(REFUSED, 403);
  }
}
