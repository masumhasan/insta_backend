import { AppSetting } from './ops.model';

/**
 * Settings > Schedules and Settings > Photographer, read by the order code. Each reader falls back to "no rule"
 * when the sign company has never saved the setting, so nothing changes until they opt in.
 */
const read = async (key: string): Promise<any> => ((await AppSetting.findOne({ key }).lean()) as any)?.value || {};
const amount = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** `schedules_setting.cancellationBuffer` ("24 hours"): a cancellation asked for inside this many hours needs staff attention. */
export async function getCancellationBufferHours(): Promise<number> {
  return amount(parseInt(String((await read('schedules_setting')).cancellationBuffer || ''), 10));
}

export type MediaScheduling = { automatic: boolean; sameDay: boolean; cutOffMinutes: number | null; maxJobsPerDay: number };

/** `schedules_method`: the "Automatic Scheduling" limits that shape the media time slots customers can pick. */
export async function getMediaScheduling(): Promise<MediaScheduling> {
  const v = await read('schedules_method');
  const f = v.autoFields || {};
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(f.cutOffTime || '').trim());
  const cutOffMinutes = m ? (Number(m[1]) % 12) * 60 + Number(m[2]) + (/pm/i.test(m[3]) ? 12 * 60 : 0) : null;
  return { automatic: v.schedulingMethod === 'automatic', sameDay: f.allowSameDayScheduling === true, cutOffMinutes, maxJobsPerDay: Math.floor(amount(f.maxJobsPerDay)) };
}

export type PhotographerSettings = {
  cancellationFee: number;
  rescheduleFee: number;
  cancellationWindow: number;
  rescheduleWindow: number;
  invoicing: string;
  showAgentName: boolean;
};

export async function getPhotographerSettings(): Promise<PhotographerSettings> {
  const v = await read('photographer_settings');
  return {
    cancellationFee: amount(v.cancellationFee),
    rescheduleFee: amount(v.rescheduleFee),
    cancellationWindow: amount(v.cancellationWindow),
    rescheduleWindow: amount(v.rescheduleWindow),
    invoicing: String(v.selectedInvoicing || 'monthly'),
    showAgentName: v.showAgentName !== false,
  };
}

/** `technician_invoicing.selectedInvoicing`: how often sign installers are invoiced (weekly, biweekly or monthly; monthly until chosen). */
export async function getTechnicianInvoicing(): Promise<string> {
  const v = String((await read('technician_invoicing')).selectedInvoicing || '');
  return ['weekly', 'biweekly', 'monthly'].includes(v) ? v : 'monthly';
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The invoice period (ISO days) a photographer's work on `now` falls in: weekly Mon-Sun, bi-weekly 1-15 / 16-end, otherwise the month. */
export function invoicePeriod(cycle: string, now = new Date()): { start: string; end: string } {
  const y = now.getFullYear();
  const mo = now.getMonth();
  const d = now.getDate();
  if (cycle === 'weekly') {
    const back = (now.getDay() + 6) % 7;
    return { start: iso(new Date(Date.UTC(y, mo, d - back))), end: iso(new Date(Date.UTC(y, mo, d - back + 6))) };
  }
  if (cycle === 'biweekly') {
    return d <= 15 ? { start: iso(new Date(Date.UTC(y, mo, 1))), end: iso(new Date(Date.UTC(y, mo, 15))) } : { start: iso(new Date(Date.UTC(y, mo, 16))), end: iso(new Date(Date.UTC(y, mo + 1, 0))) };
  }
  // shortcut: "custom" photographer cycles are treated as monthly until the client says how they want them.
  return { start: iso(new Date(Date.UTC(y, mo, 1))), end: iso(new Date(Date.UTC(y, mo + 1, 0))) };
}
