import { getReschedulePolicy, zonedInstant } from './order.reschedulePolicy';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const to24 = (label: unknown): string | null => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(label || '').trim());
  if (!m) return null;
  const h = m[3] ? (Number(m[1]) % 12) + (/pm/i.test(m[3]) ? 12 : 0) : Number(m[1]);
  return `${String(h).padStart(2, '0')}:${m[2]}`;
};

/**
 * When the visit of an order starts: a media order's booked slot, otherwise the start of its due date (in the
 * business time zone set under Settings > Schedules). Null for Rush / Standard orders that have no date.
 */
export async function appointmentStart(order: any): Promise<Date | null> {
  const s = order?.specifications || {};
  const media = order?.type === 'Media Services' && ISO_DAY.test(String(s.appointmentDate || ''));
  const day = media ? String(s.appointmentDate) : String(order?.dueDate || '');
  if (!ISO_DAY.test(day)) return null;
  try {
    return zonedInstant(day, (media && to24(s.appointmentSlot)) || '00:00', (await getReschedulePolicy()).timezone);
  } catch {
    return null;
  }
}

export const hoursUntil = (when: Date, now = new Date()) => (when.getTime() - now.getTime()) / 36e5;
