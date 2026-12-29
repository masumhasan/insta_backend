import { AppError } from '../../utils/apiError';
import { formatUsDate } from '../../utils/formatUsDate';

/** The Agents / Offices CRM grid filters, run on the server so the grid can load one page at a time. */
export interface ICrmCondition {
  field: string;
  condition: string;
  value: string;
}
export interface ICrmFilter {
  pre: string;
  all: ICrmCondition[];
  any: ICrmCondition[];
}

const NEW_CLIENT_DAYS = 30;

const conditions = (raw: unknown): ICrmCondition[] =>
  (Array.isArray(raw) ? raw : [])
    .slice(0, 50)
    .map((c: any) => ({ field: String(c?.field || ''), condition: String(c?.condition || ''), value: String(c?.value || '') }))
    .filter((c) => c.field);

/** `crmFilter` is JSON `{ pre, all, any }`; null when nothing is switched on. */
export function parseCrmFilter(raw: unknown): ICrmFilter | null {
  if (!raw) return null;
  let body: any;
  try {
    body = JSON.parse(String(raw));
  } catch {
    throw new AppError('crmFilter must be valid JSON.', 400);
  }
  const filter = { pre: String(body?.pre || 'all'), all: conditions(body?.all), any: conditions(body?.any) };
  return filter.pre === 'all' && !filter.all.length && !filter.any.length ? null : filter;
}

/** The values the grid filters on; must match the row mapping in the portals' CRM grid. */
export function crmRow(u: any): Record<string, string> {
  const crm = u.crm || {};
  const joined = Date.parse(u.joinDate || formatUsDate(u.createdAt));
  const tags = [
    u.status === 'blocked' ? 'Inactive' : `Active ${u.role === 'Team Lead' ? 'Office' : 'Agent'}`,
    ...(Number.isFinite(joined) && Date.now() - joined < NEW_CLIENT_DAYS * 86_400_000 ? ['New Client'] : []),
    ...(crm.contactType === 'Lead' ? ['Lead'] : []),
  ];
  const row = {
    name: u.name,
    email: u.email,
    phone: u.phone,
    brokerage: u.brokerage || crm.brokerage,
    tags: tags.join(','),
    paymentPlan: u.paymentMethodPreference === 'invoice' ? 'invoice_monthly' : 'pay_before_submission',
    contactType: crm.contactType,
    leadSource: crm.leadSource || u.howDidYouHear,
    agentValue: crm.agentValue,
    owner: crm.owner,
    birthday: crm.birthday,
    homeAddress: crm.homeAddress || u.address || crm.address,
    facebookLink: crm.facebookLink,
    instagramLink: crm.instagramLink,
    linkedInLink: crm.linkedinLink,
    tikTokLink: crm.tiktokLink,
    youTubeLink: crm.youtubeLink,
    lastContactDate: u.lastContactDate || crm.lastContactDate,
    nextContactDate: u.nextContactDate || crm.nextContactDate,
    contactNote: u.contactNote || crm.contactNote || u.activityNotes?.[0]?.text || crm.notes?.[0]?.text,
  };
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v || '')]));
}

const test = (row: Record<string, string>, c: ICrmCondition): boolean => {
  const value = (Object.prototype.hasOwnProperty.call(row, c.field) ? row[c.field] : '').toLowerCase();
  const target = c.value.toLowerCase();
  switch (c.condition) {
    case 'contains': return value.includes(target);
    case 'does_not_contain': return !value.includes(target);
    case 'is': return value === target;
    case 'is_not': return value !== target;
    case 'starts_with': return value.startsWith(target);
    case 'ends_with': return value.endsWith(target);
    default: return true;
  }
};

export function matchesCrm(u: any, f: ICrmFilter): boolean {
  const row = crmRow(u);
  // Only these two quick filters have a rule; the others list nobody, as the grid always has.
  const pre = f.pre === 'all'
    || (f.pre === 'new_clients' && row.tags.includes('New Client'))
    || (f.pre === 'at_risk_vip' && !!row.brokerage);
  return pre
    && f.all.every((c) => !c.condition || test(row, c))
    && (!f.any.length || f.any.some((c) => !!c.condition && test(row, c)));
}
