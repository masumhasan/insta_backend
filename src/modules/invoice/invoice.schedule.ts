import { AppSetting } from '../ops/ops.model';
import { zonedInstant } from '../order/order.reschedulePolicy';

/**
 * Rules from Settings > Invoicing for customers on Invoice Later: when their invoices go out, how long after the job they become
 * ready, how soon they are due, and how often reminders are sent. Pure helpers (no database) except getInvoicingPrefs.
 */
export type Kind = 'agent' | 'company';
export const kindOf = (role: string): Kind => (['Team Lead', 'Office Manager'].includes(role) ? 'company' : 'agent');

const pos = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
export const cadenceDays = (v: unknown) => ({ weekly_7: 7, fortnightly_14: 14, monthly_30: 30 } as Record<string, number>)[String(v)] || 0;

export type InvoicingPrefs = {
  /** False until the sign company has saved Settings > Invoicing once: nothing is emailed before that. */
  configured: boolean;
  termsDays: number;
  plan: Record<Kind, string>;
  preference: Record<Kind, string>;
  windowDays: Record<Kind, number>;
  dates: Record<Kind, string[]>;
  before: Record<Kind, number>;
  after: Record<Kind, number>;
  reschedule: { charge: boolean; hours: number; fee: number };
};

export async function getInvoicingPrefs(): Promise<InvoicingPrefs> {
  const doc: any = await AppSetting.findOne({ key: 'invoicing_settings' }).lean();
  const v = doc?.value || {};
  const terms = String(v.invoiceTerms || '').match(/^net_(\d+)$|^(\d+)_days$/);
  const dates = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
  return {
    configured: !!doc,
    termsDays: terms ? Number(terms[1] ?? terms[2]) : 0,
    plan: { agent: String(v.agentPaymentPlan || ''), company: String(v.companyPaymentPlan || '') },
    preference: { agent: String(v.agentInvoicingPreference || 'always_individual'), company: String(v.companyInvoicingPreference || 'always_single') },
    windowDays: { agent: pos(v.agentWindow), company: pos(v.companyWindow) },
    dates: { agent: dates(v.agentDates), company: dates(v.companyDates) },
    before: { agent: cadenceDays(v.agentBeforeDue), company: cadenceDays(v.companyBeforeDue) },
    after: { agent: cadenceDays(v.agentAfterDue), company: cadenceDays(v.companyAfterDue) },
    reschedule: { charge: v.chargeReschedule === 'yes', hours: pos(v.chargeHours), fee: pos(v.rescheduleFee) },
  };
}

export const isInvoicePlan = (plan: string) => plan === 'invoice_weekly' || plan === 'invoice_monthly';

const DAY = 864e5;
const dayNum = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/** Calendar day (YYYY-MM-DD) of `now` in the business time zone. */
export const localDay = (now: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export type Slot = { key: string; at: Date };

/**
 * The latest moment an invoice run was due: each Tuesday (weekly plan), the 1st (monthly plan), or the saved custom dates
 * ("Day 15 at 3:00 PM", every month; a day past the month's end uses its last day). A run is only needed when this slot has not been processed yet.
 */
export function latestSlot(plan: string, customDates: string[], now: Date, timeZone: string): Slot | null {
  const today = localDay(now, timeZone);
  const custom = customDates
    .map((d) => /Day (\d+) at (\d{1,2}):(\d{2}) (AM|PM)/i.exec(d))
    .filter((m): m is RegExpExecArray => !!m);
  if (custom.length) {
    const [y, m] = today.split('-').map(Number);
    let best: Slot | null = null;
    for (const back of [0, 1]) {
      const month = new Date(Date.UTC(y, m - 1 - back, 1));
      const ym = month.toISOString().slice(0, 7);
      const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
      for (const c of custom) {
        const day = String(Math.min(Number(c[1]), last)).padStart(2, '0');
        const hh = (Number(c[2]) % 12) + (/pm/i.test(c[4]) ? 12 : 0);
        const at = zonedInstant(`${ym}-${day}`, `${String(hh).padStart(2, '0')}:${c[3]}`, timeZone);
        if (at <= now && (!best || at > best.at)) best = { key: `c:${ym}-${day}@${c[2]}:${c[3]}${c[4].toUpperCase()}`, at };
      }
    }
    return best;
  }
  if (plan === 'invoice_monthly') {
    const first = `${today.slice(0, 7)}-01`;
    return { key: `m:${first.slice(0, 7)}`, at: zonedInstant(first, '00:00', timeZone) };
  }
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sunday, 2 = Tuesday
  const tuesday = isoOf(dayNum(today) - ((dow - 2 + 7) % 7));
  return { key: `w:${tuesday}`, at: zonedInstant(tuesday, '00:00', timeZone) };
}

/** Due day (YYYY-MM-DD) for an invoice emailed on `sent` (YYYY-MM-DD) under Net `termsDays`. */
export const dueOnFor = (sent: string, termsDays: number) => isoOf(dayNum(sent) + termsDays);

/**
 * Which reminder an unpaid, emailed invoice needs today: 'before' (every N days while it is not yet due, first one N days after it was sent),
 * 'after' (every N days once it is overdue, first one N days after the due day) or null. N comes from the Reminder Schedule; 0 = off.
 */
export function reminderDue(inv: { dueOn: string; sentAt: string; lastReminderAt: string }, before: number, after: number, today: string): 'before' | 'after' | null {
  if (!inv.dueOn || !inv.sentAt) return null;
  const last = inv.lastReminderAt ? dayNum(inv.lastReminderAt.slice(0, 10)) : 0;
  const toDue = dayNum(inv.dueOn) - dayNum(today);
  if (toDue > 0) return before && dayNum(today) - Math.max(last, dayNum(inv.sentAt.slice(0, 10))) >= before ? 'before' : null;
  if (toDue < 0) return after && dayNum(today) - Math.max(last, dayNum(inv.dueOn)) >= after ? 'after' : null;
  return null;
}
