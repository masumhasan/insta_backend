import { Lead } from './lead.model';
import { User } from '../auth/user.model';
import { Notification } from '../notification/notification.model';
import { getReschedulePolicy } from '../order/order.reschedulePolicy';

/**
 * Bell reminders for CRM next-contact dates. There is no scheduler (serverless), so this runs lazily when the CRM
 * leads or the notifications are loaded. Each person/lead gets one reminder per step: 7 days, 3 days, overdue.
 * The step is part of a unique key (with the date), so running it any number of times never repeats a reminder,
 * and moving the next-contact date to a new day starts the steps again.
 */
const STEPS = [
  { at: (d: number) => d < 0, id: 'overdue' },
  { at: (d: number) => d <= 3, id: '3' },
  { at: (d: number) => d <= 7, id: '7' },
] as const;

let lastRun = 0;

const dayNumber = (s: string): number | null => {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s.trim()) || /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s.trim());
  if (!m) return null;
  const iso = m[1].length === 4;
  return Date.UTC(iso ? +m[1] : +m[3], (iso ? +m[2] : +m[1]) - 1, iso ? +m[3] : +m[2]) / 86400000;
};

const todayNumber = (timezone: string) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return Date.UTC(v('year'), v('month') - 1, v('day')) / 86400000;
};

type Candidate = { key: string; kind: 'lead' | 'user'; id: string; name: string; date: string; owner?: string; link: string; role?: string };

export async function syncCrmReminders(opts: { force?: boolean } = {}): Promise<number> {
  // shortcut: per-instance throttle (the unique key keeps it correct across instances), 2 min between runs.
  if (!opts.force && Date.now() - lastRun < 120_000) return 0;
  lastRun = Date.now();

  const { timezone } = await getReschedulePolicy();
  const today = todayNumber(timezone);
  const [leads, users] = await Promise.all([
    Lead.find({ status: 'open', nextContactDate: { $ne: '' } }).select('name nextContactDate createdBy scope').lean(),
    User.find({ status: 'active', $or: [{ nextContactDate: { $nin: ['', null] } }, { 'crm.nextContactDate': { $nin: ['', null] } }] })
      .select('name role nextContactDate crm.nextContactDate')
      .lean(),
  ]);
  const owners = new Set((await User.find({ _id: { $in: leads.map((l: any) => l.createdBy).filter((id: string) => /^[0-9a-f]{24}$/i.test(id)) }, status: 'active' }).select('_id').lean()).map((u: any) => String(u._id)));

  const due: (Candidate & { step: string; days: number })[] = [];
  const add = (c: Omit<Candidate, 'key'>) => {
    const n = dayNumber(c.date);
    if (n === null) return;
    const days = n - today;
    const step = STEPS.find((s) => s.at(days));
    if (step) due.push({ ...c, key: `crm-reminder:${c.kind}:${c.id}:${c.date}:${step.id}`, step: step.id, days });
  };
  for (const l of leads as any[]) add({ kind: 'lead', id: String(l._id), name: l.name, date: l.nextContactDate, owner: owners.has(l.createdBy) ? l.createdBy : undefined, role: l.scope === 'admin' ? 'Admin' : 'Sign company', link: `/crm/leads/${l._id}` });
  for (const u of users as any[]) add({ kind: 'user', id: String(u._id), name: u.name, date: u.nextContactDate || u.crm?.nextContactDate || '', link: u.role === 'Agent' ? `/users/agents/${u._id}` : '/users/offices' });
  if (!due.length) return 0;

  const seen = new Set((await Notification.find({ dedupeKey: { $in: due.map((d) => d.key) } }).select('dedupeKey').lean()).map((n: any) => n.dedupeKey));
  let created = 0;
  for (const d of due.filter((x) => !seen.has(x.key))) {
    const when = d.days < 0 ? `was due ${-d.days} day${d.days === -1 ? '' : 's'} ago` : d.days === 0 ? 'is today' : `is in ${d.days} day${d.days === 1 ? '' : 's'}`;
    try {
      await Notification.create({
        // The person who added the lead, otherwise the team that owns that CRM (Admin leads: Admins; the rest: sign company, which admins see too).
        recipientUserId: d.owner || '',
        recipientRole: d.owner ? '' : d.role || 'Sign company',
        title: `Follow-up reminder: ${d.name}`,
        message: `Next contact with ${d.name} ${when} (${d.date}).`,
        type: 'due_date',
        referenceId: d.id,
        link: d.link,
        dedupeKey: d.key,
        createdBy: 'CRM',
      });
      created += 1;
    } catch {
      /* duplicate key (another request created it first) or a failed write: never break the page that triggered this */
    }
  }
  return created;
}
